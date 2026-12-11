import { Router } from 'express'
import multer from 'multer'
import { z } from 'zod'
import { query, withTransaction } from '../db.js'
import { config } from '../config.js'
import { requireAuth, userIdOf } from '../auth.js'
import { startUpload, UploadError } from '../services/ingest.js'

export const documentsRouter = Router()
documentsRouter.use(requireAuth)

// Files are held in memory only while they are processed and are never written
// to disk: we keep the extracted text, not the original file.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxFileBytes, files: 1 },
})

const uuid = z.string().uuid()

documentsRouter.get('/', async (req, res) => {
  const userId = userIdOf(req)
  const { rows } = await query(
    `SELECT id, name, filename, version, is_latest AS "isLatest", status, error, page_count AS "pageCount",
            size_bytes AS "sizeBytes", summary, warnings, created_at AS "createdAt",
            (SELECT COUNT(*)::int FROM chunks c WHERE c.document_id = d.id) AS "chunkCount"
     FROM documents d WHERE user_id = $1
     ORDER BY name, version DESC`,
    [userId],
  )
  res.json({ documents: rows })
})

documentsRouter.post('/', (req, res, next) => {
  upload.single('file')(req, res, async (err: any) => {
    if (err?.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: `File is too large. The limit is ${config.maxFileBytes / 1024 / 1024} MB.` })
    }
    if (err) return next(err)
    const userId = userIdOf(req)
    const file = req.file
    if (!file) return res.status(400).json({ error: 'Choose a file to upload' })

    const replaceId = req.body?.replaceDocumentId
    if (replaceId !== undefined && !uuid.safeParse(replaceId).success) {
      return res.status(400).json({ error: 'Invalid document id' })
    }
    // Browsers send non-ASCII filenames as latin1; decode them back to UTF-8.
    const filename = Buffer.from(file.originalname, 'latin1').toString('utf8').slice(0, 200)

    try {
      const doc = await startUpload(userId, filename, file.buffer, replaceId)
      res.status(202).json({ document: doc })
    } catch (e) {
      if (e instanceof UploadError) return res.status(e.status).json({ error: e.message })
      next(e)
    }
  })
})

/**
 * Deletes a document: every version, every chunk and embedding (ON DELETE
 * CASCADE), and every chat answer that used it, since those answers contain
 * text taken from it. Nothing derived from the document remains.
 */
documentsRouter.delete('/:id', async (req, res) => {
  const userId = userIdOf(req)
  if (!uuid.safeParse(req.params.id).success) return res.status(404).json({ error: 'Document not found' })

  const result = await withTransaction(async (client) => {
    const { rows } = await client.query('SELECT name FROM documents WHERE id = $1 AND user_id = $2', [
      req.params.id,
      userId,
    ])
    if (!rows[0]) return null
    const { rows: ids } = await client.query<{ id: string }>(
      'SELECT id FROM documents WHERE user_id = $1 AND name = $2',
      [userId, rows[0].name],
    )
    const docIds = ids.map((r) => r.id)
    const answers = await client.query(
      `DELETE FROM exchanges WHERE user_id = $1 AND id IN
         (SELECT exchange_id FROM exchange_sources WHERE document_id = ANY($2::uuid[]))`,
      [userId, docIds],
    )
    const docs = await client.query('DELETE FROM documents WHERE user_id = $1 AND id = ANY($2::uuid[])', [
      userId,
      docIds,
    ])
    return { versionsDeleted: docs.rowCount, answersDeleted: answers.rowCount }
  })

  // Same response for "not yours" and "doesn't exist", so ids can't be probed.
  if (!result) return res.status(404).json({ error: 'Document not found' })
  res.json({ ok: true, ...result })
})
