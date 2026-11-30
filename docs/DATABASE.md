# Database model

[The SQLite schema](../server/schema.sql) is applied on startup. The database uses WAL, foreign keys, and transactions for writes that coordinate queue and balance changes.

| Table | Purpose |
|---|---|
| `users` | Accounts, password hashes, role, credits, and active reservations |
| `sessions` | Digests of opaque sessions with user and expiry |
| `api_keys` | Digests, display masks, labels, revocation, and the per-minute counter |
| `images` | Image metadata and owner. The input file is stored under the image ID. |
| `jobs` | Queue entries and result metadata. Uniqueness on user and idempotency key protects against duplicate submission. |
| `job_events` | Committed status updates delivered over WebSocket, ordered by sequence |
| `requests` | Authenticated transformation requests, responses, key, and optional job |
| `ledger` | Credit grants, holds, charges, and releases with available balance after each transaction |

Available credit is `users.balance - users.reserved`. When a valid request queues, the balance stays the same and a hold increases `reserved`. Completion decreases both the balance and the reservation. Failure decreases the reservation only. The terminal job state, credit changes, ledger, and event commit together. Unique job and ledger keys enforce one charge or release action of each kind per job.

An expired lease allows the job to be claimed again, up to `MAX_ATTEMPTS`. Each attempt writes a separate file. The completed job points to the winning attempt's file. A hard process crash can leave an unused file that needs occasional cleanup on the host. Run backups and cleanup with the API and worker stopped so the database and both storage directories stay consistent.
