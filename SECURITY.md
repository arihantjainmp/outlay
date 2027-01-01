# Security Policy

## Supported versions

Outlay is early-stage software. Security fixes are made on the `main` branch; there are no guaranteed backports to older commits or deployments.

## Reporting a vulnerability

Please report suspected vulnerabilities privately using GitHub's **Security → Report a vulnerability** flow for this repository (private vulnerability reporting). Do not open a public issue, discussion, or pull request containing exploit details.

Include:

- a concise description of the issue and affected endpoint/page,
- reproduction steps or a proof of concept,
- expected impact,
- any suggested mitigation.

Please redact API keys, session cookies, personal data, and real SMS content from reports.

## Scope and good practices

Outlay handles authentication, personal financial records, and ingested SMS content:

- Treat API tokens, session tokens, `API_KEY`, and `.dev.vars` as secrets. Never commit them.
- Use scoped API tokens; avoid `admin` or `delete` scopes unless required.
- Report data-isolation, authorization-bypass, token-scope, audit-log, or injection issues as security findings.
- SMS bodies and financial records are user data. Do not include them in public issues or logs.

The project does not currently operate a hosted service or provide a security SLA. Self-hosted deployments are responsible for their own Cloudflare account, secrets, backups, and access controls.
