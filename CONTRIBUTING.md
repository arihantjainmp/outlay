# Contributing to Outlay

Thanks for helping improve Outlay. This project is API-first, Cloudflare-native, and intentionally focused on expense tracking and budgeting.

## Development setup

Requirements: Node.js 22+, pnpm 10+, and a Cloudflare account for Workers AI / deployment.

```bash
git clone <your-fork-url>
cd outlay
pnpm install
pnpm db:migrate:local
cp .dev.vars.example .dev.vars   # optional local overrides
pnpm dev
```

The local Worker serves the dashboard at `http://127.0.0.1:8787/` and the API at `/v1/*`.

## Checks

Run these before opening a pull request:

```bash
pnpm check          # typecheck + tests
pnpm exec wrangler deploy --dry-run
```

If you changed the UI, run `node --check public/app.js` and verify the affected pages in a browser at desktop and mobile widths.

## Project conventions

- **API-first:** every dashboard capability should be available through `/v1/*` and documented in `src/openapi.ts`. New routes must be covered by the OpenAPI route-coverage test.
- **Shared business logic:** MCP tools live in `src/mcp/server.ts` and dispatch through `src/mcp/internal-api.ts`; do not duplicate validation or serialization logic in tool handlers.
- **Agent permissions:** API tokens are scoped (`read`, `write`, `delete`, `admin`). Keep destructive operations behind `delete` and mark them with MCP `destructiveHint`.
- **Auditability:** write actions performed with API tokens and MCP tool/resource/prompt calls should remain visible in `agent_audit_logs`. Never store raw SMS bodies, notes, or secrets in audit details.
- **Migrations:** never edit an applied migration. Add a new numbered migration in `migrations/` and update the local database with `pnpm db:migrate:local`.
- **Security:** never commit `.dev.vars`, API keys, tokens, real customer data, or credentials. Use `.dev.vars.example` for documented placeholders.
- **UI:** keep the dashboard zero-build and CSP-safe. Do not add inline scripts/styles or third-party CDN dependencies.

## Pull requests

- Keep changes focused and explain the user-visible behavior.
- Include or update tests for behavior changes and edge cases.
- Update `README.md`, `public/llms.txt`, and `src/openapi.ts` when APIs, auth, agent behavior, or setup steps change.
- Confirm no secrets or generated local state are staged.

## Reporting security issues

Do not open a public issue for security vulnerabilities. Follow the process in [SECURITY.md](SECURITY.md).
