import { Router } from 'express'
import { z } from 'zod'
import { query, withTransaction } from '../db.js'
import { requireAuth, userIdOf } from '../auth.js'
import { ai, tokenize, type Source } from '../services/ai.js'
import { retrieve } from '../services/retrieval.js'

export const chatRouter = Router()
chatRouter.use(requireAuth)

export const NOT_FOUND_ANSWER = "I couldn't find an answer to this in your documents."
export const UNVERIFIED_ANSWER =
  "I couldn't find a reliable, sourced answer to this in your documents, so I won't guess."

export interface Citation {
  n: number
  documentId: string
  documentName: string
  filename: string
  version: number
  pageStart: number | null
  pageEnd: number | null
  snippet: string
}

export const ABOUT_APP =
  'This is DocChat. You upload documents (PDF, Word, TXT or Markdown) and ask questions about them in plain language. ' +
  'I answer only from your documents and show the source of every answer: the document, its version and the page. ' +
  "If the answer isn't in your documents, I tell you instead of guessing. " +
  'You can upload a newer version of a document at any time, and deleting a document removes it and everything taken from it.'

/** Questions about the app itself ("what is this website doing?", "who are you?"). */
const ABOUT_APP_PATTERNS = [
  /\b(this|the|your)\s+(website|site|web ?app|webpage|page|app|application|tool|chatbot|bot|platform|product|assistant)\b/,
  /\bdocchat\b/,
  /\b(who|what) are you\b/,
  /\bwhat (can|do) you do\b/,
  /\bhow (do|does|can) (i|this|it|you) (use|work)/,
]

export function isAboutApp(question: string): boolean {
  const q = question.toLowerCase()
  return ABOUT_APP_PATTERNS.some((p) => p.test(q))
}

/**
 * Greetings and small talk ("hi", "thanks", "what can you do") get a short
 * help message instead of a document search. This is a fixed list, not the
 * model, so it can never be used to get an unsourced answer.
 */
const SMALL_TALK: { pattern: RegExp; reply: (docName: string | null) => string }[] = [
  {
    pattern: /^(hi+|hello+|hey+|hii+|helo|namaste|hola|yo|good (morning|afternoon|evening))( there)?$/,
    reply: (doc) =>
      doc
        ? `Hi! How can I help you? Ask me anything about your documents, for example "What is ${doc} about?"`
        : 'Hi! How can I help you? Upload a document on the left, then ask me anything about it.',
  },
  {
    pattern: /^(thanks?|thank you|thx|ty|ok(ay)?|cool|great|nice|got it)( so much| a lot)?$/,
    reply: () => "You're welcome! Ask me anything else about your documents.",
  },
  {
    pattern: /^(help|what can you do|who are you|how does this work|how do i use this)$/,
    reply: () => ABOUT_APP,
  },
  { pattern: /^(bye|goodbye|see you|see ya)$/, reply: () => 'Bye! Your documents will be here when you come back.' },
]

export function smallTalkReply(question: string, docName: string | null): string | null {
  const q = question.toLowerCase().replace(/[!?.,]+/g, ' ').replace(/\s+/g, ' ').trim()
  const match = SMALL_TALK.find((s) => s.pattern.test(q))
  if (match) return match.reply(docName)

  // Longer thanks or goodbyes ("thankyou for helping me understand this
  // document"), as long as no question follows ("thanks, but what is the fee?").
  const asksSomething =
    /\?/.test(question) ||
    /\b(what|how|why|when|where|which|who|whom|whose|can|could|would|is|are|does|do|did|explain|tell|show|list|give|summari[sz]e)\b/.test(
      q.replace(/^\S+(\s+you)?/, ''),
    )
  if (!asksSomething && /^(thanks?|thank ?you|thankyou|thanku|thx|ty|tysm|many thanks)\b/.test(q)) {
    return "You're welcome! Glad it helped. Ask me anything else about your documents."
  }
  if (!asksSomething && /^(bye|goodbye|good bye|see you|see ya)\b/.test(q)) {
    return 'Bye! Your documents will be here when you come back.'
  }
  return null
}

// Words that ask *how* to answer, not *what* about. A question made only of
// these ("please explain in a simple way") is a follow-up to the previous one.
const FOLLOW_UP_WORDS = new Set(
  ('please pls plz kindly can could would explain simple simpler simply easy easier way words detail details ' +
    'detailed more elaborate again summarize summarise summary short shorter brief briefly example examples ' +
    'mean means meaning tell say give also above previous answer last one ones point points better clear clearer ' +
    'understand understood hindi english language other second first third next rest')
    .split(' '),
)
const FOLLOW_UP_WINDOW_MINUTES = 30

/**
 * If the question has no subject of its own, returns the user's previous
 * answered question, so the follow-up is searched and answered in that context.
 */
async function previousQuestionFor(userId: string, question: string): Promise<string | null> {
  const content = tokenize(question).filter((w) => !FOLLOW_UP_WORDS.has(w))
  const startsLikeFollowUp = /^\s*(and|also|what about|how about|but)\b/i.test(question)
  if (content.length > 0 && !(startsLikeFollowUp && content.length <= 3)) return null

  const { rows } = await query<{ question: string }>(
    `SELECT question FROM exchanges
     WHERE user_id = $1 AND found AND jsonb_array_length(citations) > 0
       AND created_at > now() - make_interval(mins => $2)
     ORDER BY created_at DESC LIMIT 1`,
    [userId, FOLLOW_UP_WINDOW_MINUTES],
  )
  return rows[0]?.question ?? null
}

const askSchema = z.object({ question: z.string().trim().min(1, 'Ask a question').max(2000) })

chatRouter.post('/', async (req, res) => {
  const userId = userIdOf(req)
  const parsed = askSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message })
  const { question } = parsed.data

  // If the user presses Stop, the browser closes the request. We then skip
  // saving, so a stopped question doesn't reappear after a reload.
  let stopped = false
  res.on('close', () => {
    if (!res.writableEnded) stopped = true
  })

  const { rows: ready } = await query<{ name: string }>(
    `SELECT name FROM documents WHERE user_id = $1 AND is_latest AND status = 'ready' ORDER BY created_at DESC LIMIT 1`,
    [userId],
  )

  const greeting = smallTalkReply(question, ready[0]?.name ?? null)
  if (greeting) {
    const { rows } = await query(
      `INSERT INTO exchanges (user_id, question, answer, found, citations)
       VALUES ($1, $2, $3, true, '[]') RETURNING id, question, answer, found, citations, created_at AS "createdAt"`,
      [userId, question, greeting],
    )
    return res.json({ exchange: rows[0] })
  }

  if (!ready[0]) return res.status(400).json({ error: 'Upload a document first, then ask about it.' })

  // Follow-ups ("explain it more simply") are searched together with the
  // previous question. Only the user's own earlier question is reused, never
  // an earlier answer, so the new answer still has to come from the sources.
  const previous = await previousQuestionFor(userId, question)
  const searchText = previous ? `${previous}\n${question}` : question
  const modelQuestion = previous ? `Earlier question: ${previous}\nFollow-up question: ${question}` : question

  const chunks = await retrieve(userId, searchText)

  let found = false
  let answer = NOT_FOUND_ANSWER
  let citations: Citation[] = []

  // No evidence: refuse without calling the model at all.
  if (chunks.length > 0) {
    const sources: Source[] = chunks.map((c, i) => ({
      n: i + 1,
      documentName: c.documentName,
      pageStart: c.pageStart,
      pageEnd: c.pageEnd,
      content: c.content,
    }))
    let result
    try {
      result = await ai.answer(modelQuestion, sources)
    } catch (err) {
      console.error(`[chat] model call failed: ${err instanceof Error ? err.message.slice(0, 200) : 'unknown'}`)
      return res.status(502).json({ error: 'The AI service is not responding. Please try again in a moment.' })
    }

    // Keep only citations that point to a real source.
    const cited = new Set(
      [...result.answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])).filter((n) => n >= 1 && n <= chunks.length),
    )

    if (result.found && cited.size > 0) {
      found = true
      answer = result.answer.replace(/\[(\d+)\]/g, (m, n) => (cited.has(Number(n)) ? m : ''))
      citations = [...cited]
        .sort((a, b) => a - b)
        .map((n) => {
          const c = chunks[n - 1]
          return {
            n,
            documentId: c.documentId,
            documentName: c.documentName,
            filename: c.filename,
            version: c.version,
            pageStart: c.pageStart,
            pageEnd: c.pageEnd,
            snippet: c.content,
          }
        })
    } else if (result.found) {
      // The model claimed an answer but cited nothing: we can't show where it
      // came from, so we don't show it.
      answer = UNVERIFIED_ANSWER
    } else {
      answer = NOT_FOUND_ANSWER
    }
  }

  // Nothing in the documents, but the question is about DocChat itself: explain
  // the app instead of saying "not found". Documents always win: if they
  // answered (say, a report about some other app), we never get here.
  let usedChunks = chunks
  if (!found && isAboutApp(question)) {
    found = true
    answer = ABOUT_APP
    citations = []
    usedChunks = []
  }

  if (stopped) return

  // Remember which documents this exchange used, so deleting any of them also
  // deletes this answer (it may contain text taken from them).
  const usedDocs = [...new Set(usedChunks.map((c) => c.documentId))]
  const exchange = await withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO exchanges (user_id, question, answer, found, citations)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, question, answer, found, citations, created_at AS "createdAt"`,
      [userId, question, answer, found, JSON.stringify(citations)],
    )
    for (const docId of usedDocs) {
      await client.query(
        `INSERT INTO exchange_sources (exchange_id, document_id)
         SELECT $1, id FROM documents WHERE id = $2 AND user_id = $3`,
        [rows[0].id, docId, userId],
      )
    }
    return rows[0]
  })

  res.json({ exchange })
})

chatRouter.get('/history', async (req, res) => {
  const userId = userIdOf(req)
  const { rows } = await query(
    `SELECT e.id, e.question, e.answer, e.found, e.citations, e.created_at AS "createdAt"
     FROM exchanges e WHERE e.user_id = $1 ORDER BY e.created_at ASC LIMIT 200`,
    [userId],
  )
  // Mark citations whose document version has since been replaced.
  const { rows: current } = await query<{ id: string }>(
    `SELECT id FROM documents WHERE user_id = $1 AND is_latest`,
    [userId],
  )
  const currentIds = new Set(current.map((d) => d.id))
  for (const ex of rows) {
    ex.citations = (ex.citations as Citation[]).map((c) => ({ ...c, outdated: !currentIds.has(c.documentId) }))
  }
  res.json({ exchanges: rows })
})

chatRouter.delete('/history', async (req, res) => {
  const userId = userIdOf(req)
  await query('DELETE FROM exchanges WHERE user_id = $1', [userId])
  res.json({ ok: true })
})

/**
 * Deletes one exchange and every exchange after it. Used when the user edits a
 * question: like ChatGPT, the conversation continues from the edited question.
 */
chatRouter.delete('/:id', async (req, res) => {
  const userId = userIdOf(req)
  if (!z.string().uuid().safeParse(req.params.id).success) return res.status(404).json({ error: 'Message not found' })
  const result = await query(
    `DELETE FROM exchanges WHERE user_id = $1 AND created_at >=
       (SELECT created_at FROM exchanges WHERE id = $2 AND user_id = $1)`,
    [userId, req.params.id],
  )
  if (result.rowCount === 0) return res.status(404).json({ error: 'Message not found' })
  res.json({ ok: true, deleted: result.rowCount })
})