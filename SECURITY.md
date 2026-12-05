# Security policy

Smart-Factor handles (simulated) tax and payment data, so the repository follows these rules from day one.

## Secrets

- Never commit API keys, database URLs or passwords, JWT signing keys, SMTP passwords or tokens.
- Keep local values in `.env` files (ignored by git). Share them with the team privately, never in issues, PRs or chat screenshots.
- If a secret is committed by mistake, tell the leader immediately; the key must be rotated, not just deleted from the code.

## Data

- Use only synthetic invoices, fake TPINs and fake phone numbers.
- No real customer, taxpayer or student personal data in code, fixtures, screenshots or the submission video.

## Code

- All money calculations live in the rules engine and must have unit tests.
- The app never connects to PostgreSQL directly; it goes through the auth API, which checks the user's role on every request. PostgreSQL row-level security policies back this up.
- PINs and one-time codes are stored only as salted hashes.
- Every state change (invoice added, approval, advance, credit note, settlement) is written to the hash-chained audit log.

## Reporting a problem

Report security issues privately to the team leader (repository admin), not in a public issue.
