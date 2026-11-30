# Paste Vault Operations Runbook

This runbook covers release checks, distributed rate limiting, MongoDB indexes, authenticated API journeys and request diagnostics.

## Environment configuration

### Required application settings

- `MONGODB_URI`
- `JWT_SECRET` (unique to Paste Vault and at least 32 characters)
- `PUBLIC_APP_URL` (canonical HTTPS origin for account emails)
- `RESEND_API_KEY`
- `RESEND_FROM_EMAIL`

Never place production values in this repository or in frontend-exposed variables.

### Distributed mutation rate limiting

Production mutation requests use a shared MongoDB fixed-window counter by default. It reuses the required `MONGODB_URI`, so no extra infrastructure or secret is needed.

Each bucket key combines the rate-limit action and a SHA-256 hash of the client address. The address itself is not persisted. An atomic MongoDB update pipeline increments the counter, and a TTL index on `expiresAt` removes expired buckets. A duplicate-key race when two serverless instances create the same first bucket is retried as an update against the winning row.

Optional Redis override:

- `UPSTASH_REDIS_REST_URL`: HTTPS Upstash REST endpoint.
- `UPSTASH_REDIS_REST_TOKEN`: server-side write-capable REST token.

Configure both variables to use Redis in place of MongoDB. A partial Redis configuration or an unavailable chosen shared store rejects mutating requests with HTTP 503 and a short `Retry-After`. The production API never silently falls back to per-instance memory when a shared store has been selected.

The `rate_limit_buckets` collection requires:
- `{ key: 1 }` unique
- `{ expiresAt: 1 }` TTL with `expireAfterSeconds: 0`

These indexes are included in `npm run indexes:ensure`. See the MongoDB index section below before running it against production.

## MongoDB indexes

The schemas declare indexes for owner-scoped reads, folder filtering, language filtering, cross-language solution lookups and due-review queues.

Run the idempotent index verification/creation command with a trusted database connection:

```bash
npm run indexes:ensure
```

The command creates or verifies these indexes:

- `code_pastes: { userId: 1, updatedAt: -1 }`
- `code_pastes: { userId: 1, isPinned: -1, updatedAt: -1 }`
- `code_pastes: { userId: 1, folderId: 1, updatedAt: -1 }`
- `code_pastes: { userId: 1, language: 1, updatedAt: -1 }`
- `code_pastes: { userId: 1, category: 1, problemTitle: 1, language: 1 }`
- `code_pastes: { userId: 1, category: 1, reviewDueAt: 1 }`
- `paste_folders: { userId: 1, nameKey: 1 }` (unique)
- `rate_limit_buckets: { key: 1 }` (unique)
- `rate_limit_buckets: { expiresAt: 1 }` (TTL, `expireAfterSeconds: 0`)

The script does not drop existing indexes. Review current index usage and query plans before removing redundant indexes. Use representative data and `explain("executionStats")` to confirm an index improves the intended query; indexes have write and storage costs.

Do not run index creation during a high-traffic release without considering collection size and index-build impact.

## Authenticated API journey

A dedicated verified test account is required. Do not use a primary personal account or another user's data.

Set environment variables in the shell that runs the script:

```bash
E2E_BASE_URL=https://your-preview-origin.example
E2E_TEST_EMAIL=your-dedicated-test-account@example.com
E2E_TEST_PASSWORD='your-test-account-password'
npm run test:e2e:auth
```

PowerShell:

```powershell
$env:E2E_BASE_URL = "https://your-preview-origin.example"
$env:E2E_TEST_EMAIL = "your-dedicated-test-account@example.com"
$env:E2E_TEST_PASSWORD = "your-test-account-password"
npm run test:e2e:auth
```

The script signs in, checks the authenticated session, creates a temporary collection and DSA solution, reads and updates the solution, checks revision history, records a review rating, checks the library, analytics, revision queue and JSON export, then attempts to delete the temporary records and sign out.

The script does not create a test account or send verification email. Cleanup is attempted in a `finally` block; inspect the dedicated test account after a failed run in case a network interruption prevented cleanup.

The authenticated journey tests the API and cookie contract. It is not a full browser/UI test and does not replace accessibility or cross-browser tests.

## Production smoke checks

Run the read-only smoke suite after a deployment:

```bash
npm run smoke:production -- https://paste-app-wine.vercel.app
```

It validates route serving, indexing headers, API rewrites, unauthenticated access guards and robots rules. It does not create or mutate user data.

## Structured API logs

API requests emit JSON log events:

- `api.request.completed`: request ID, normalized route, method, status and duration in milliseconds.
- `api.request.error`: request ID, normalized route, method, status and error type.

Object identifiers and share-link tokens are normalized out of route logs. Request bodies, authorization headers, cookies and user-provided code are not logged by this instrumentation.

Use `X-Request-Id` from a response to correlate a client report with the runtime logs. Do not ask users to share passwords, cookie values, session tokens or private snippet contents.

## Release gate

Before merging a release:

1. `npm ci`
2. `npm run check`
3. Review the GitHub Actions quality workflow.
4. Run the authenticated API journey against a dedicated preview account.
5. Run the read-only production smoke suite on the exact deployment.
6. Review runtime logs for elevated errors, 429/503 responses and latency regressions.
7. Confirm the product's environment-variable and sender-domain configuration.
8. Deploy only after the code review and release checks are complete.

A GitHub branch or pull request does not change the live Vercel deployment by itself.
