import express from 'express'
import cookieParser from 'cookie-parser'
import { authRouter } from './routes/auth.js'
import { documentsRouter } from './routes/documents.js'
import { chatRouter } from './routes/chat.js'
import { config } from './config.js'

export function createApp() {
  const app = express()
  app.disable('x-powered-by')
  app.use(express.json({ limit: '100kb' }))
  app.use(cookieParser())

  app.get('/api/health', (_req, res) => res.json({ ok: true, ai: config.aiProvider }))
  app.use('/api/auth', authRouter)
  app.use('/api/documents', documentsRouter)
  app.use('/api/chat', chatRouter)

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }))

  // Errors are logged without request bodies, so document text never reaches the logs.
  app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' })
    console.error(`[error] ${err?.message?.slice(0, 200) ?? 'unknown'}`)
    res.status(500).json({ error: 'Something went wrong. Please try again.' })
  })
  return app
}
