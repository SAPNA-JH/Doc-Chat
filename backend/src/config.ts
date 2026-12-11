// All configuration comes from environment variables. Secrets never live in the repo.

function num(name: string, fallback: number): number {
  const v = process.env[name]
  if (v === undefined || v === '') return fallback
  const n = Number(v)
  if (Number.isNaN(n)) throw new Error(`${name} must be a number`)
  return n
}

const isProd = process.env.NODE_ENV === 'production'

export const config = {
  port: num('PORT', 4000),
  databaseUrl: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/rag',
  jwtSecret: process.env.JWT_SECRET || (isProd ? '' : 'dev-only-secret-change-me'),
  cookieSecure: process.env.COOKIE_SECURE === 'true',

  // "gemini" for real use, "mock" for offline demos and automated tests.
  aiProvider: (process.env.AI_PROVIDER || (process.env.GEMINI_API_KEY ? 'gemini' : 'mock')) as 'gemini' | 'mock',
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  chatModel: process.env.CHAT_MODEL || 'gemini-3.8-flash',
  // Tried in order when the main chat model is busy (503) or rate-limited.
  fallbackChatModels: (process.env.CHAT_FALLBACK_MODELS || 'gemini-3.5-flash,gemini-3.5-flash-lite')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean),
  embeddingModel: process.env.EMBEDDING_MODEL || 'gemini-embedding-001',
  embeddingDim: 768,

  // Upload limits
  maxFileBytes: num('MAX_FILE_MB', 20) * 1024 * 1024,
  maxPages: num('MAX_PAGES', 500),

  // Retrieval
  topK: num('TOP_K', 6),
  // Below this cosine similarity, a chunk is not treated as evidence.
  // Mock embeddings are crude word hashes, so they need a lower bar.
  minSimilarity: 0,
}
config.minSimilarity = num('MIN_SIMILARITY', config.aiProvider === 'mock' ? 0.15 : 0.5)

if (!config.jwtSecret) {
  throw new Error('JWT_SECRET must be set in production')
}
if (config.aiProvider === 'gemini' && !config.geminiApiKey) {
  throw new Error('AI_PROVIDER=gemini needs GEMINI_API_KEY')
}