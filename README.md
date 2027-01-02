# Outlay

Outlay is an open-source, API-first personal expense tracker on Cloudflare Workers: multi-user accounts, built-in categories, monthly budgets, manual/recurring transactions, manual FX conversion, monthly reports, an AI-assisted SMS transaction pipeline, and a remote MCP server for AI agents.

- **Runtime**: Cloudflare Workers (TypeScript, [Hono](https://hono.dev))
- **Storage**: Cloudflare D1 (SQLite) with versioned migrations
- **Auth**: email/password accounts (PBKDF2-SHA256), HttpOnly session cookies, Bearer session tokens, scoped revocable API tokens, and super-admin account management with invite links
- **AI**: Workers AI System One models — [Clef-2](https://developers.cloudflare.com/workers-ai/models/clef-2/) for decision and classification, [Clairic](https://developers.cloudflare.com/workers-ai/models/clairic/) for extraction — plus a deterministic OTP guard and validation
- **AI agents**: first-class remote MCP server at `/mcp` (Streamable HTTP, stateless), scoped API tokens, discovery via `/v1/meta` and `/llms.txt`, and agent audit log
- **Dashboard**: zero-build static assets served by the same Worker at `/`

## Screenshots

![Outlay overview dashboard](docs/screenshots/overview.png)

| Reports | Agents |
| --- | --- |
| ![Outlay reports dashboard](docs/screenshots/reports.png) | ![Outlay Agents page with MCP testing](docs/screenshots/agents.png) |

| Budgets | Messages |
| --- | --- |
| ![Outlay budgets page](docs/screenshots/budgets.png) | ![Outlay SMS messages page](docs/screenshots/messages.png) |

## Architecture

```mermaid
flowchart LR
  UI[Dashboard] --> API[Worker API /v1]
  Client[SMS automation / API client] -->|Bearer API token| API
  API --> AUTH[Users · sessions · API tokens]
  API --> DB[(D1)]
  API -->|store raw SMS| DB
  API -->|waitUntil / sync| Pipeline[OTP guard → Clef decision → Clef classification → Clairic extraction → validation]
  Pipeline --> DB
  DB --> Reports[Budgets · FX conversion · Reports · Alerts]
```

Each user's data is isolated by `user_id`. Transactions come from three sources: `sms` (pipeline), `manual` (API/UI), and `recurring` (templates materialized by API or cron).

### Project layout

```text
src/
  index.ts                 Worker entrypoint (fetch + scheduled recurring cron)
  app.ts                   Hono middleware, auth, routing, error envelope
  routes/                  auth, admin, oauth, categories, budgets, fx, recurring, reports, transactions, messages, overview
  services/                processor, reports, recurring, message-detail
  pipeline/                modular SMS stages (decision.ts, classification.ts, extraction.ts) + prompts/system-one/stage-runner
  ai/                      AiProvider interface + Workers AI implementation
  domain/                  money, dates, validation, OTP guard, auth crypto, tracker types
  db/                      D1 repositories (users, admin, categories, budgets, fx, recurring, transactions, messages, runs)
  http/                    errors, validation, auth helpers, pagination, serializers
migrations/               Versioned D1 schema migrations (0001–0005)
public/                    Static dashboard (index.html, login.html, signup.html, app.js, auth.js, styles.css, _headers, llms.txt, fonts/, shortcuts/)
scripts/                   Signed iPhone Shortcut builder and initial super-admin grant CLI
test/                      Domain, OTP, pipeline, API, tracker, overview, agent, oauth, admin, worker tests
```

## Dashboard

Open `http://127.0.0.1:8787/` after starting the Worker. Unauthenticated visits redirect to the dedicated `/login` page; `/signup` creates a new account. Sidebar navigation is grouped into collapsible Vercel-style sections (Insights, Spending, Automation, Account) with persisted open/closed state.

- **Overview**: monthly spending/budget remaining strip, message/transaction/review cards, recent activity.
- **Messages**: raw SMS status, location label/coordinates with a small OpenStreetMap preview, filters (status, outcome, received date range, sender, text search), page-number pagination with 10/25/50/100 page-size selector and result totals, detail drawer with original SMS, extracted transaction, stage traces/models/durations, and reprocess.
- **Transactions**: filters (status, type, currency, category, source, search, date range), manual **Add transaction**, detail drawer, edit (including type, notes, tags), delete.
- **Budgets**: month picker, budget summary, alerts, progress bars, add/edit/delete, per-month override.
- **Categories**: add, rename, delete custom categories; system `uncategorized` protected. Categories drive budgets, reports, and Clef classification.
- **Reports**: month navigator (previous/next, calendar month/year picker with data-month indicators, This month), KPI cards with month-over-month comparison, spending vs budget trend (3/6/12 months), budget performance bars with unbudgeted spend, category and merchant breakdowns, daily spending calendar heatmap, budget alerts, unconverted foreign-currency notice.
- **Recurring**: templates, Run due, Run now, Pause/Resume, Delete; daily cron also materializes due occurrences.
- **Agents**: create/revoke scoped API tokens, connected-agent overview with usage/status, MCP endpoint and handshake/tool test, OAuth 2.1 discovery/test, and Agent activity audit log.
- **Admin** (super admins only): account search/filter/pagination, enable/disable accounts with credential revocation, promote/demote super admins, create/revoke expiring invite links, signup mode toggle, and admin activity audit log.
- **Settings**: profile/display name, base currency, manual FX rates, sign out.
- **Help**: REST API quickstart with a copyable curl example, base/MCP URLs, endpoint overview, token guidance, and a signed iPhone Shortcut download.
- **Command palette** (`⌘K` / `Ctrl K`): global search across pages, actions, transactions, messages, and categories with keyboard navigation, plus a topbar search trigger.
- **Ingest SMS** (`n` shortcut): submit SMS with optional label/coordinates (or “Use my location”), preview the location on a small map, and optionally wait synchronously.

## Getting started

Requirements: Node 22+, pnpm or npm, Cloudflare account for Workers AI / deployment.

```bash
pnpm install
pnpm wrangler d1 create outlay-db   # paste database_id into wrangler.jsonc
pnpm db:migrate:local
cp .dev.vars.example .dev.vars          # optional local secrets
pnpm wrangler login                     # Workers AI remote binding
pnpm dev
curl http://127.0.0.1:8787/healthz
```

`pnpm test` runs locally in workerd (simulated D1, scripted AI provider); no Cloudflare credentials needed.

### Deploy

```bash
pnpm wrangler d1 migrations apply DB --remote
pnpm deploy
```

### Continuous deployment

`.github/workflows/ci.yml` runs typechecks, tests, and a Wrangler dry-run on every pull request and push to `main`. On pushes to `main` (or a manual `workflow_dispatch`), after tests pass, the `deploy` job applies pending D1 migrations and deploys the Worker to Cloudflare. If the Cloudflare secrets are missing, the deploy job is skipped rather than failing the workflow.

Add these repository secrets under **Settings → Secrets and variables → Actions**:

| Secret | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Cloudflare API token with **Account → Workers Scripts: Edit** and **Account → D1: Edit** permissions (the “Edit Cloudflare Workers” template plus D1 edit works) |
| `CLOUDFLARE_ACCOUNT_ID` | Your Cloudflare account ID |

The workflow uses the `production` GitHub environment and the D1 database ID committed in `wrangler.jsonc` for `outlay-db`. Never commit `CLOUDFLARE_API_TOKEN`; store it only as a GitHub secret.

Authentication is per-user (email/password). `API_KEY` remains optional as a legacy single-owner credential mapped to a local owner account; users should create revocable API tokens on the **Agents** page for scripts, Shortcuts, Tasker, and MCP agents.

### Super admin bootstrap

Existing accounts are regular users by default. Grant the first super admin explicitly after applying migrations:

```bash
pnpm admin:grant you@example.com          # remote D1
pnpm admin:grant you@example.com --local  # local D1
```

The command does not auto-promote on signup. Super admins can promote or demote other accounts in **Admin**, disable accounts (revoking sessions, API/OAuth tokens, and grants immediately), manage invite links, and switch signup between open and invite-only. A super admin remains a normal user for their own financial data and cannot read other users' transactions or messages.

### Configuration

Database and AI bindings are in `wrangler.jsonc` (`DB`, `AI`), plus a daily cron (`triggers.crons = ["0 6 * * *"]`) for recurring templates. Environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `DEFAULT_CURRENCY` | `INR` | Fallback currency when SMS/metadata omit one |
| `API_KEY` | unset | Optional legacy single-owner credential |
| `AI_MODEL_DECISION` | `@cf/cloudflare/clef-2` | Clef model for transaction decision |
| `AI_MODEL_CLASSIFICATION` | `@cf/cloudflare/clef-2` | Clef model for transaction type + category choice |
| `AI_MODEL_EXTRACTION` | `@cf/cloudflare/clairic` | Clairic model for typed extraction |
| `AI_STAGE_RETRIES` | `1` | Extra retries per AI stage on transient/invalid output |
| `ACCEPT_CONFIDENCE` | `0.8` | Minimum confidence for accepted SMS transactions |

## API

Base path `/v1`. JSON in/out, UTC ISO timestamps, envelope errors `{ "error": { "code", "message", "details"? } }`. Single resources `{ "data": ... }`; lists `{ "data": [...], "pagination"?: { "nextCursor": ... } }`.

- **OpenAPI 3.1**: `GET /openapi.json` (public) documents every route and schema.
- **Discovery**: `GET /v1/meta` returns API capabilities, configured AI models, limits, caller summary, auth scopes, and MCP endpoint details. `GET /llms.txt` provides a plain-text guide for AI agents.
- **Idempotency**: `POST /v1/transactions` accepts `Idempotency-Key` (1–200 chars). Repeating the same key and payload returns the existing transaction with `200` and `meta.duplicate: true`; reusing the key with a different payload returns `409 idempotency_conflict`. `POST /v1/messages` accepts `idempotencyKey` in the body.
- **Pagination**: every collection endpoint supports `page` + `limit` (1–100, default 100) and returns `pagination: { page, limit, total, totalPages, hasNext, hasPrevious }`. Messages and transactions also retain cursor pagination (`cursor`), mutually exclusive with `page`.
- Every environment-scoped resource is reachable through the API, including auth, categories, transactions, budgets/overrides, FX rates, recurring templates, reports, overview, and the SMS pipeline.

### AI agents & MCP

Outlay exposes two first-class agent surfaces over the same business logic:

- **REST API** (`/v1/*`) — canonical API for deterministic clients and custom automations.
- **Remote MCP server** (`/mcp`) — stateless Streamable HTTP JSON-RPC for MCP clients. Tools, resources, and prompts are filtered by the caller's token scopes. Legacy stateless clients and modern `2026-07-28` MCP clients are supported.

#### OAuth 2.1 for MCP clients

Outlay runs its own OAuth 2.1 authorization server on the Worker origin, so hosted MCP connectors can connect without a pre-created API token or a custom domain. No separate KV namespace is required: clients, grants, authorization codes, and refresh tokens are stored in D1.

| Endpoint | Purpose |
| --- | --- |
| `GET /.well-known/oauth-protected-resource/mcp` | RFC 9728 protected resource metadata (`resource`, `authorization_servers`, scopes) |
| `GET /.well-known/oauth-protected-resource` | Root protected resource metadata |
| `GET /.well-known/oauth-authorization-server` | RFC 8414 authorization server metadata |
| `POST /oauth/register` | RFC 7591 dynamic client registration |
| `GET /oauth/authorize` | Authorization request; redirects to login if needed, then shows consent |
| `POST /oauth/authorize` | Approve or deny the consent request |
| `POST /oauth/token` | `authorization_code` exchange and rotating `refresh_token` grants (`application/x-www-form-urlencoded`) |
| `POST /oauth/revoke` | RFC 7009 token revocation |

Flow details:

- Unauthenticated `/mcp` requests return `401` with `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp", scope="read write"`.
- Authorization requests require **PKCE S256**, exact registered redirect matching (loopback redirects ignore the port per RFC 8252), and the `resource` parameter identifying `<origin>/mcp`.
- OAuth scopes are `read`, `write`, and `delete` (default `read write`); `admin` remains available only on manually created API tokens. Access tokens use the same scoped auth, audit logging, and connected-agent views as API tokens.
- Access tokens expire after 1 hour. Refresh tokens rotate on every use; reuse revokes the grant. Refresh tokens expire after 30 days.
- To connect Claude or another MCP client, add `https://<your-worker>/mcp` as the remote MCP server URL and choose OAuth/DCR. The consent screen displays the client and redirect host; loopback redirects show an extra warning.
- Revoke an OAuth connection with **Agents → Connected agents → Revoke** or `POST /oauth/revoke`.
- The bundled `workers.dev` origin is sufficient. If you later attach a custom domain, the issuer URL changes and existing OAuth clients must reconnect.

Create a scoped token in **Agents → Create token**, or via `POST /v1/auth/tokens`:

```json
{ "name": "Claude Code", "scopes": ["read", "write"] }
```

Token scopes:

| Scope | Grants |
| --- | --- |
| `read` | GET endpoints, MCP read tools, resources, prompts |
| `write` | POST/PATCH/PUT operations and MCP write tools |
| `delete` | DELETE endpoints and destructive MCP tools |
| `admin` | Super-scope: profile update, API token management, and admin APIs (super-admin accounts only) |

Default new token scopes are `read` + `write`. REST scope failures return `403 insufficient_scope` with `{ requiredScope, grantedScopes }`.

MCP authentication uses the same Bearer token (session Bearer tokens also work locally):

```json
{
  "mcpServers": {
    "outlay": {
      "url": "https://<your-worker>/mcp",
      "headers": { "Authorization": "Bearer outlay_..." }
    }
  }
}
```

The MCP server exposes curated task-level tools (`get_overview`, `search`, `list_transactions`, `get_report_dashboard`, `list_budgets`, `ingest_sms`, `create_transaction`, `set_budget_override`, etc.), resources (`outlay://overview`, `outlay://reports/monthly/{month}`, `outlay://transactions/{id}`, …), and prompts (`monthly_spending_review`, `budget_checkup`, `sms_review`). See `GET /llms.txt` for the full catalog. Destructive tools require `delete` and are annotated `destructiveHint: true`; `create_transaction` supports `idempotencyKey`.

Every MCP call and scoped-token write is recorded in `agent_audit_logs`. View connected agents in **Agents** (`GET /v1/agent/connections`) and recent activity in the **Agent activity** panel on the same page (`GET /v1/agent/activity`). The Agents page can also run a live MCP handshake/tools/resources/prompts test and check OAuth discovery endpoints. Sensitive SMS bodies, notes, and raw payloads are not stored in audit details.

**Authentication**: all `/v1/*` routes except `/v1/auth/config`, `/v1/auth/register`, `/v1/auth/login`, and `/v1/auth/logout` require one of:
- `Authorization: Bearer <session-token>` (from login/register)
- `Authorization: Bearer <api-token>` (created via `/v1/auth/tokens`)
- `outlay_session` HttpOnly cookie (dashboard)
- legacy `X-API-Key` / Bearer matching `API_KEY`

### Auth & account

| Route | Purpose |
| --- | --- |
| `GET /v1/auth/config` | Public `{ signupMode: "open" | "invite" }` |
| `POST /v1/auth/register` | `{ email, password (8+), displayName?, baseCurrency?, inviteToken? }` → user + session token (`outlay_s_...`) + cookie; seeds default categories; `baseCurrency` defaults to `INR`; invite required when signup mode is invite |
| `POST /v1/auth/login` | `{ email, password }` → session token + cookie |
| `POST /v1/auth/logout` | Revoke current session and clear cookie |
| `GET /v1/auth/me` | Current user (`id`, `email`, `displayName`, `baseCurrency`, `role`) |
| `PATCH /v1/auth/me` | Update `displayName` and/or `baseCurrency` (ISO 4217) |
| `GET /v1/auth/tokens` | List API tokens (prefix, name, scopes, createdAt, lastUsedAt; raw token never shown), paginated |
| `POST /v1/auth/tokens` | `{ name, scopes? }` → raw `outlay_...` token shown once; scopes default to `["read","write"]` |
| `DELETE /v1/auth/tokens/:id` | Revoke token |

### Admin (super_admin role only)

Super-admin session or super-admin API token with the `admin` scope. OAuth/MCP tokens cannot access admin routes.

| Route | Purpose |
| --- | --- |
| `GET /v1/admin/overview` | Account/status/role/invite totals and signup mode |
| `GET /v1/admin/users` | Search (`q`), filter (`status=active|disabled`, `role=user|super_admin`), paginated |
| `GET /v1/admin/users/:id` | Account metadata and aggregate counts (no financial data) |
| `PATCH /v1/admin/users/:id` | `{ disabled?: boolean, role?: "user"|"super_admin" }`; self-modification blocked; disabling revokes all credentials; last active super admin guarded |
| `GET /v1/admin/invites` | List invites with status (`active`, `used`, `expired`, `revoked`), paginated |
| `POST /v1/admin/invites` | `{ label?, email?, maxUses? (1–100), expiresInDays? (1–90) }` → invite metadata + raw `inviteUrl`/`token` shown once |
| `DELETE /v1/admin/invites/:id` | Revoke invite |
| `GET /v1/admin/settings` / `PATCH /v1/admin/settings` | Read/update `{ signupMode: "open"|"invite" }` |
| `GET /v1/admin/audit` | Paginated admin action history |

### Categories

| Route | Purpose |
| --- | --- |
| `GET /v1/categories` | List categories (`id`, `name`, `slug`, `isSystem`, `source`), paginated |
| `GET /v1/categories/:id` | Get a single category |
| `POST /v1/categories` | `{ name }`; slug derived; 409 on duplicate slug |
| `PATCH /v1/categories/:id` | Rename; slug changes cascade to transactions, budgets, recurring templates |
| `DELETE /v1/categories/:id` | Detach transactions/recurring, delete budgets for category; system categories protected (409) |

Default categories seeded at registration: Groceries, Dining, Transport, Shopping, Bills & Utilities, Rent & Mortgage, Health, Entertainment, Travel, Education, Subscriptions, Fees, Transfers, Uncategorized.

### Transactions

| Route | Purpose |
| --- | --- |
| `GET /v1/transactions` | Filters: `status`, `type`, `currency`, `category`, `source` (`sms|manual|recurring`), `tag`, `q` (merchant/notes/reference/account/category/tags), `from`, `to`; page-number (`page` + `limit`) or cursor pagination |
| `POST /v1/transactions` | Manual transaction: `{ type?, amount, currency?, merchant?, transactionDate?, category?, reference?, account?, cardLast4?, notes?, tags? }`; defaults expense, base currency, now. Supports `Idempotency-Key` header |
| `GET /v1/transactions/:id` | Transaction + `sourceMessage` (if SMS) |
| `PATCH /v1/transactions/:id` | Edit `type`, `amount`, `currency`, `merchant`, `transactionDate`, `category`, `reference`, `account`, `cardLast4`, `notes`, `tags` |
| `DELETE /v1/transactions/:id` | Delete the transaction |

Transaction fields include `id`, `userId`-scoped access, `messageId` (nullable), `source`, `recurringId`, `type`, `status`, `amountMinor`, `currency`, `amount`, `merchant`, `transactionDate`, `account`, `cardLast4`, `direction`, `category`, `reference`, `balanceMinor`, `notes`, `tags`, `confidence`, `validationFlags`, `details`.

### Budgets

Budgets are recurring monthly limits per category, denominated in the user's current base currency. Effective limit for a month = override if present, otherwise template amount. Spending counts accepted `expense`, `fee`, `cash_withdrawal` minus `refund`. Missing FX rates exclude those transactions and surface them in `unconverted`.

| Route | Purpose |
| --- | --- |
| `GET /v1/budgets?month=YYYY-MM` | Effective budgets with `spentMinor`, `remainingMinor`, `percentUsed`, `status` (`ok|warning|exceeded`), `isOverride`, plus `meta` totals/alerts/unconverted; paginated |
| `GET /v1/budgets/alerts?month=YYYY-MM` | Budgets at/over threshold (`warning` at threshold %, `exceeded` over limit); paginated |
| `GET /v1/budgets/:id?month=YYYY-MM` | Effective budget detail with spend for a month |
| `POST /v1/budgets` | `{ category, amount, alertThresholdPct? }` (default 80) |
| `PATCH /v1/budgets/:id` | Update `category`, `amount`, `alertThresholdPct` |
| `DELETE /v1/budgets/:id` | Delete budget and overrides |
| `GET /v1/budgets/:id/overrides` | List monthly overrides for a budget, paginated |
| `PUT /v1/budgets/:id/overrides/:month` | `{ amount }` set one-month limit override |
| `DELETE /v1/budgets/:id/overrides/:month` | Remove override |

### FX rates

| Route | Purpose |
| --- | --- |
| `GET /v1/fx-rates` | Rates for current base currency, paginated |
| `GET /v1/fx-rates/:id` | Get a single FX rate |
| `PUT /v1/fx-rates/:currency` | Upsert `{ rate, effectiveDate? }`: 1 unit of `:currency` = `rate` units of base; base currency itself rejected |
| `DELETE /v1/fx-rates/:id` | Delete rate |

Conversion uses the latest rate with `effective_date <= transaction_date`; if none exists, the transaction is excluded from base-currency totals and listed as unconverted.

### Recurring templates

| Route | Purpose |
| --- | --- |
| `GET /v1/recurring` | List templates, paginated |
| `POST /v1/recurring` | `{ type, amount, currency?, frequency: daily|weekly|monthly|yearly, nextRunDate?, merchant?, category?, notes?, tags?, account?, cardLast4?, reference?, active? }` |
| `GET /v1/recurring/:id` | Template |
| `PATCH /v1/recurring/:id` | Partial update including `active`, `nextRunDate`, `frequency` |
| `DELETE /v1/recurring/:id` | Delete template (created transactions remain) |
| `POST /v1/recurring/run-due` | Materialize all due occurrences for user (capped per template) |
| `POST /v1/recurring/:id/run` | Materialize the next occurrence immediately |

Occurrences are deduplicated by `(recurring_id, scheduled_for)`; the Worker's daily `scheduled` handler runs due templates for all users.

### Search

| Route | Purpose |
| --- | --- |
| `GET /v1/search?q=...&limit=8` | Global search across transactions, messages, and categories (`q` required, `limit` 1–20) |

### Reports

| Route | Purpose |
| --- | --- |
| `GET /v1/reports/dashboard?month=YYYY-MM&months=6` | Visual dashboard report: KPI summary and prior-month comparison, budget performance and unbudgeted spending, category and merchant splits, daily spending series, monthly spending vs budget trend (1–24 months), alerts, unconverted list |
| `GET /v1/reports/monthly?month=YYYY-MM` | Spending, budget totals, budget items, alerts, category breakdown, unconverted list |
| `GET /v1/reports/trend?toMonth=YYYY-MM&months=6` | Monthly spending, budget, and transaction count trend (1–24 months) |

### SMS pipeline

| Route | Purpose |
| --- | --- |
| `POST /v1/messages` | Submit SMS `{ sender, body, timestamp, location?, metadata?, idempotencyKey? }`; `location` can be a label string or `{ latitude, longitude, altitude?, name?, street?, city?, state?, postalCode?, country?, label? }`; async `202` or `?sync=true` `201`; duplicates return `200` |
| `GET /v1/messages` | Filter by `status`, `outcome`, `sender` (substring), `q` (sender/body/location), `from`, `to` (received date/datetime); cursor pagination (`cursor`) or page-number pagination (`page` + `limit`, mutually exclusive). Pagination includes `nextCursor`, `total`, `limit`, and for page mode `page`, `totalPages`, `hasNext`, `hasPrevious` |
| `GET /v1/messages/:id` | Raw SMS + current transaction + latest run |
| `DELETE /v1/messages/:id` | Delete message, its pipeline runs, and any linked SMS-derived transaction (`deletedTransactionId`); 404 if not found |
| `GET /v1/messages/:id/runs` | All processing attempts and stage traces |
| `POST /v1/messages/:id/reprocess` | Re-run pipeline (`?sync=true` optional); 409 if actively processing |

Pipeline:
0. **Deterministic OTP guard** (`src/domain/otp-guard.ts`) — OTP/verification messages resolve to `not_transaction` before any model call.
1. **Decision** (Clef-2) — transaction vs not_transaction with probabilities.
2. **Classification** (Clef-2) — transaction type, plus category choice from the user's built-in categories when available.
3. **Extraction** (Clairic) — typed fields with per-field confidence/null probability.
4. **Validation** (`src/domain/validation.ts`) — deterministic amount/currency/date/direction/category checks, confidence weighting/penalties, status `accepted | needs_review | rejected`.

The original SMS is preserved immutably; every attempt is stored in `pipeline_runs` with model ids, stage traces, results, durations, and errors.

#### iPhone Shortcut location payload

The Shortcuts **Get Current Location** action produces a Location value. Add **Get Details of Locations** to extract `Latitude`, `Longitude`, `Altitude`, `Name`, `Street`, `City`, `State`, `ZIP Code`, and `Country`; Shortcuts commonly exposes latitude/longitude as text, so Outlay accepts both numbers and numeric strings.

Send them in the `location` field of `POST /v1/messages`:

```json
{
  "sender": "+15551234567",
  "body": "Your card ending 1234 was charged $45.60 at Whole Foods on 2026-12-29.",
  "timestamp": "2026-12-30T18:22:00Z",
  "location": {
    "latitude": "12.9716",
    "longitude": "77.5946",
    "altitude": 920,
    "name": "Whole Foods",
    "street": "12 MG Road",
    "city": "Bengaluru",
    "state": "Karnataka",
    "postalCode": "560001",
    "country": "India"
  }
}
```

The API derives a readable label (`Whole Foods, 12 MG Road, Bengaluru, Karnataka, 560001, India`) when `label` is omitted and returns the structured fields as `locationDetails`. In the Shortcut, create a Dictionary with those keys (or a JSON Text body) and pass it as the request body; `Get Contents of URL` with `Method: POST`, `Content-Type: application/json`, and `Authorization: Bearer <token>` sends it. A plain `location: "San Francisco, CA"` string and the legacy `metadata.location` string still work.

#### Signed shortcut download

The **Help** page offers a signed `Outlay SMS.shortcut` template preconfigured for this deployment. On iOS 15+, Shortcuts only imports Apple-signed `.shortcut` files (`AEA1`, a signed Apple Encrypted Archive), and signing is macOS-only via `shortcuts sign`. Signed shortcuts are stored readably by Apple/iCloud, so the API token must not be embedded; the template asks for it as an **import question** and posts the incoming SMS, timestamp, and current location to `/v1/messages`.

Rebuild the signed template on macOS for another deployment URL:

```bash
node scripts/build-shortcut.mjs https://your-worker.workers.dev
# or, for contacts-only signing:
node scripts/build-shortcut.mjs https://your-worker.workers.dev --mode people-who-know-me
```

### Other

- `GET /v1/meta` — API discovery, capabilities, configured AI models, limits, caller summary, scopes, and MCP details.
- `GET /llms.txt` — plain-text agent guide covering REST, MCP tools/resources/prompts, scopes, and safety rules.
- `POST /mcp` — remote MCP server (Streamable HTTP, stateless JSON-RPC).
- `GET /.well-known/oauth-protected-resource/mcp` / `GET /.well-known/oauth-authorization-server` — OAuth 2.1 discovery metadata.
- `POST /oauth/register`, `/oauth/authorize`, `/oauth/token`, `/oauth/revoke` — OAuth 2.1 authorization server for MCP clients.
- `GET /v1/agent/connections` — scoped tokens/agents with connection status, scope, MCP/API usage, last tool.
- `GET /v1/agent/activity` — paginated API/MCP agent audit log.
- `GET /v1/overview` — user-scoped dashboard aggregates + current-month summary/alerts.
- `GET /openapi.json` — OpenAPI 3.1 specification; public.
- `GET /healthz` — DB connectivity check; public.
- `GET /` — dashboard shell.

## Data model

| Table | Purpose |
| --- | --- |
| `users` | Email, PBKDF2 password hash, display name, base currency, role (`user`/`super_admin`), disabled timestamp |
| `signup_invites` | Hashed invite tokens, email lock, label, max uses/uses, expiry/revocation, creator |
| `system_settings` | Runtime settings such as `signup_mode` |
| `admin_audit_logs` | Admin action audit trail (actor snapshot, action, target, detail) |
| `sessions` | Hashed session tokens, expiry, last seen |
| `api_tokens` | User API tokens (hashed, prefix, scopes, last used; OAuth access tokens use nullable OAuth columns) |
| `oauth_clients` | Dynamic OAuth clients (redirect URIs, auth method, hashed secret) |
| `oauth_authorization_requests` / `oauth_authorization_codes` | Short-lived PKCE consent requests and single-use authorization codes (hashed) |
| `oauth_grants` / `oauth_refresh_tokens` | User/client grants and rotating refresh tokens (hashed) |
| `agent_audit_logs` | API-token and MCP activity audit trail (token, action, tool, status, duration) |
| `transaction_idempotency` | Per-user `Idempotency-Key` → transaction replay records |
| `categories` | Per-user categories (`slug` unique per user, system flag, source) |
| `messages` | Raw SMS, per-user dedupe hash/idempotency, processing status/outcome |
| `transactions` | SMS/manual/recurring transactions (nullable `message_id`, source, recurring id, notes, tags) |
| `pipeline_runs` | Attempt/stage trace/results/errors for SMS processing |
| `budgets` / `budget_overrides` | Recurring monthly category limits + per-month overrides |
| `fx_rates` | Manual rates per base/quote/effective date |
| `recurring_transactions` / `recurring_occurrences` | Templates + idempotent materialized occurrences |

## Testing

```bash
pnpm typecheck
pnpm test
```

Test files: `domain`, `otp-guard`, `pipeline`, `api`, `tracker` (auth/multi-user isolation, categories, manual CRUD/search, budgets/overrides/FX/reports/alerts, recurring, SMS category classification), `overview`, `agent` (scoped tokens, MCP tools/resources/prompts, audit), `oauth` (discovery, DCR, PKCE consent, token rotation/reuse, revocation, scopes), `admin` (access control, disable/revoke, role guards, invites, signup modes, audit), `worker`.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, API-first conventions, migration rules, and the checks required before opening a pull request.

## Security

Please report vulnerabilities privately following [SECURITY.md](SECURITY.md). Never commit `.dev.vars`, API tokens, credentials, real SMS content, or personal financial data. See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for community expectations.

## License

Outlay is released under the [MIT License](LICENSE).
