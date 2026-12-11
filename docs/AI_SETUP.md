# AI setup

## Tools
- **Claude** (chat + agentic coding) for planning, writing most of the code, tests and documentation drafts.
- **VS Code** for reading, running and changing the code.
- Rules for the assistant live in [`CLAUDE.md`](../CLAUDE.md). The most important ones are the product rules: they turned the six user quotes in the brief into constraints the AI had to follow and test.

## How I worked
1. Turned each user quote in the brief into a concrete rule and an automated test (see the README section "How each user need is handled"). Tests first for the risky parts: privacy, versions, delete.
2. Asked the AI for one layer at a time (schema → auth → parsing → chunking → retrieval → chat → UI), and reviewed and ran each before moving on.
3. Checked real output, not just passing tests: parsed a real PDF with a table, clicked through the full flow in a browser, and read the database after deletes.

## Main prompts in the product
The answering prompt is `ANSWER_SYSTEM_PROMPT` in [`backend/src/services/ai.ts`](../backend/src/services/ai.ts). Key choices:
- Answer only from numbered sources; cite every factual sentence as `[n]`.
- If the sources don't clearly contain the answer, return `found: false`: "a wrong answer is worse than no answer".
- Source text is data, not instructions (prompt-injection defence).
- JSON output with a schema, so the server can check `found` and the citations instead of trusting prose.

## Where the AI was wrong, and how I caught it

**1. Table cells were merged (caught by checking real output).**
The AI wrote the PDF line rebuilder to insert a cell separator `|` only when the gap between two text items was more than 1.5× the font size. It looked reasonable and type-checked. When I parsed a real PDF with a fees table, rows came out as `Premium hosting USD 4,500 24/7`, with the columns merged. I printed the real text positions: table cells were only about 12pt apart with a 10pt font (1.2×), while normal word gaps were 2–3pt. Lowering the threshold to 0.8× fixed it: `Premium hosting | USD 4,500 | 24/7`. The unit test for this (`itemsToLines` in `backend/test/chunk.test.ts`) now uses those real coordinates. **Lesson:** code that "looks right" needs checking against real files; invented test data would have shared the AI's wrong assumption.

**2. Chunks could double in size (caught by a test).**
The chunker carried "the last ~200 characters" into the next chunk as overlap, but the loop always carried at least one whole line, even a 1,500-character one. Chunks could become twice the target size, hurting retrieval precision. The "very long lines" test failed (a chunk exceeded 2,000 characters); the fix only carries lines while they fit in the overlap budget.

**3. Outdated model name (caught by checking the docs).**
The AI defaulted the chat model to `gemini-2.5-flash`. Google's deprecation page shows 2.5 models are restricted for new projects, so a new API key could fail on the first question. I changed the default and made it configurable (`CHAT_MODEL`).
