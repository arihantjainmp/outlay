# cf-expense

API-first expense tracking foundation on Cloudflare Workers, with an AI-assisted SMS transaction pipeline (Phase 1).

- **Runtime**: Cloudflare Workers (TypeScript, [Hono](https://hono.dev))
- **Storage**: Cloudflare D1 (SQLite) with versioned migrations
- **AI**: Cloudflare Workers AI — System One models [Clef-2](https://developers.cloudflare.com/workers-ai/models/clef-2/) (typed choice questions → option probabilities) for decision and classification, [Clairic](https://developers.cloudflare.com/workers-ai/models/clairic/) (typed fields → values + calibrated per-field confidence) for extraction, and deterministic validation
- **API**: versioned JSON API under `/v1`, Bearer / `X-API-Key` auth, cursor pagination, structured error envelopes, request ids, structured logs
- **Firefly III**: optional integration to connect one or more [Firefly III](https://github.com/firefly-iii/firefly-iii) instances, cache their categories for transaction classification, and sync accepted expenses as Firefly withdrawals with per-transaction sync state and retry

Only Phase 1 (SMS ingestion, extraction, validation, retrieval, reprocessing) is implemented. See [Phase 2 foundation](#phase-2-foundation).

A zero-build web dashboard is served from the same Worker at `/` (see [Web UI](#web-ui)).

## Architecture

```mermaid
flowchart LR
  Client[SMS gateway / client] -->|POST /v1/messages| API[Worker API]
  API -->|store raw SMS, dedupe| DB[(D1)]
  API -->|waitUntil / sync| Pipeline[Pipeline orchestrator]
  Pipeline --> G{0. Deterministic OTP guard}
  G -->|OTP matched| OTP[complete: not_transaction · no model called]
  G -->|not OTP| D[1. Decision model]
  D -->|not a transaction| Done[complete: not_transaction]
  D -->|transaction| C[Classification model]
  C --> E[Extraction model]
  E --> V[Deterministic validation]
  V --> TX[transactions projection]
  TX --> DB
  Pipeline -->|stage traces + results| Runs[(pipeline_runs)]
  API -->|GET status / transactions| DB
  Pipeline -->|synced categories| FF[(Firefly III)]
  Pipeline -->|accepted expense| FF
```

Each AI call is a separate stage module under `src/pipeline/stages/`, talks to models only through the `AiProvider` interface (`src/ai/provider.ts`) — `decide` (System One decision/classification) and `extract` (System One extraction) — and has its own model id, input spec, zod output schema, and retry policy. Every stage uses Cloudflare's System One family; point `AI_MODEL_DECISION` or `AI_MODEL_CLASSIFICATION` at another Clef model, `AI_MODEL_EXTRACTION` at another Clairic model, or replace `AiProvider` entirely without touching the pipeline.

### Project layout

```text
src/
  index.ts                 Worker entrypoint
  app.ts                   Hono app: middleware, auth, routing, error envelope
  env.ts / deps.ts         Bindings and injectable dependencies (AI provider, clock, ids)
  routes/                  /v1/messages and /v1/transactions HTTP handlers
   services/                Processing orchestration, message detail query, Firefly expense sync
   pipeline/
    run.ts                 Stage orchestration + PipelineFailure
    stage-runner.ts        Stage execution: schema check, bounded retries
    prompts.ts             SMS state builders (SMS treated as untrusted data)
    system-one.ts          Shared Clef choice-answer parsing and confidence normalization
    stages/                decision.ts (Clef), classification.ts (Clef), extraction.ts (Clairic)
   ai/                      AiProvider interface + Workers AI implementation (Clef decide, Clairic extract)
  integrations/firefly/    Firefly III API client + AES-GCM token encryption helper
  domain/                  Types, money, dates, hashing, deterministic validation, OTP guard, Firefly types
  db/                      D1 repositories (messages, transactions, pipeline_runs, firefly)
  http/                    Errors, validation, auth, pagination, serializers
migrations/0001_initial.sql
public/                    Static dashboard (index.html, app.js, styles.css, _headers); no build step
test/                      Domain unit tests, pipeline tests, API integration tests
```

## Web UI

The Worker serves a static dashboard from `public/` via [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/) alongside the API (`/v1/*` and `/healthz` always route to the Worker; everything else is served from assets). No build step or frontend dependencies: plain ES modules and CSS with light/dark theming, and a strict CSP via `public/_headers`.

Open `http://127.0.0.1:8787/` locally (or the deployed Worker URL):

The dashboard follows a restrained, Vercel/Geist-inspired visual system: monochrome chrome with hairline borders, color reserved for status, Geist-style typography (system fallback), a responsive sidebar layout, and high-contrast light/dark themes.

- **Overview**: aggregate cards (messages, accepted transactions, needs review, Firefly connection) from `GET /v1/overview`, plus clickable recent messages and transactions.
- **Ingest SMS** dialog (`n` keyboard shortcut): sender, body, timestamp, optional location/currency/idempotency key, and a `sync` toggle; opens the new message with live status polling.
- **Messages** tab: filter by status/outcome, keyset "Load more", and a detail drawer showing the original SMS, metadata, extracted transaction, all pipeline runs (stage traces, models, attempts, duration, error, raw stage results), and a **Reprocess** action.
- **Transactions** tab: filter by status/type/currency/date range, and a detail drawer with amounts, validation flags, confidence, extraction details JSON, Firefly sync state/retry, and the preserved source SMS.
- **Firefly III** tab: connect/test/sync/activate/disconnect instances and inspect synced categories.
- **API key** dialog: when the Worker sets `API_KEY`, the UI prompts on `401` and sends the stored key as `X-API-Key` (kept in browser `localStorage`, never embedded in the static files).

## Getting started

Requirements: Node 22+, pnpm or npm, a Cloudflare account for Workers AI / deployment.

```bash
pnpm install

# 1. Create the D1 database and put the printed database_id into wrangler.jsonc
pnpm wrangler d1 create cf-expense-db

# 2. Create local tables
pnpm db:migrate:local

# 3. Optional local secrets/config
cp .dev.vars.example .dev.vars

# 4. Run locally (Workers AI is a remote binding, so `wrangler login` is required)
pnpm dev

# Verify
curl http://127.0.0.1:8787/healthz
```

`pnpm test` runs fully locally in workerd (D1 simulated, scripted AI provider); no Cloudflare credentials needed.

### Deploy

```bash
pnpm wrangler d1 migrations apply DB --remote
pnpm wrangler secret put API_KEY      # recommended: protects /v1/*
pnpm deploy
```

Set `API_KEY` in production. When it is unset, `/v1/*` is unauthenticated (convenient for local development only).

### Scripts

| Script | Action |
| --- | --- |
| `pnpm dev` | `wrangler dev` |
| `pnpm deploy` | `wrangler deploy` |
| `pnpm test` | Vitest (domain, pipeline, API, worker entrypoint) |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm types` | Regenerate `worker-configuration.d.ts` from `wrangler.jsonc` |
| `pnpm db:migrate:local` / `pnpm db:migrate:remote` | Apply D1 migrations |

### Configuration

Bindings in `wrangler.jsonc`: `DB` (D1), `AI` (Workers AI). Environment variables (all optional; `wrangler.jsonc` `vars` or `.dev.vars` / secrets):

| Variable | Default | Purpose |
| --- | --- | --- |
| `API_KEY` | unset | When set, `/v1/*` requires `Authorization: Bearer <key>` or `X-API-Key: <key>` |
 | `DEFAULT_CURRENCY` | `USD` | Fallback ISO 4217 currency when the SMS and metadata do not specify one |
 | `TOKEN_ENCRYPTION_KEY` | unset | Required for Firefly III: derives the AES-256-GCM key that encrypts stored Firefly API tokens. Set as a secret in production (`openssl rand -base64 32`) |
| `AI_MODEL_DECISION` | `@cf/cloudflare/clef-2` | System One decision model (Clef family) for the decision stage |
| `AI_MODEL_CLASSIFICATION` | `@cf/cloudflare/clef-2` | System One decision model (Clef family) for the classification stage |
| `AI_MODEL_EXTRACTION` | `@cf/cloudflare/clairic` | System One extraction model (Clairic family) for the extraction stage |
| `AI_STAGE_RETRIES` | `1` | Extra attempts per stage on provider error or invalid model output (0–5) |
| `ACCEPT_CONFIDENCE` | `0.8` | Minimum overall confidence for `accepted` |

- **Decision and classification** need a System One decision model (Clef family: `@cf/cloudflare/clef-2`, `clef-flash`, `clef-omni`); question options return calibrated probabilities.
- **Extraction** needs a System One extraction model (Clairic family: `@cf/cloudflare/clairic`, `clairic-flash`); typed fields return values plus calibrated per-field confidence and null probability.

Any stage can point at a different model independently.

## API

Base path: `/v1`. JSON in, JSON out. All timestamps are UTC ISO 8601 strings. Errors use one envelope:

```json
{ "error": { "code": "validation_error", "message": "Request validation failed", "details": [{ "path": "sender", "message": "..." }] } }
```

Successful single-resource responses are `{ "data": ... }`; lists are `{ "data": [...], "pagination": { "nextCursor": string | null } }`. Pass `cursor=<nextCursor>` to fetch the next page (newest first). Every response carries `x-request-id`.

### `POST /v1/messages`

Submit an SMS. Body (unknown fields are rejected):

| Field | Type | Notes |
| --- | --- | --- |
| `sender` | string | 1–200 chars, e.g. `+15551234567` or `HDFCBK` |
| `body` | string | 1–4096 chars, required, non-blank |
| `timestamp` | string \| number | ISO 8601 or epoch milliseconds, between 2000 and 2100 |
| `metadata` | object | Optional, ≤ 8 KB JSON. `location` (string, ≤ 256 chars) and `currency` (ISO 4217 hint) are recognized |
| `idempotencyKey` | string | Optional, 1–200 chars |

```bash
curl -X POST 'http://127.0.0.1:8787/v1/messages?sync=true' \
  -H 'content-type: application/json' \
  -d '{
    "sender": "+15551234567",
    "body": "Your card ending 1234 was charged $45.60 at Whole Foods on 2026-12-29.",
    "timestamp": "2026-12-30T18:22:00Z",
    "metadata": { "location": "San Francisco, CA" }
  }'
```

Behavior:

- **202 Accepted** — stored as `pending`, processing runs in the background (`waitUntil`). Response includes `meta.queued: true` and `Location: /v1/messages/{id}`.
- **201 Created** — with `?sync=true` (or `sync=1`), processing completes before the response returns.
- **200 OK** — duplicate: same content hash (`sender`, `timestamp`, `body`) or same `idempotencyKey`. Returns the existing message with `meta: { duplicate: true, matchedBy: "content" | "idempotency_key" }`. Duplicates are never reprocessed automatically; call the reprocess endpoint if needed.

Response `data` is the message detail: stored message fields plus `transaction` (current projection or `null`) and `latestRun` (latest pipeline run with stage traces and raw stage results, or `null`).

### `GET /v1/messages`

Query: `status` (`pending|processing|completed|failed`), `outcome` (`not_transaction|accepted|needs_review|rejected`), `limit` (1–100, default 20), `cursor`.

### `GET /v1/messages/:id`

Message + original SMS (`sender`, `body`, `receivedAt`, `location`, `metadata`) + `transaction` + `latestRun`. `404 message_not_found` when absent.

### `GET /v1/messages/:id/runs`

All processing attempts newest first (up to 50): `id`, `attempt`, `status` (`running|completed|failed`), `stageTrace` (`stage`, `model`, `status`, `attempts`, `durationMs`, `error?`), `result` (decision/classification/extraction/validation output for completed runs), `error`, timestamps.

### `POST /v1/messages/:id/reprocess`

Re-runs the pipeline for a `pending`, `completed`, or `failed` message, incrementing `attempts`. Supports `?sync=true`; otherwise returns **202** immediately and runs in the background. **409 `message_processing`** while another run holds an active claim. A `processing` claim older than 5 minutes is treated as abandoned and may be reclaimed; orphaned `running` runs are then marked failed.

- On success the message returns to `completed` with the new `outcome`; the existing transaction row is updated in place (same id, `createdAt`; refreshed `updatedAt`). If the new outcome is `not_transaction`, the old transaction row is deleted.
- On failure `status` becomes `failed`, `lastError` records the cause, and any previous transaction/outcome is preserved for inspection.

### `GET /v1/transactions`

Extracted transactions, newest first. Query: `status` (`accepted|needs_review|rejected`), `type` (`expense|income|refund|transfer|fee|cash_withdrawal|unknown`), `currency` (3-letter code, case-insensitive), `from` / `to` (ISO 8601 date or datetime filter on transaction date, UTC; date-only `to` includes the whole UTC day), `limit`, `cursor`.

Transaction fields: `id`, `messageId`, `type`, `status`, `amountMinor` (integer minor units, signed), `currency`, `amount` (decimal string), `merchant`, `transactionDate`, `account`, `cardLast4`, `direction` (`debit|credit`), `category` (normalized snake_case hint for Phase 2), `reference`, `balanceMinor`, `balance`, `confidence` (0–1), `validationFlags`, `details`, timestamps. `amountMinor` is `null` only for rejected extractions with no parseable amount. `details` holds the confidence breakdown, decision and classification option probabilities, and `extractionFieldConfidence` (per-field Clairic confidences).

### `GET /v1/transactions/:id`

Transaction plus `sourceMessage` (the preserved original SMS and metadata) and `fireflySync` (sync status, Firefly transaction/journal ids, and the stored posted Firefly `payload` when a transaction was posted).

### `PATCH /v1/transactions/:id`

Edit extracted transaction fields: `merchant`, `amount` (positive decimal), `currency` (ISO 4217), `transactionDate` (ISO date/datetime or epoch ms), `category`, `reference`, `account`, `cardLast4`. At least one field is required; unknown fields are rejected. When the edited transaction is an accepted `expense` with an active Firefly instance, the change is pushed to Firefly (create/update as needed) and the stored posted `payload` and fingerprint are refreshed; Firefly failures are recorded on `fireflySync` without discarding the local edit.

### `DELETE /v1/transactions/:id`

Deletes the local transaction and, when it was posted to Firefly III, deletes the Firefly transaction first using the sync record's instance. If Firefly returns an error (other than 404) the local transaction is kept and the API returns `502 firefly_delete_failed` so the delete can be retried. Response: `{ data: { id, deleted: true, fireflyDeleted: boolean } }`.

### Firefly III integration

Connect a Firefly III instance with a personal access token (`Authorization: Bearer <token>`). Tokens are encrypted with AES-256-GCM using `TOKEN_ENCRYPTION_KEY` and are never returned by the API. The first/newest connected instance becomes **active**; only the active instance's categories drive classification and only the active instance receives expense syncs.

| Route | Purpose |
| --- | --- |
| `POST /v1/firefly/instances` | Add + connect an instance (validates access and fetches categories synchronously). Body: `{ name, baseUrl, token, sourceAccount }`; `sourceAccount` is the Firefly asset account used as the withdrawal source. Returns 201 with instance metadata and `meta.categoriesSynced`; 502 `firefly_connection_failed` if Firefly rejects the request; 503 `firefly_encryption_key_missing` if `TOKEN_ENCRYPTION_KEY` is unset |
| `GET /v1/firefly/instances` | List instances (active first) with `categoryCount`; never includes tokens |
| `GET /v1/firefly/instances/:id` | Instance config + synced categories |
| `GET /v1/firefly/instances/:id/categories` | Cached categories `{ id, name, slug }` |
| `POST /v1/firefly/instances/:id/test` | Re-check credentials against Firefly and update `lastConnectedAt` / `lastError` |
| `POST /v1/firefly/instances/:id/sync-categories` | Re-fetch Firefly categories and replace the cached set |
 | `POST /v1/firefly/instances/:id/activate` | Make this instance active (deactivates others) |
 | `DELETE /v1/firefly/instances/:id` | Disconnect an instance (cascades cached categories and sync records) |
 | `GET /v1/firefly/syncs` | Stored Firefly-posted records (status, Firefly ids, posted `payload`, error, attempts, plus current local transaction summary) for management/edit/delete |

**Category sync during classification**: when the active instance has cached categories, the classification Clef call includes a second `choice` question `category` whose options are the synced Firefly category slugs (`uncategorized` included). The selected slug becomes `transaction.category` (authoritative over the extraction model's fallback category) and `details.classification` records `categoryName`, `categoryConfidence`, and option probabilities. Without synced categories, classification asks only the transaction-type question and extraction's fixed category enum is used as before. Re-run `POST .../sync-categories` after changing categories in Firefly; new messages use the refreshed cache.

**Expense sync**: after a message completes, accepted `expense` transactions are posted to Firefly as `withdrawal` splits: `amount` (decimal string), `currency_code`, `date`, `description`/`destination_name` from the merchant, `source_name` = instance `sourceAccount`, `category_name` = matching synced Firefly category when present, `external_id`/`internal_reference` = `cf-expense:<transactionId>`, notes with message/reference/account/card/confidence, and tags. The exact posted split is stored in `firefly_syncs.payload` on every successful create/update, so the platform can display, edit, and delete posted entries later (via transaction edit/delete APIs and the Firefly III **Posted transactions** panel). `GET /v1/transactions/:id` includes `fireflySync` (`status`: `pending|synced|failed|skipped`, `fireflyTransactionId`, `fireflyJournalId`, `payload`, `attempts`, `error`, `syncedAt`). Firefly failures never fail message processing; they mark the sync `failed` and can be retried via `POST /v1/transactions/:id/firefly-sync`. Re-syncing an unchanged synced transaction is a no-op; changed reprocessed transactions update the Firefly entry. Only accepted expenses sync for now (income/refund/transfer handling is future work).

### Other routes

- `GET /v1/overview` — aggregate dashboard counts: messages (statuses + outcomes), transactions (statuses + accepted expense/income counts), active Firefly instance, and Firefly sync counts.
- `GET /` — web dashboard (static assets).
- `GET /healthz` — DB connectivity check; no auth.

## Processing pipeline

 ```mermaid
 flowchart TD
  S[Stored SMS] --> G{0. Deterministic OTP guard}
  G -->|OTP detected| NT[outcome: not_transaction · no model called]
  G -->|no OTP| D{1. Decision}
  D -->|is_transaction = false| NT
  D -->|true| C[2. Classification: expense / income / refund / transfer / fee / cash_withdrawal / unknown]
  C --> E[3. Extraction: amount, currency, merchant, date, account, card_last4, direction, category, reference, balance, notes, confidence]
  E --> V[4. Deterministic validation]
  V -->|rejecting flag| RJ[rejected]
  V -->|confidence >= ACCEPT_CONFIDENCE| AC[accepted]
  V -->|otherwise| NR[needs_review]
```

0. **Deterministic OTP guard** (`src/domain/otp-guard.ts`) — runs before any model call. Recognizable OTP/verification-code messages (an OTP keyword near a numeric code in the same sentence, excluding card/account/reference/amount/date digits, or explicit OTP notification/instruction/validity phrases) are resolved directly to `outcome: not_transaction` with `decision.guard = "otp"` and a skipped `deterministic-otp-guard` stage trace. **No AI model is called and the message never leaves the Worker for inference.** The guard is conservative: bare warnings such as "Never share your OTP" inside a bank transaction alert do not block the transaction, and OTP code values are never copied into the decision reason or logs.
1. **Decision** (`src/pipeline/stages/decision.ts`, Clef-2) — is the SMS a real financial transaction? The SMS is passed as structured state (with an untrusted-data notice) and a single typed `choice` question (`transaction` vs `not_transaction`); the model returns per-option probabilities and confidence. If `not_transaction`, the pipeline stops with `outcome: not_transaction`. Decision probabilities are stored in the run result and transaction details.
2. **Classification** (`classification.ts`, Clef-2) — canonical transaction type via one typed `choice` question (`transaction_type`) over `expense`, `income`, `refund`, `transfer`, `fee`, `cash_withdrawal`, `unknown`, returning per-option probabilities and confidence (stored in the run result and transaction details). Common model synonyms (`purchase` → `expense`, `atm` → `cash_withdrawal`, …) are folded deterministically; unrecognized output is rejected and retried.
3. **Extraction** (`extraction.ts`, Clairic) — typed fields: amount, currency (ISO 4217 enum), merchant, transaction_date, account, card_last4, direction enum, category enum, reference, balance, notes. Each answer carries `value`, validity, `confidence`, and `p_null`; the stage rejects truncated output and retries invalid responses. Overall extraction confidence is a deterministic weighted mean of per-field confidences: amount 0.30, currency 0.15, merchant 0.15, transaction_date 0.15, direction 0.10, card_last4 0.05, category 0.05, reference 0.025, balance 0.025. Per-field confidences and null probabilities are preserved in the extraction result and transaction details. Instructions forbid full card numbers, PINs, passwords, OTPs, and account numbers in `card_last4`; validation reduces `cardLast4` to 4 digits.
4. **Validation** (`src/domain/validation.ts`) — pure function, no I/O:
   - Amounts are parsed to integer minor units (ISO 4217 exponents; handles `$1,234.56`, `1.234,56 €`, `12,34`). Missing/unparseable/zero amounts → `rejected`.
   - Currency precedence: model → `metadata.currency` → `DEFAULT_CURRENCY`; only ISO 4217 codes and known symbols are accepted, so ambiguous `$`, non-currency codes (e.g. `UTC`), and unknown symbols are flagged.
   - Transaction date: ISO date/datetime with timezone, or epoch; relative dates are resolved by the extraction model against the received timestamp. Missing/unparseable dates fall back to `receivedAt`; future (> 48 h after receipt) and older-than-400-day dates are flagged.
   - Direction is checked against type (`expense`/`fee`/`cash_withdrawal` → debit; `income`/`refund` → credit) and inferred when missing.
   - Categories are normalized to lowercase `snake_case`; placeholders (`N/A`, `unknown`, …) are dropped.
   - Overall confidence = `0.20 × decision + 0.25 × classification + 0.55 × extraction − Σ flag penalties`, clamped to `[0, 1]`.
   - Status: any rejecting flag (`amount_missing`, `amount_unparseable`, `amount_zero`) → `rejected`; else `confidence >= ACCEPT_CONFIDENCE` → `accepted`; else `needs_review`. Rejected extractions are still stored so they can be inspected/reprocessed.

Validation flags and penalties: `amount_negative` 0.05, `amount_implausibly_large` 0.30, `currency_ambiguous` 0.05, `currency_unrecognized` 0.05, `currency_defaulted` 0.10, `date_defaulted` 0.10, `date_unparseable` 0.15, `date_in_future` 0.15, `date_too_old` 0.10, `merchant_missing` 0.10, `direction_mismatch` 0.25, `direction_inferred` 0.03, `card_last4_invalid` 0.05, `type_unknown` 0.20, `decision_low_confidence` 0.05.

### Reliability and observability

- **Duplicates**: deterministic content hash (`sender\nreceivedAt\nbody`) and optional `idempotencyKey`, both unique in D1; race on insert is caught and resolved to the existing message.
- **Retries**: each AI stage retries on provider errors or schema-invalid output with bounded exponential backoff (`AI_STAGE_RETRIES`); non-retryable provider errors fail fast. The per-stage attempt count and error are stored in `pipeline_runs.stage_trace`.
- **Failures**: pipeline errors mark the message `failed` with `last_error`; retry via `POST /v1/messages/:id/reprocess`. Stale processing claims (> 5 min) are reclaimable.
- **Atomic commits**: the transaction upsert, message status update, and run completion are committed in one D1 batch.
- **Traceability**: the original SMS is immutable in `messages`; every run keeps its model ids, stage results, attempt count, duration, and error in `pipeline_runs`. OTP-guarded messages record the `deterministic-otp-guard` skipped trace and the guard rule reason, without the OTP code. Outgoing Firefly syncs keep attempts, errors, Firefly transaction/journal ids, and a content fingerprint in `firefly_syncs`.
- **Logs**: structured JSON lines for `http.request`, `http.error`, `message.processed`, `message.failed`, `message.background_error`.

### Data model

| Table | Purpose |
| --- | --- |
| `messages` | Raw SMS (`sender`, `body`, `received_at`, `location`, `metadata`), dedupe keys, processing `status`, `outcome`, `attempts`, `last_error` |
| `transactions` | Current structured projection, one row per message (stable id on reprocess), validation flags/confidence/details |
 | `pipeline_runs` | One row per processing attempt: status, stage trace, full stage results, error, timings |
 | `firefly_instances` | Connected Firefly III instances: name, base URL, encrypted token, source account, active flag, connection timestamps/error |
 | `firefly_categories` | Cached Firefly categories per instance (`firefly_category_id`, `name`, unique `slug`) |
 | `firefly_syncs` | One row per local transaction: Firefly instance, sync status, Firefly transaction/journal ids, fingerprint, attempts, error, timestamps |

Message lifecycle: `pending → processing → completed | failed`. `outcome` is `null` until a run completes, then `not_transaction | accepted | needs_review | rejected` (which equals the transaction status for transactions).

## Phase 2 foundation

Not implemented yet, but the foundation anticipates:

- **Accounts**: `transactions.account`/`cardLast4` already capture raw account hints; add an `accounts` table and `transactions.account_id` via migration, backfill from hints.
- **Categories & budgets**: `transactions.category` is already normalized snake_case and guided by a fixed category enum in the extraction model; add a taxonomy table and `category_id`, plus `budgets` keyed by category/month.
- **Income, analytics, reports**: `type` (`expense|income|refund|transfer|fee|cash_withdrawal`) and signed integer `amountMinor` + `currency` are aggregation-ready; add summary endpoints over `transactions`.
- **Review workflow**: `needs_review`/`rejected` rows are already stored with flags and confidence; add `PATCH /v1/transactions/:id` and audit tables.
- **Automatic retries / scale-out**: the processor is a plain function (`runClaimedMessage`) behind claim transitions; a Cloudflare Queue consumer or Workflow can call it without changing the pipeline or API.
- **Schema evolution**: add new tables/columns through `migrations/`; API routes and repositories isolate SQL from the pipeline.

## Testing

```bash
pnpm typecheck
pnpm test
```

- `test/domain.test.ts` — money/date parsing and deterministic validation rules.
 - `test/otp-guard.test.ts` — deterministic OTP patterns, false-positive guards for transaction alerts that warn about OTPs, promo codes, references, amounts, and dates.
 - `test/firefly.test.ts` — Firefly III instance connect/validate/token encryption, category cache + sync, classification with Firefly category choice, expense create/update/idempotent reprocess, failure + manual retry, and OTP/non-transaction exclusion.
- `test/overview.test.ts` — overview aggregate endpoint on an empty DB and after processed messages.
- `test/pipeline.test.ts` — stage orchestration, OTP guard short-circuit with zero model calls, per-stage models, System One question/field inputs for decision/classification/extraction, per-field confidence aggregation, retries (invalid decision/classification output, truncated extraction output), failure traces, Workers AI System One response parsing, config.
- `test/api.test.ts` — full HTTP flows in workerd with real D1 migrations and a scripted AI provider: submit (sync/async), duplicates, not-a-transaction, OTP guard with no model calls, needs_review, rejected, failure/reprocess, stale claim recovery, pagination/filters, auth, validation errors, missing AI binding.
- `test/worker.test.ts` — worker entrypoint (`SELF.fetch`) against real bindings.

The dashboard is verified against the running Worker (`wrangler dev`) in a browser.
