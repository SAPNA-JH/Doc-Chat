import { Router } from 'express'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { query } from '../db.js'
import { setSession, clearSession, requireAuth, userIdOf } from '../auth.js'

export const authRouter = Router()

const credentials = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
})

// Slows down password guessing.
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: process.env.NODE_ENV === 'test' ? 1000 : 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Try again in a few minutes.' },
})

authRouter.post('/signup', limiter, async (req, res) => {
  const parsed = credentials.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message })
  const { email, password } = parsed.data

  const hash = await bcrypt.hash(password, 12)
  const result = await query<{ id: string }>(
    `INSERT INTO users (email, password_hash) VALUES ($1, $2)
     ON CONFLICT (email) DO NOTHING RETURNING id`,
    [email, hash],
  )
  if (result.rowCount === 0) return res.status(409).json({ error: 'An account with this email already exists' })

  setSession(res, result.rows[0].id)
  res.status(201).json({ user: { id: result.rows[0].id, email } })
})

authRouter.post('/login', limiter, async (req, res) => {
  const parsed = credentials.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Wrong email or password' })
  const { email, password } = parsed.data

  const { rows } = await query<{ id: string; password_hash: string }>(
    'SELECT id, password_hash FROM users WHERE email = $1',
    [email],
  )
  // Same message for "no such user" and "wrong password", so emails can't be probed.
  if (!rows[0] || !(await bcrypt.compare(password, rows[0].password_hash))) {
    return res.status(401).json({ error: 'Wrong email or password' })
  }
  setSession(res, rows[0].id)
  res.json({ user: { id: rows[0].id, email } })
})

authRouter.post('/logout', (_req, res) => {
  clearSession(res)
  res.json({ ok: true })
})

authRouter.get('/me', requireAuth, async (req, res) => {
  const userId = userIdOf(req)
  const { rows } = await query('SELECT id, email FROM users WHERE id = $1', [userId])
  if (!rows[0]) {
    clearSession(res)
    return res.status(401).json({ error: 'Not signed in' })
  }
  res.json({ user: rows[0] })
})

// Deleting the account removes every document, chunk and answer (ON DELETE CASCADE).
authRouter.delete('/me', requireAuth, async (req, res) => {
  const userId = userIdOf(req)
  await query('DELETE FROM users WHERE id = $1', [userId])
  clearSession(res)
  res.json({ ok: true })
})