import { query, withTransaction } from '../db.js'
import { ai } from './ai.js'
import { parseDocument, ParseError, extensionOf, SUPPORTED_TYPES } from './parse.js'
import { chunkPages } from './chunk.js'

export class UploadError extends Error {
  constructor(message: string, public status = 400) {
    super(message)
  }
}

export interface DocumentRow {
  id: string
  name: string
  filename: string
  version: number
  status: string
}

/**
 * Creates the document row and starts processing in the background.
 * If the user already has a document with this name (or names one to replace),
 * the upload becomes its next version.
 */
export async function startUpload(
  userId: string,
  filename: string,
  buffer: Buffer,
  replaceDocumentId?: string,
): Promise<DocumentRow> {
  if (!SUPPORTED_TYPES[extensionOf(filename)]) {
    throw new UploadError(`Unsupported file type. Upload ${Object.keys(SUPPORTED_TYPES).join(', ')}.`)
  }
  if (buffer.length === 0) throw new UploadError('The file is empty.')

  const doc = await withTransaction(async (client) => {
    let name = filename.trim()
    if (replaceDocumentId) {
      // Only the owner's own document can be replaced.
      const { rows } = await client.query('SELECT name FROM documents WHERE id = $1 AND user_id = $2', [
        replaceDocumentId,
        userId,
      ])
      if (!rows[0]) throw new UploadError('Document not found', 404)
      name = rows[0].name
    }
    // Serialise uploads of the same document so two uploads can't get the same version.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${userId}:${name}`])
    const { rows } = await client.query(
      `INSERT INTO documents (user_id, name, filename, version, size_bytes)
       VALUES ($1, $2, $3,
         (SELECT COALESCE(MAX(version), 0) + 1 FROM documents WHERE user_id = $1 AND name = $2), $4)
       RETURNING id, name, filename, version, status`,
      [userId, name, filename, buffer.length],
    )
    return rows[0] as DocumentRow
  })

  // Not awaited: the client polls GET /documents for the status.
  void processDocument(userId, doc, buffer)
  return doc
}

const INJECTION_PATTERNS = [
  /ignore (all |any )?(the )?(previous|prior|above|earlier) (instructions|prompts?|rules)/i,
  /disregard (all |any )?(the )?(previous|prior|above|earlier|your) (instructions|prompts?|rules)/i,
  /(reveal|print|show) (your|the) (system )?prompt/i,
  /you are now (a|an|in) /i,
  /\b(system|assistant)\s*:\s/i,
]

export function findWarnings(text: string): string[] {
  for (const pattern of INJECTION_PATTERNS) {
    const m = text.match(pattern)
    if (m) {
      return [
        `Contains text that looks like instructions to an AI ("${m[0].slice(0, 60)}"). It is treated as plain document text and never followed.`,
      ]
    }
  }
  return []
}

export async function processDocument(userId: string, doc: DocumentRow, buffer: Buffer): Promise<void> {
  try {
    const pages = await parseDocument(doc.filename, buffer)
    const chunks = chunkPages(pages)
    const fullText = pages.map((p) => p.text).join('\n\n')

    // The document name is added to the embedded text (not the stored text),
    // so a question that names the document finds its chunks.
    const embeddings = await ai.embedDocuments(chunks.map((c) => `${doc.name}\n${c.content}`))

    let summary: string | null = null
    try {
      summary = await ai.summarize(doc.name, fullText)
    } catch {
      summary = null // a summary is nice to have; never fail the upload for it
    }

    const warnings = findWarnings(fullText)
    if (pages[0].page !== null) {
      const totalPages = pages[pages.length - 1].page!
      const missing = totalPages - pages.length
      if (missing > 0) warnings.push(`${missing} page(s) had no readable text (scanned images?) and can't be searched.`)
    }

    await withTransaction(async (client) => {
      // The user may have deleted the document while it was processing.
      const { rows } = await client.query('SELECT 1 FROM documents WHERE id = $1 FOR UPDATE', [doc.id])
      if (!rows[0]) return

      const BATCH = 100
      for (let i = 0; i < chunks.length; i += BATCH) {
        const part = chunks.slice(i, i + BATCH)
        const values: unknown[] = []
        const placeholders = part.map((c, j) => {
          const k = j * 7
          values.push(doc.id, userId, c.idx, c.pageStart, c.pageEnd, c.content, toVector(embeddings[i + j]))
          return `($${k + 1}, $${k + 2}, $${k + 3}, $${k + 4}, $${k + 5}, $${k + 6}, $${k + 7})`
        })
        await client.query(
          `INSERT INTO chunks (document_id, user_id, idx, page_start, page_end, content, embedding)
           VALUES ${placeholders.join(', ')}`,
          values,
        )
      }

      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${userId}:${doc.name}`])
      // This version becomes the one used for answers, unless a newer one is already ready.
      const { rows: newer } = await client.query(
        `SELECT 1 FROM documents WHERE user_id = $1 AND name = $2 AND version > $3 AND status = 'ready'`,
        [userId, doc.name, doc.version],
      )
      const isLatest = newer.length === 0
      const pageCount = pages[0].page === null ? null : pages[pages.length - 1].page

      if (isLatest) {
        // Older versions can never be used for answers again: their text and
        // embeddings are deleted, and only a history row (no content) is kept.
        await client.query(
          `DELETE FROM chunks WHERE document_id IN
             (SELECT id FROM documents WHERE user_id = $1 AND name = $2 AND version < $3)`,
          [userId, doc.name, doc.version],
        )
        await client.query(
          `UPDATE documents SET status = 'superseded', is_latest = false, summary = NULL, warnings = '[]'
           WHERE user_id = $1 AND name = $2 AND version < $3 AND status IN ('ready', 'superseded')`,
          [userId, doc.name, doc.version],
        )
        await client.query(
          `UPDATE documents SET status = 'ready', is_latest = true, page_count = $2, summary = $3, warnings = $4
           WHERE id = $1`,
          [doc.id, pageCount, summary, JSON.stringify(warnings)],
        )
      } else {
        // A newer version finished first, so this one is already out of date.
        await client.query('DELETE FROM chunks WHERE document_id = $1', [doc.id])
        await client.query(`UPDATE documents SET status = 'superseded', page_count = $2 WHERE id = $1`, [doc.id, pageCount])
      }
    })
  } catch (err) {
    const message =
      err instanceof ParseError
        ? err.message
        : 'Processing failed. Please try again. If it keeps failing, the file may be damaged.'
    // Log the error type only, never document content.
    console.error(`[ingest] document ${doc.id} failed: ${err instanceof Error ? err.message.slice(0, 200) : 'unknown'}`)
    await query(`UPDATE documents SET status = 'failed', error = $2 WHERE id = $1`, [doc.id, message]).catch(() => {})
  }
}

export function toVector(v: number[]): string {
  return `[${v.join(',')}]`
}

