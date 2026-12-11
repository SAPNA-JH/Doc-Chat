import pg from 'pg'
import { config } from './config.js'

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 })

export async function query<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) {
  return pool.query<T>(text, params)
}

export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
}

/**
 * Schema. Every row that holds document-derived data carries user_id, and every
 * child row is removed by ON DELETE CASCADE, so deleting a document or a user
 * removes everything taken from it.
 */
const SCHEMA = `
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        text NOT NULL,              -- the document's name; new versions share it
  filename    text NOT NULL,              -- the file actually uploaded for this version
  version     int  NOT NULL,
  is_latest   boolean NOT NULL DEFAULT false,
  status      text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'ready', 'failed', 'superseded')),
  error       text,
  page_count  int,
  size_bytes  int NOT NULL,
  summary     text,
  warnings    jsonb NOT NULL DEFAULT '[]',
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, name, version)
);
CREATE INDEX IF NOT EXISTS documents_user_idx ON documents(user_id);

CREATE TABLE IF NOT EXISTS chunks (
  id          bigserial PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idx         int  NOT NULL,
  page_start  int,
  page_end    int,
  content     text NOT NULL,
  embedding   vector(768) NOT NULL,
  tsv         tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED
);
CREATE INDEX IF NOT EXISTS chunks_user_idx ON chunks(user_id);
CREATE INDEX IF NOT EXISTS chunks_doc_idx ON chunks(document_id);
CREATE INDEX IF NOT EXISTS chunks_tsv_idx ON chunks USING gin(tsv);

-- One question and its answer. Sources are linked through exchange_sources so
-- deleting a document can find (and delete) every answer built from it.
CREATE TABLE IF NOT EXISTS exchanges (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question   text NOT NULL,
  answer     text NOT NULL,
  found      boolean NOT NULL,
  citations  jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS exchanges_user_idx ON exchanges(user_id, created_at);

CREATE TABLE IF NOT EXISTS exchange_sources (
  exchange_id uuid NOT NULL REFERENCES exchanges(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  PRIMARY KEY (exchange_id, document_id)
);
CREATE INDEX IF NOT EXISTS exchange_sources_doc_idx ON exchange_sources(document_id);
`

export async function migrate() {
  await pool.query(SCHEMA)
  // A document left in "processing" means the server stopped mid-upload.
  await pool.query(
    `UPDATE documents SET status = 'failed', error = 'Processing was interrupted. Please upload again.'
     WHERE status = 'processing'`,
  )
}
