# Pixelpipe

Pixelpipe is an image processing API and developer dashboard. Register a workspace, create an API key, and submit background jobs to resize, crop, compress, convert, adjust quality, or generate thumbnails. The dashboard tracks job progress, results, request volume, and credit transactions.

## Live deployment

- [Developer dashboard](https://pixelpipe-production.up.railway.app)
- [API health](https://pixelpipe-production.up.railway.app/api/health)
- [Swagger UI](https://pixelpipe-production.up.railway.app/api/docs)
- [OpenAPI JSON](https://pixelpipe-production.up.railway.app/api/openapi.json)

The API base URL is `https://pixelpipe-production.up.railway.app/api`.

## Run locally

You need Node.js 24 LTS (24.15 or newer) and npm. The application creates a SQLite database and file storage under `data/` on first run. The minimum Node.js version includes a SQLite fix for the WAL-reset race. [Node.js 24.15.0 release notes](https://nodejs.org/en/blog/release/v24.15.0) · [SQLite WAL-reset details](https://www.sqlite.org/wal.html#the_wal_reset_bug)

```sh
npm ci
npm run dev
```

Open [the dashboard](http://127.0.0.1:5173). Vite proxies HTTP and WebSocket traffic to the API on [port 3001](http://127.0.0.1:3001/api/health). Copy [.env.example](.env.example) to `.env` to change defaults. For a production-style local run, use `npm run build` followed by `npm start` and open [port 3001](http://127.0.0.1:3001).

Open [Swagger UI](http://127.0.0.1:3001/api/docs) to try requests. The [OpenAPI JSON](http://127.0.0.1:3001/api/openapi.json) is available for import into API tools. Both routes use the same paths on a deployed instance.

## Demo script

1. Choose **Try demo** for an isolated demo workspace, or **Create an account** from the sign-in dialog. Each workspace starts with 100 credits by default. The signed-out overview displays labeled example data.
2. Open **API keys**, generate a key, and copy it from the one-time dialog.
3. Open **Image processing**, select **Use sample image** or upload a PNG, JPEG, or WebP, and paste your key. The playground can also generate a workspace key for you.
4. Select **Queue two demo jobs**. A resize and a thumbnail are queued in parallel against the same uploaded image.
5. Observe **Live updates** and the job states. Refresh while jobs are active to see the current state restored from the API. Small files can finish between screen renders.
6. Preview and download either result. In **Usage & billing**, open **Transactions** to see both reservations and charges. A fresh workspace has 97 available credits after the two jobs complete.
7. Revoke the API key if you want to demonstrate rejected requests.

For the admin walkthrough, register a regular account, then run `npm run admin:promote -- your-email@example.com` in the project environment. The **Administration** tab appears after refreshing the dashboard. Account promotion requires access to the application host.

## Architecture

```mermaid
flowchart LR
    Client[React dashboard or API client] --> API[Express API]
    API --> SQL[(SQLite queue and ledger)]
    API --> Disk[(Private files)]
    Worker[Sharp worker process] <--> SQL
    Worker <--> Disk
    SQL --> API
    API -->|WebSocket job events| Client
```

SQLite is the database and queue for this single-host MVP. A single transaction checks the key and rate window, deduplicates requests, reserves credits, and inserts the job and event. The API returns HTTP 202 immediately after the transaction. No Redis service is needed for this topology.

The worker runs in a separate process with bounded concurrency. It claims a job with an expiring lease, renews that lease while encoding, and writes to a unique per-attempt file. A reclaimed job gets a new lease token. Completion, failure, and progress updates require the current lease. A worker crash leaves the job available for a new attempt after the lease expires.

Credits move from available to reserved when a job queues. A successful job settles the hold and adds one charge. A failed job releases its hold. Only the current lease can settle, and each ledger entry type is unique per job. A client can replay an idempotency key to recover the original job ID after an interrupted request.

The API relays committed job events to authenticated WebSocket clients for the owning workspace. On reconnect the dashboard reloads its job snapshot, then merges newer events by revision. It also refreshes periodically when events are unavailable.

Uploads and results stay on the host filesystem and are owner-scoped by the API. Keep `DATA_DIR` on one persistent volume, with one deployment replica. Storage cleanup, backup scheduling, account email verification, and payment processing are outside this MVP. Demo registration can be disabled with `ALLOW_DEMO=false`. The operations that adjust quality re-encode the image. Actual output size depends on the input and quality setting.

## Deployment

The [Dockerfile](Dockerfile) installs the lockfile, builds the frontend, and runs the API and worker on one host. The frontend lives at `/`, the backend at `/api`, and the WebSocket at `/live` on the same origin.

```sh
docker build -t pixelpipe .
docker run --rm -p 127.0.0.1:3001:3001 -v pixelpipe-data:/data pixelpipe
```

### Railway

1. Run `npm ci` to install the configuration SDK. Sign in to the Railway CLI and link the repository checkout to your project and production environment. [Railway CLI](https://docs.railway.com/cli)
2. Run `railway config plan`, review the changes, then run `railway config apply`. The [Railway infrastructure definition](.railway/railway.ts) declares one Docker service, one persistent volume mounted at `/data`, and the `/api/health` readiness check. [Railway Infrastructure as Code](https://docs.railway.com/infrastructure-as-code)
3. Set the service variables with `railway variable set --service pixelpipe --skip-deploys RAILWAY_RUN_UID=0 PORT=3001 ALLOW_DEMO=true`. The UID setting gives the service write access to Railway's root-owned volume. [Railway volume permissions](https://docs.railway.com/volumes#permissions)
4. Run `railway up --service pixelpipe --environment production`. Generate the service domain with `railway domain --service pixelpipe --environment production --port 3001` if it does not already exist.
5. Open the public dashboard and verify the demo. Check `/api/health` for `{"status":"ok"}` and open `/api/docs` for Swagger UI.

## Verification and references

- `npm test` checks session handling, database configuration and rollback, workspace ownership, idempotency, concurrent reservations, lease fencing, credit settlement, revocation, and rate limiting.
- `npm run test:smoke` launches an isolated API and worker. It decodes seven downloaded results, verifies API authentication and charging, exercises WebSocket reconnect, and holds a real SQLite write lock through the API busy timeout. It kills an actual worker before settlement and checks that a resumed stale worker cannot change the winning file or charge again.
- [Project explanation](PROJECT_EXPLANATION.md)
- [API reference](docs/API.md)
- [OpenAPI specification](server/openapi.json)
- [Database schema](server/schema.sql) and [data model](docs/DATABASE.md)
- [Environment variables](.env.example)

The [sample photo](public/sample.jpg) was made with the built-in ImageGen tool and saved as JPEG for the demo.

> Generate a single photorealistic landscape image for testing an image processing dashboard. Wide 3:2 composition, alpine mountain peaks reflected in a calm turquoise lake with a dark evergreen shoreline, taken at blue hour with a muted lavender sky and the softest hint of pink at the horizon. Clear fine details in the trees and rocks, natural subtle grain, polished outdoor editorial photography. No lettering, frames, brand markings, or people.
