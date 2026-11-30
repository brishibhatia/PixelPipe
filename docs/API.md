# Pixelpipe API

The default development origin is `http://127.0.0.1:3001`. Use HTTPS for a public deployment. JSON requests use `Content-Type: application/json`. Endpoints that require a session accept `Authorization: Bearer <session-token>`. Image endpoints labeled **Key** accept `X-API-Key: <key>`.

Open `/api/docs` for Swagger UI or import `/api/openapi.json` into an API client. In Swagger UI, copy the `token` returned by registration, login, or demo creation into **SessionToken** under **Authorize**. Generate a key with that session, then enter the returned secret under **ApiKey** to call `POST /api/transform`. [OpenAPI specification](../server/openapi.json)

## Endpoints

| Method and path | Authentication | Behavior |
|---|---|---|
| `GET /api/health` | Public | API and database health |
| `GET /api/config` | Public | Demo status, operation costs, and rate limit |
| `GET /api/docs` | Public | Interactive Swagger UI |
| `GET /api/openapi.json` | Public | Machine-readable OpenAPI specification |
| `POST /api/auth/register` | Public | `{name,email,password}` returns `{token,user}`, HTTP 201 |
| `POST /api/auth/login` | Public | `{email,password}` returns `{token,user}` |
| `POST /api/auth/demo` | Public if enabled | Opens an isolated demo workspace, HTTP 201 |
| `GET /api/auth/me` | Session | Current account |
| `POST /api/auth/logout` | Session | Invalidates the session, HTTP 204 |
| `POST /api/keys/generate` | Session | `{label}` returns the raw `token` once, HTTP 201 |
| `GET /api/keys` | Session | Masked keys, revocation and request counts, current minute limit |
| `DELETE /api/keys/:id` | Session | Revokes the owned key, HTTP 204 |
| `POST /api/images/upload` | Session or key | Multipart field `image`, returns `{id,name,format,width,height,bytes}`, HTTP 201 |
| `POST /api/transform` | Key | Queues a transformation, returns `{job,replayed}`, HTTP 202 or 200 |
| `GET /api/jobs` | Session or key | Up to 100 jobs, with active jobs first |
| `GET /api/jobs/:jobId` | Session or key | One owned job and its current state |
| `GET /api/jobs/:jobId/result` | Session or key | Binary image after completion. Set `?download=1` for attachment headers. |
| `GET /api/usage` | Session | Counts, 30 UTC days of request totals, credits and reservations |
| `GET /api/usage/history` | Session | Latest 100 requests and latest 100 ledger entries |
| `GET /api/admin` | Administrator session | Platform totals and up to 100 recent users and jobs |

## Queue an image transformation

The upload endpoint accepts one still PNG, JPEG, or WebP image up to 10 MB and 25 megapixels. Crop coordinates refer to the image after applying EXIF orientation.

```sh
BASE=http://127.0.0.1:3001
# Set PIXELPIPE_KEY first, using a key generated from the dashboard
curl -sS "$BASE/api/images/upload" \
  -H "X-API-Key: $PIXELPIPE_KEY" -F 'image=@public/sample.jpg'

# Fill in the id returned by the upload
curl -i "$BASE/api/transform" \
  -H "X-API-Key: $PIXELPIPE_KEY" \
  -H "Idempotency-Key: demo-resize-1" \
  -H 'Content-Type: application/json' \
  -d '{"imageId":"<image-id>","operation":"resize","width":800,"height":500}'

curl -sS "$BASE/api/jobs/<job-id>" -H "X-API-Key: $PIXELPIPE_KEY"
curl -fS "$BASE/api/jobs/<job-id>/result?download=1" \
  -H "X-API-Key: $PIXELPIPE_KEY" -o transformed.jpg
```

The first response from `POST /api/transform` includes a `Location` header for the job. The state is one of `QUEUED`, `PROCESSING`, `COMPLETED`, and `FAILED`. The `progress` value is a milestone percentage. A reclaimed attempt can restart from an earlier milestone. Each status update increases the job's `revision`.

| Operation | Input fields in addition to `imageId` and `operation` | Credits |
|---|---|---:|
| `resize` | `width`, `height` from 1 to 4096 px. Uses the exact dimensions. | 2 |
| `compress` | Optional `quality` from 1 to 100. Defaults to 75. | 1 |
| `convert` | `format` is `png`, `jpeg`, or `webp`. | 2 |
| `crop` | `left`, `top`, `width`, `height`. Use nonnegative offsets and dimensions from 1 to 4096. | 2 |
| `thumbnail` | `width`, `height` from 1 to 4096 px. Uses aspect-ratio-preserving cover and center crop. | 1 |
| `quality` | Optional `quality` from 1 to 100. Defaults to 75. | 1 |

Formats are preserved for operations other than conversion. JPEG output uses a white background for transparency. For PNG, quality below 100 uses palette quantization. Compression re-encodes using the chosen quality and may produce a larger file when the source is already highly optimized.

## Idempotency and errors

Send the same optional `Idempotency-Key` to safely retry a submission. Use 1–128 ASCII letters, numbers, or `_.:-`. Matching input returns the existing job and HTTP 200. Changed input under the same key returns HTTP 409. Without a header, the server deduplicates the same uploaded image ID and normalized options within the workspace. Use a new explicit key for intentional repeats.

Transformation requests use a per-key fixed UTC-minute rate window. Responses after key authentication include `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` (Unix seconds). HTTP 429 also includes `Retry-After` in seconds. Authenticated transformation submissions, including validation errors, replays, and rate-limit rejections, appear in request history. The 429 rejections do not add to the current window counter.

Errors are JSON objects in the form `{"error":{"code":"…","message":"…"}}`. Common statuses are 400 for invalid options, 401 for invalid credentials, 402 for insufficient credits, 403 for insufficient role permissions, 404 for missing or unowned resources, 409 for conflicting idempotency input or unavailable results, 413 for oversized uploads, 415 for invalid image formats, and 429 for rate limiting.

HTTP 503 with code `DATABASE_BUSY` indicates that SQLite was still locked after the busy timeout. Wait for the `Retry-After` interval and retry a transformation submission with the same idempotency key.

## WebSocket events

Open `/live` on the API origin using `ws:` locally or `wss:` in production. Send `{"token":"<session-token>"}` as the first message within five seconds. After `{"type":"ready"}`, the connection receives `{"type":"job:update","job":{…}}` for that workspace. Fetch `GET /api/jobs` after each connection or reconnection to catch up with events missed during a disconnect. Poll the job endpoint as a fallback. Close code 4001 requires a valid session.
