# Paste Vault 2.0 Product Roadmap

## Product direction

**Paste Vault should become a personal developer knowledge system, not only a place to store code.**

The product should help a developer capture a solution, preserve the reasoning behind it, retrieve it when a similar problem appears, and revisit it until the approach becomes familiar.

The product should differentiate through three connected workflows:

1. **Personal coding memory** — searchable, connected code and learning notes.
2. **DSA learning intelligence** — revision scheduling and progress signals based on actual user activity.
3. **Developer workflow integration** — capture and retrieve knowledge without leaving the editor or browser.

This roadmap is a product plan, not a claim that every listed capability is implemented.

## Current production baseline (verified 2026-11-30)

| Capability | Repository status | Production / verification status |
| --- | --- | --- |
| Spaced-repetition review queue for saved DSA solutions | Implemented on `master` | Live in production |
| Again / Hard / Good / Easy recall ratings | Implemented on `master` | Live in production |
| Bounded SM-2-inspired scheduling logic and unit tests | Implemented on `master` | Live in production |
| Shared mutation rate limiting | MongoDB-backed shared counter is the default; Upstash Redis is an optional override | Live in production; optional Upstash override is not configured |
| Structured API request/error logs and request IDs | Implemented on `master` | Live in production |
| Owner-scoped MongoDB compound indexes | Declared in application schemas | Included in production code; physical database index presence and query-plan usage were not independently audited here |
| Idempotent index verification command | Implemented on `master` | Available; not run against production during this audit |
| Production HTTP smoke suite | Implemented on `master` | 48/48 checks passed against production revision `0ce8af906885c2dae918cefa94dc95b2901571f9` |
| Authenticated API journey | Implemented on `master` | Requires a dedicated verified test account; not run during this audit |
| AI semantic retrieval and AI coding assistant | Planned | Not implemented |
| VS Code and browser extensions | Planned | Not implemented |
| Local-first synchronization | Planned | Not implemented |

## Phase 1 — Reliability and safe operations

**Objective:** make the existing product easier to operate, debug and validate before adding more complex services.

- Use an atomic MongoDB-backed shared fixed-window counter as the default production mutation limiter.
- Allow Upstash Redis only as an explicitly configured optional override; require both URL and token values.
- Return a clear 503 when the selected shared rate-limit store is unavailable; do not silently bypass shared protection or degrade to per-instance counters in production.
- Keep the in-memory limiter for local and isolated test configurations only.
- Emit request IDs, normalized route names, HTTP status, duration and error type without logging request bodies, credentials or share tokens.
- Maintain compound indexes around owner-scoped listing, folders, language filtering, solution comparison and due reviews.
- Maintain a read-only production smoke suite and a separate authenticated API journey, and keep their coverage boundaries explicit.
- Run the authenticated journey only against a dedicated test account and clean up its temporary records.

**Acceptance criteria**

- Unit tests cover local, MongoDB-shared and optional Redis-backed rate-limit decisions.
- MongoDB is the production default; failures in an explicitly selected shared store fail closed.
- No request body, password, session token, API key or bearer share token appears in structured logs.
- Index setup is repeatable and does not require dropping existing indexes; physical index state and query plans are verified separately in the target database.
- The dedicated-account authenticated journey covers login, identity, CRUD, revision history, review scheduling, analytics, export and logout.
- A release report distinguishes public smoke results from authenticated API and browser-based checks; smoke-only validation is never described as full end-to-end coverage.

## Phase 2 — Personal coding memory and AI-assisted retrieval

**Objective:** let users retrieve saved knowledge by intent rather than exact words.

### Semantic search

- Generate embeddings for title, problem metadata, approach, takeaways and selected code context.
- Search with natural-language queries and return ranked snippets with an explanation of why each result matched.
- Combine semantic ranking with exact text, language, topic and folder filters.
- Keep search scoped to the authenticated user at every database query and vector-search stage.
- Support re-indexing and deleting embeddings when a snippet changes or is deleted.

### AI coding assistant

- Explain a saved implementation using the user's own notes as context.
- Compare two saved approaches and identify meaningful trade-offs.
- Suggest edge cases and test inputs.
- Review likely complexity and point out assumptions.
- Draft revision notes and hints.

**Guardrails**

- Use a provider adapter; do not couple product code to one vendor's SDK.
- Keep API keys on the server or use a user-managed credential flow; never place provider secrets in browser bundles.
- Require explicit consent before sending private code or notes to an external model.
- Make provider, model, data-retention and cost behavior visible in settings.
- Label generated code and analysis as suggestions; require the user to verify correctness and complexity.
- Offer keyword search when embeddings or AI are unavailable.
- Do not enable paid AI calls until a provider, budget and data policy have been selected.

**Acceptance criteria**

- Retrieval is measured against a curated set of real developer queries.
- Every result remains owner-scoped.
- Users can disable AI features and delete generated embeddings.
- Search remains useful without an AI provider.

## Phase 3 — DSA learning intelligence

**Objective:** turn saved solutions into a useful learning loop.

- Maintain topic and pattern coverage.
- Track attempted, understood, needs-review and mastered states separately.
- Add optional confidence and recall feedback.
- Identify topics with few saved examples or frequent failed recall.
- Recommend review sessions based on due work and the user's selected weekly time budget.
- Add learning streaks only from meaningful review activity, not page opens.
- Add topic-level progress trends without implying that saved snippets prove a problem was solved or accepted externally.

The current spaced-repetition queue is the first building block. The next versions should validate scheduling with real user feedback before claiming mastery prediction.

## Phase 4 — Better authoring and solution structure

**Objective:** make the workspace useful for larger problem-solving sessions.

- Evaluate Monaco Editor for multi-file editing, formatting, keyboard shortcuts, search and editor accessibility.
- Add Solution Variants: Brute Force, Better, Optimal and Alternative.
- Support multiple files per solution with explicit filenames and language metadata.
- Compare variants using side-by-side code, saved explanations and user-entered complexity.
- Keep runtime benchmarking separate until a safe, sandboxed execution service exists. Never execute untrusted code inside the main application server.

## Phase 5 — Developer workflow integrations

**Objective:** make knowledge capture available where developers work.

### VS Code extension

- Save selected code or a file to a chosen collection.
- Search and insert saved snippets.
- Authenticate through a secure device-linking flow or a narrowly scoped token.
- Provide explicit confirmation before sharing code with remote services.
- Support offline draft capture and retry.

### Browser extension

- Save selected code and source URL from supported pages.
- Capture page title and language when reliably detectable.
- Let users review the captured content before saving.
- Avoid automatic collection of page contents or credentials.

### GitHub Gist integration

- Import public and authorized private Gists.
- Preserve filenames and source metadata.
- Export selected snippets with a clear overwrite/duplicate policy.
- Start with one-time import/export before implementing bidirectional sync.

## Phase 6 — Portability and offline access

**Objective:** reduce lock-in and make a developer's knowledge portable.

- Provide a documented, versioned export format.
- Consider an optional Markdown/file-based local vault.
- Add offline read access and queued draft capture.
- Resolve sync conflicts explicitly; never silently overwrite newer content.
- Keep cloud sync optional and keep private-by-default sharing semantics.
- Preserve an export path even if a user stops using Paste Vault.

## Product quality gates

Every feature should satisfy these gates before release:

1. **Security:** server-side authentication, ownership checks, input validation and rate limiting.
2. **Reliability:** loading, empty, error, retry and partial-failure states.
3. **Accessibility:** keyboard navigation, visible focus, labels and screen-reader status.
4. **Performance:** measure before optimizing; inspect MongoDB query plans and API latency.
5. **Testing:** unit tests for logic, API tests for contracts and browser tests for critical user journeys.
6. **Privacy:** clear data flows, consent for external processing and deletion/portability controls.
7. **Documentation:** routes, environment variables, operational steps and known limitations stay current.

## Suggested success measures

Measure real user outcomes rather than counting feature checkboxes:

- Time to save a useful solution.
- Time to retrieve a relevant saved solution.
- Search success rate on representative queries.
- Percentage of due revisions completed.
- Snippet and review workflows completed without errors.
- API p50/p95 latency and error rate.
- Extension capture success rate.
- AI usage cost per successful task, if AI is enabled.

Do not publish claims such as "10x better" until a repeatable benchmark and user study support them.
