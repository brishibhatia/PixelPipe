# Pixelpipe implementation

Pixelpipe exposes an image transformation API and a React dashboard. Express accepts and validates requests, SQLite stores the queue and credit ledger, and a separate Sharp worker reads inputs and writes results. The dashboard opens an authenticated WebSocket for job updates. Both processes share one local persistent volume in production.

## From login to a completed image

| Step | Implementation |
|---|---|
| Register or sign in | [server/auth.mjs](server/auth.mjs) uses scrypt with a random salt for passwords. It issues a random bearer session token and stores its SHA-256 digest and expiry in SQLite. [web/main.jsx](web/main.jsx) keeps the session in tab storage. |
| Create an API key | `newKey()` in [server/auth.mjs](server/auth.mjs) generates 32 random bytes and prefixes the encoded secret with `sk_live_`. The create response returns the secret once. The database stores its digest and display mask. |
| Upload | `POST /api/images/upload` in [server/api.mjs](server/api.mjs) limits the multipart file to 10 MB. It checks the file signature and Sharp metadata for supported formats and caps the decoded image at 25 megapixels. It stores an owner-scoped record and writes the source under an application-generated UUID. |
| Queue | `POST /api/transform` requires the key in `X-API-Key`. [server/options.mjs](server/options.mjs) validates operation options and computes their cost. `enqueue()` returns a job ID as soon as the database commits. |
| Process | `claim()` in [server/jobs.mjs](server/jobs.mjs) claims a job. [server/worker.mjs](server/worker.mjs) uses Sharp for resize, thumbnail, crop, compression, quality adjustment, or format conversion. This runs in a separate process from Express. |
| Preview and download | `GET /api/jobs/:jobId/result` queries by job ID and authenticated workspace, then streams the completed file. `?download=1` sets an attachment filename. [web/studio.jsx](web/studio.jsx) uses the response as a browser object URL. |

The dashboard shows a fresh workspace starting with 100 credits. **Queue two demo jobs** in `web/studio.jsx` submits an 800×500 resize for two credits and a 320×220 thumbnail for one credit in parallel. After both complete, balance and available credits are 97.

## Transactions, limits, and ownership

[server/db.mjs](server/db.mjs) configures a five-second busy timeout, WAL mode, `synchronous=FULL`, and foreign-key enforcement. The transaction helper acquires the write lock before reading state used for updates.

```js
export function transaction(work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}
```

WAL lets readers use a stable snapshot during writes. SQLite still serializes writers. The API holds the lock for short database operations and performs file I/O outside write transactions. If SQLite cannot obtain the lock within the timeout, the API returns HTTP 503 with `Retry-After`. Because the API uses synchronous SQLite, a contending write can delay other work in that API process while it waits. Deploy one instance with a local volume. [SQLite WAL](https://www.sqlite.org/wal.html) · [SQLite busy timeout](https://www.sqlite.org/pragma.html#pragma_busy_timeout)

In [server/jobs.mjs](server/jobs.mjs), one submission transaction verifies the key is still active, applies its fixed UTC-minute rate limit, resolves the uploaded image by workspace, deduplicates the normalized request, and reserves credits before inserting the job.

```js
const held = db.prepare('UPDATE users SET reserved=reserved+? WHERE id=? AND balance-reserved>=?').run(cost, key.user_id, cost);
if (!held.changes) throw new ApiError(402, 'INSUFFICIENT_CREDITS', 'You do not have enough available credits.');
```

The database constraint `UNIQUE(user_id, idempotency_key)` in [server/schema.sql](server/schema.sql) scopes duplicate protection to a workspace. Matching input returns the prior job. Changing the input under the same explicit key returns HTTP 409. Requests without an explicit key use a hash of the uploaded image ID and normalized options.

Key revocation sets `revoked_at` in `server/api.mjs`. Credential lookup and the queue write both check this timestamp. Rate-limited submissions return HTTP 429 with the reset information. Upload, job, and result queries use workspace IDs derived from authentication. The [API reference](docs/API.md) describes the accepted header on each endpoint.

## Worker recovery and credit settlement

Jobs progress through `QUEUED`, `PROCESSING`, `COMPLETED`, or `FAILED`. Each claim in `server/jobs.mjs` acquires a new lease token and increments `attempts`. Heartbeats extend only the current, unexpired lease. [scripts/run.mjs](scripts/run.mjs) restarts the worker if its process exits. Another worker can reclaim the job after its lease expires, up to `MAX_ATTEMPTS`.

Each attempt in `server/worker.mjs` uses a different output filename.

```js
const { id, lease_token: token } = job;
const file = `${id}-${token}`;
const path = join(resultsDir, file);
```

After writing and syncing the output, the worker calls `finish()`. Its database query checks the job ID, `PROCESSING` state, lease token, and lease expiry inside the write transaction. The winning transaction publishes the result path, subtracts the cost from the balance, clears the reservation, and inserts one `CHARGE` ledger row. A failed attempt that reaches a terminal error clears the reservation with a `RELEASE`. The ledger enforces `UNIQUE(job_id, kind)`.

A stale worker can delete only its own uncommitted output. The completed download comes from the filename selected by SQLite. A forcibly interrupted process can leave an unreferenced attempt file. The [database notes](docs/DATABASE.md) describe host storage and backup handling.

## Live updates and dashboard

`publish()` in [server/jobs.mjs](server/jobs.mjs) writes an event inside the transaction that changes the job. The event relay in [server/api.mjs](server/api.mjs) reads events by sequence and sends them to authenticated sockets for that workspace. Clients connect to `/live` and send a bearer session token in their first message. The server closes unauthenticated connections and closes the active session's sockets on logout.

[web/client.js](web/client.js) reconnects after a dropped connection. [web/main.jsx](web/main.jsx) refreshes the jobs and credit snapshot on connection and periodically as a fallback. Each job has a revision so an older HTTP snapshot cannot replace a newer socket update. [web/screens.jsx](web/screens.jsx) contains the overview, key, billing, and admin views. Admin access is enforced by Express and can be assigned from the host with [server/promote.mjs](server/promote.mjs).

## Verification and deployment

`npm test` runs [test/queue.test.mjs](test/queue.test.mjs). The tests verify rollback, concurrent submissions from separate processes, stale leases, credit settlement, rate limits, and revocation.

`npm run test:smoke` runs [scripts/smoke.mjs](scripts/smoke.mjs) with its own database and storage. It starts the real API and worker, checks uploaded file validation and access isolation, downloads and decodes the transformed images, tests socket authentication and reconnect, and deliberately holds a write lock until the API reaches its busy timeout. [scripts/worker-inspector.mjs](scripts/worker-inspector.mjs) pauses the real worker just after it writes an attempt file. The smoke suite kills one paused process and resumes another after its lease has expired and a replacement has completed the job. Both checks verify one charge and the winning download bytes.

[vite.config.mjs](vite.config.mjs) proxies the development API and WebSocket. The [Dockerfile](Dockerfile) builds the production bundle and runs both backend processes. [.railway/railway.ts](.railway/railway.ts) declares one replica, a persistent volume mounted at `/data`, and the health-check path. The [README](README.md#deployment) documents the deployment steps.
