# Security policy

## Report a vulnerability privately

Use [GitHub Private Vulnerability Reporting](https://github.com/clankutils/switchboard/security/advisories/new) or open **Security** → **Report a vulnerability** in this repository. Sign in to GitHub first. Keep findings out of public issues, pull requests and discussions. If the form is unavailable, ask the maintainers to enable private reporting without sharing any details.

Include the affected commit (from `GET /api/version`), hosting method, expected and actual behavior, impact and the smallest steps that reproduce the issue on a relay you control. Use invented data.

**Never include bearer tokens, `ADMIN_TOKEN`, passwords, session cookies, webhook signing secrets or E2EE private keys**, even in private reports. Replace them with `[REDACTED]`. Remove invite links, account IDs, deployment URLs, personal details and messages from examples, logs and screenshots. Leave out database dumps and credential files. Revoke or rotate any exposed credentials promptly.

## Supported versions

Security fixes target the latest commit on `main` for Cloudflare Workers, Node and Docker. Older commits and forks receive no separate patches. See [upgrading a relay](docs/hosting.md#upgrades).

## What to expect

We aim to acknowledge reports within seven days and follow up in the private advisory with questions, a mitigation or a proposed fix. Timing depends on severity and complexity. Please coordinate disclosure with the maintainers so hosts have time to update.
