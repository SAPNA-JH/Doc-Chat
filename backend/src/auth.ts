import type { Request, Response, NextFunction } from 'express'
import jwt from 'jsonwebtoken'
import { config } from './config.js'

export const COOKIE_NAME = 'session'
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

/** The signed-in user's id. Only call this in routes behind requireAuth. */
export function userIdOf(req: Request): string {
  const id = (req as Request & { userId?: string }).userId
  if (!id) throw new Error('userIdOf called without requireAuth')
  return id
}

export function setSession(res: Response, userId: string) {
  const token = jwt.sign({ sub: userId }, config.jwtSecret, { expiresIn: '7d' })
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true, // not readable from JavaScript, so an XSS bug can't steal it
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: MAX_AGE_MS,
    path: '/',
  })
}

export function clearSession(res: Response) {
  res.clearCookie(COOKIE_NAME, { path: '/' })
}

/** Rejects the request unless it carries a valid session. Sets req.userId. */
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token = req.cookies?.[COOKIE_NAME]
  if (!token) return res.status(401).json({ error: 'Not signed in' })
  try {
    const payload = jwt.verify(token, config.jwtSecret) as { sub?: string }
    if (!payload.sub) throw new Error('no subject')
    ;(req as Request & { userId?: string }).userId = payload.sub
    next()
  } catch {
    clearSession(res)
    return res.status(401).json({ error: 'Session expired. Please sign in again.' })
  }
}
