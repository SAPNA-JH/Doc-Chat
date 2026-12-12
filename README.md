# DocChat: chat with your documents

Sign up, upload your documents (PDF, Word, TXT, Markdown), and ask questions in plain language. Every answer shows exactly where it came from: document, version, page, and the passage itself. If the answer isn't in your documents, DocChat says so instead of guessing.

**Stack:** TypeScript throughout. Next.js 16 + Tailwind CSS frontend, Express 5 backend, PostgreSQL + pgvector, Google Gemini for embeddings and answers.

---

## How to run it

### Option 1: one command (Docker)

```bash
cp .env.example .env      # then paste a free Gemini key from https://aistudio.google.com/apikey
docker compose up --build
```

Open **http://localhost:3000**. Postgres, the API and the web app all start together; the database schema is created automatically.

> **No API key?** Leave `GEMINI_API_KEY` empty. The app runs in **mock mode**: upload, versions, delete, privacy and citations all work, but answers are simple extracts instead of AI-written answers. Useful for a quick look; use a key for a real test.

### Option 2: without Docker

You need Node 22+ and a Postgres database with the `pgvector` extension (a free [Neon](https://neon.tech) project works).

```bash
cp .env.example .env      # set GEMINI_API_KEY, JWT_SECRET and DATABASE_URL
npm run setup             # installs root, backend and frontend
npm run dev               # API on :4000, web app on http://localhost:3000
```

### Tests

```bash
npm test                  # needs a Postgres+pgvector database at TEST_DATABASE_URL
                          # (default postgres://postgres:postgres@localhost:5432/rag_test)
```

The tests run with the mock AI provider, so they are fast, free and deterministic. CI (GitHub Actions) runs them on every push against a real pgvector database.

---

## How it works

```
Upload ─► parse (page by page) ─► chunk (~1,200 chars, never across pages)
       ─► embed (Gemini, 768-d) ─► store in Postgres (text + vector + user_id)

Ask ───► embed question ─► hybrid search: vector similarity + keyword search
       ─► keep only real evidence (similar enough, or contains the key words)
       ─► nothing? → "I couldn't find this in your documents" (no model call)
       ─► else: model answers ONLY from numbered sources, citing [1] [2]
       ─► server checks every citation; no valid citation → refuse
       ─► show answer + clickable sources (document · version · page · passage)
```

| Folder | What's there |
|---|---|
| `backend/src/services/parse.ts` | PDF → text per page. Rebuilds lines from text positions so **table rows stay together** (`Premium hosting \| USD 4,500 \| 24/7`). DOCX tables are kept the same way. |
| `backend/src/services/chunk.ts` | Splits pages into chunks. Never cuts a table row; **repeats the table header** when a table continues into a new chunk. |
| `backend/src/services/retrieval.ts` | Hybrid search, scoped to the user and to the current version of each document. |
| `backend/src/services/ai.ts` | Gemini calls, the answering prompt, and the offline mock provider. |
| `backend/src/routes/chat.ts` | Refusal logic and citation checking. |
| `backend/src/services/ingest.ts` | Upload pipeline, versioning, prompt-injection warnings. |
| `backend/src/db.ts` | The whole schema, with comments. |
| `frontend/` | Next.js app: sign-in, documents panel, chat with source cards. |

---

## How each user need is handled

**1. "A wrong answer is worse than no answer, and I need to see where each answer came from."**
- Three gates before an answer is shown: (a) retrieval must find real evidence, or we refuse without calling the model; (b) the model is told to answer only from the numbered sources and to say "not found" otherwise; (c) the server checks the answer cites at least one real source. If the model "answers" without a valid citation, the user sees a refusal, not the answer.
- Every citation shows document name, version, page, and the exact passage, one click from the answer.

**2. "My documents are private. Nobody else should ever see them."**
- Every query that touches documents, chunks or answers filters by `user_id`, and retrieval checks `user_id` on **both** the chunk and the document, so one bad join can't leak.
- Asking about another user's document id returns the same 404 as a missing one (no probing).
- Sessions are httpOnly, SameSite cookies (not readable by JavaScript). Passwords are bcrypt-hashed. Login is rate-limited.
- The original file is **never written to disk**; only extracted text is kept. Logs never contain document text or questions.
- A test signs in as two users and proves neither can see, query, delete or replace the other's data.

**3. "I often upload a newer version. I can't have answers coming from the old one."**
- Uploading a file with the same name, or using **Upload new version** (works even if the new file has a different name), creates v2.
- When v2 is ready, v1's text and embeddings are **deleted**, so it is impossible for v1 to appear in an answer. Only a history line ("Replaced v1") remains.
- Until v2 finishes processing, v1 keeps answering. If v2 fails, v1 stays active and the user is told why.
- Old answers that cited v1 are marked **"older version"**.

**4. "My files are long PDFs full of tables."**
- Table-aware PDF parsing (rows kept on one line, cells separated by ` | `), header rows repeated across chunks, page-exact citations.
- **Keyword search** alongside vector search, because figures, codes and names ("clause 14.2", "INV-4471") are where embeddings are weakest.
- Up to 500 pages / 20 MB per file, processed in the background with live status.
- Scanned PDFs (images only) are detected and reported clearly instead of silently indexing nothing.

**5. "Half my documents were written by other people. I don't always know what's in them."**
- Each document gets a 2–3 sentence **summary** after upload, so you know what you've added.
- **Prompt-injection defence:** document text is wrapped as data, and the model is told never to follow instructions inside it. Uploads containing text like "ignore previous instructions" get a visible warning on the document.
- Answers quote figures as written and point out when sources disagree.

**6. "When I delete something, I expect it to be gone."**
- Deleting a document removes **every version, every chunk and embedding, and every chat answer that used it** (answers contain text taken from the document). It's a real `DELETE`, not a hidden flag. The test checks the database directly afterwards.
- **Delete account** removes everything the user ever uploaded or asked.

---

## Decisions and trade-offs

- **Refuse rather than guess.** The decision I'd defend hardest. Some answerable questions will be refused when the evidence is weak; I chose that over confident wrong answers because users said a wrong answer is worse than none. The threshold (`MIN_SIMILARITY`) is configurable.
- **Limited chat memory, on purpose.** A question with no subject of its own ("please explain in a simple way", "tell me more") is treated as a follow-up and searched together with the previous question (within 30 minutes). Only the earlier *question* is reused, never the earlier *answer*, so every answer is still built from sources and checked for citations, and deleting a document can't leave its text inside a conversation. Full multi-turn memory would make answers harder to trace.
- **Postgres + pgvector instead of a vector database.** One database means user filtering, versioning and cascading deletes are plain SQL in one transaction. At this scale (one user's documents) it's fast enough, and the HNSW index is a one-line addition when it isn't.
- **Old versions are deleted, not archived.** Simplest way to guarantee old text never appears in answers. Trade-off: you can't compare v1 and v2.
- **The original file isn't stored.** Less to protect and less to delete. Trade-off: no "open the original PDF at page 4" link; the citation shows the extracted passage instead.
- **Processing runs in the API process.** No job queue to run or explain. Trade-off: a server restart interrupts uploads in progress (they're marked failed and the user re-uploads).
- **Own auth instead of an auth service.** Small, fully understood, no third party sees user emails. Trade-off: no password reset or email verification yet.
- **Gemini.** Free tier for both embeddings and chat, strong long-context models. All AI calls sit behind one interface (`AIProvider`), so swapping providers is one file.

## What I chose not to build, and why

- **OCR for scanned PDFs.** Detected and reported clearly instead. OCR quality on tables is its own project.
- **Password reset / email verification.** Needs an email provider; not core to the question being tested.
- **Full multi-turn conversation memory.** Only simple follow-ups are supported; see above.
- **Sharing documents between users / teams.** Privacy by default was the stated need; sharing is a later feature with its own permission model.
- **Excel / PowerPoint / images.** PDF, Word and text cover the brief's documents; more parsers are easy to add in `parse.ts`.
- **Streaming answers.** Answers are short and must pass the citation check before being shown, which streaming would complicate.

## Biggest risks in this product

1. **Silent wrong answers from bad extraction.** If a PDF's table is extracted with cells in the wrong order, the model can cite a "correct-looking" passage that is wrong. Citations let users check, but not everyone will. Next step: an evaluation set of real-world PDFs with known answers, run in CI.
2. **Prompt injection.** The defences reduce but cannot eliminate the risk that a malicious document steers an answer. The model has no tools and can only produce text, which limits the damage.
3. **Data sent to a third-party model.** Document text goes to Google's API for embedding and answering. Businesses will ask where it's processed and whether it's retained; the paid tier's data terms and a self-hosted model option matter for sensitive customers.
4. **Over-refusal.** A strict evidence bar will frustrate users on vague questions. Needs tuning with real usage data.
5. **Scale.** In-process background jobs and exact vector search are fine for a first version; heavy users need a job queue and an HNSW index.

---

## AI setup

See [`docs/AI_SETUP.md`](docs/AI_SETUP.md) and [`CLAUDE.md`](CLAUDE.md): the tools, the instructions, the prompts, and where the AI was wrong.

## Troubleshooting

- **"The AI service is not responding"** — check `GEMINI_API_KEY`, and that `CHAT_MODEL` is a model your key can use (AI Studio lists them). The backend log shows the exact API error.
- **A document says "No readable text found"** — it's a scanned PDF. Export it with OCR (e.g. from a scanner app) and upload again.