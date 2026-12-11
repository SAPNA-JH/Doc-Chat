import { query } from '../db.js'
import { config } from '../config.js'
import { ai, tokenize } from './ai.js'
import { toVector } from './ingest.js'

export interface RetrievedChunk {
  chunkId: string
  documentId: string
  documentName: string
  filename: string
  version: number
  pageStart: number | null
  pageEnd: number | null
  content: string
  similarity: number
}

// Every retrieval query has the same filter: this user's chunks, from the
// current version of documents that finished processing. user_id is checked on
// both tables, so a bug in one join can't leak another user's text.
const SCOPE = `c.user_id = $1 AND d.user_id = $1 AND d.is_latest AND d.status = 'ready'`
const COLUMNS = `c.id::text AS "chunkId", d.id AS "documentId", d.name AS "documentName", d.filename,
  d.version, c.page_start AS "pageStart", c.page_end AS "pageEnd", c.content`

/**
 * Hybrid search: vector similarity finds chunks that mean the same thing;
 * keyword search finds exact terms (names, invoice numbers, clause IDs) that
 * embeddings often miss. The two rankings are merged with reciprocal rank fusion.
 *
 * A chunk only counts as evidence if it is similar enough to the question, or
 * contains most of the question's key words. If nothing qualifies, we return
 * nothing and the caller refuses to answer.
 */
export async function retrieve(userId: string, question: string): Promise<RetrievedChunk[]> {
  const qvec = toVector(await ai.embedQuery(question))

  const vectorHits = await query<RetrievedChunk>(
    `SELECT ${COLUMNS}, 1 - (c.embedding <=> $2::vector) AS similarity
     FROM chunks c JOIN documents d ON d.id = c.document_id
     WHERE ${SCOPE}
     ORDER BY c.embedding <=> $2::vector
     LIMIT 20`,
    [userId, qvec],
  )

  const terms = [...new Set(tokenize(question))].slice(0, 20)
  let keywordHits: RetrievedChunk[] = []
  if (terms.length > 0) {
    const tsquery = terms.join(' | ')
    keywordHits = (
      await query<RetrievedChunk>(
        `SELECT ${COLUMNS}, 1 - (c.embedding <=> $3::vector) AS similarity
         FROM chunks c JOIN documents d ON d.id = c.document_id
         WHERE ${SCOPE} AND c.tsv @@ to_tsquery('english', $2)
         ORDER BY ts_rank_cd(c.tsv, to_tsquery('english', $2)) DESC
         LIMIT 20`,
        [userId, tsquery, qvec],
      )
    ).rows
  }

  const scores = new Map<string, { chunk: RetrievedChunk; score: number }>()
  const add = (list: RetrievedChunk[]) =>
    list.forEach((chunk, rank) => {
      const entry = scores.get(chunk.chunkId) ?? { chunk, score: 0 }
      entry.score += 1 / (60 + rank)
      scores.set(chunk.chunkId, entry)
    })
  add(vectorHits.rows)
  add(keywordHits)

  const termSet = new Set(terms)
  const isEvidence = (c: RetrievedChunk) => {
    if (Number(c.similarity) >= config.minSimilarity) return true
    if (termSet.size === 0) return false
    const found = new Set(tokenize(c.content).filter((w) => termSet.has(w)))
    return found.size / termSet.size >= 0.6
  }

  return [...scores.values()]
    .filter((e) => isEvidence(e.chunk))
    .sort((a, b) => b.score - a.score)
    .slice(0, config.topK)
    .map((e) => ({ ...e.chunk, similarity: Number(e.chunk.similarity) }))
}
