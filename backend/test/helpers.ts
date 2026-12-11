import request from 'supertest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createApp } from '../src/app.js'
import { migrate, pool } from '../src/db.js'

export const app = createApp()

export async function resetDb() {
  await pool.query('DROP TABLE IF EXISTS exchange_sources, exchanges, chunks, documents, users CASCADE')
  await migrate()
}

export function fixture(name: string) {
  return readFileSync(path.join(import.meta.dirname, 'fixtures', name))
}

let counter = 0
/** Signs up a fresh user and returns an agent that keeps their session cookie. */
export async function newUser() {
  const agent = request.agent(app)
  const email = `user${Date.now()}${counter++}@example.com`
  const res = await agent.post('/api/auth/signup').send({ email, password: 'password123' })
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`)
  return { agent, email, id: res.body.user.id as string }
}

export async function upload(
  agent: ReturnType<typeof request.agent>,
  filename: string,
  content: Buffer,
  replaceDocumentId?: string,
) {
  const req = agent.post('/api/documents').attach('file', content, filename)
  if (replaceDocumentId) req.field('replaceDocumentId', replaceDocumentId)
  const res = await req
  if (res.status !== 202) return res
  return waitForDocument(agent, res.body.document.id)
}

/** Polls the document list until processing finishes. */
export async function waitForDocument(agent: ReturnType<typeof request.agent>, id: string) {
  for (let i = 0; i < 100; i++) {
    const res = await agent.get('/api/documents')
    const doc = res.body.documents.find((d: any) => d.id === id)
    if (doc && doc.status !== 'processing') return { status: 200, body: { document: doc } } as any
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('document never finished processing')
}

export { pool }
