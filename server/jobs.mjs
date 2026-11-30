import { createHash, randomUUID } from 'node:crypto';
import { db, ledger, transaction } from './db.mjs';
import { leaseMs, maxAttempts, rateLimit } from './config.mjs';
import { ApiError, transformOptions } from './options.mjs';

const selection = 'SELECT j.*, i.name AS image_name FROM jobs j JOIN images i ON i.id=j.image_id';
export const hash = value => createHash('sha256').update(value).digest('hex');
export const jobRow = id => db.prepare(`${selection} WHERE j.id=?`).get(id);
export const ownedJob = (id, userId) => db.prepare(`${selection} WHERE j.id=? AND j.user_id=?`).get(id, userId);
export const listJobs = userId => db.prepare(`${selection} WHERE j.user_id=?
  ORDER BY CASE WHEN j.status IN ('QUEUED','PROCESSING') THEN 0 ELSE 1 END, j.created_at DESC, j.rowid DESC LIMIT 100`).all(userId).map(publicJob);

export function publicJob(row) {
  const options = JSON.parse(row.options);
  return {
    id: row.id, imageId: row.image_id, name: row.image_name, operation: options.operation,
    format: options.format, status: row.status, progress: row.progress, cost: row.cost,
    attempts: row.attempts, revision: row.revision, error: row.error,
    createdAt: row.created_at, updatedAt: row.updated_at,
    result: row.status === 'COMPLETED' ? {
      width: row.output_width, height: row.output_height, bytes: row.output_bytes,
      url: `/api/jobs/${row.id}/result`,
    } : null,
  };
}

function publish(id) {
  const row = jobRow(id);
  const job = publicJob(row);
  db.prepare('INSERT INTO job_events (user_id,payload) VALUES (?,?)').run(row.user_id, JSON.stringify(job));
  return job;
}

export function enqueue(keyId, body, idempotencyKey) {
  return transaction(() => {
    const key = db.prepare('SELECT * FROM api_keys WHERE id=? AND revoked_at IS NULL').get(keyId);
    if (!key) throw new ApiError(401, 'INVALID_KEY', 'The API key is invalid or revoked.');
    const now = Date.now();
    const window = Math.floor(now / 60000) * 60000;
    const used = key.window_start === window ? key.window_count : 0;
    const rate = { limit: rateLimit, remaining: Math.max(0, rateLimit - used - 1), reset: window + 60000 };
    function record(status, code, jobId = null) {
      db.prepare('INSERT INTO requests (user_id,key_id,job_id,status,code,created_at) VALUES (?,?,?,?,?,?)')
        .run(key.user_id, keyId, jobId, status, code, now);
    }
    if (used >= rateLimit) {
      record(429, 'RATE_LIMIT');
      return { rate, error: new ApiError(429, 'RATE_LIMIT', 'This key reached its request limit. Try again after the window resets.') };
    }
    db.prepare('UPDATE api_keys SET window_start=?,window_count=?,last_used_at=? WHERE id=?')
      .run(window, used + 1, now, keyId);
    try {
      if (typeof body?.imageId !== 'string') throw new ApiError(400, 'INVALID_IMAGE_ID', 'An uploaded image ID is required.');
      const image = db.prepare('SELECT * FROM images WHERE id=? AND user_id=?').get(body.imageId, key.user_id);
      if (!image) throw new ApiError(404, 'IMAGE_NOT_FOUND', 'Image not found.');
      const { options, cost } = transformOptions(body, image);
      const fingerprint = hash(JSON.stringify([image.id, options]));
      if (idempotencyKey !== undefined && !/^[\w.:-]{1,128}$/.test(idempotencyKey)) {
        throw new ApiError(400, 'INVALID_IDEMPOTENCY_KEY', 'Use 1–128 letters, numbers, or . : _ - for the idempotency key.');
      }
      const token = idempotencyKey === undefined ? `auto:${fingerprint}` : `client:${idempotencyKey}`;
      const earlier = db.prepare('SELECT id,fingerprint FROM jobs WHERE user_id=? AND idempotency_key=?')
        .get(key.user_id, token);
      if (earlier) {
        if (earlier.fingerprint !== fingerprint) throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'This idempotency key is already used for a different transformation.');
        record(200, 'REPLAYED', earlier.id);
        return { rate, job: publicJob(jobRow(earlier.id)), replayed: true };
      }
      const held = db.prepare('UPDATE users SET reserved=reserved+? WHERE id=? AND balance-reserved>=?').run(cost, key.user_id, cost);
      if (!held.changes) throw new ApiError(402, 'INSUFFICIENT_CREDITS', 'You do not have enough available credits.');
      const id = randomUUID();
      db.prepare(`INSERT INTO jobs (id,user_id,image_id,key_id,idempotency_key,fingerprint,options,cost,status,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,'QUEUED',?,?)`).run(id, key.user_id, image.id, keyId, token, fingerprint, JSON.stringify(options), cost, now, now);
      ledger(key.user_id, id, 'HOLD', cost, now);
      record(202, 'QUEUED', id);
      return { rate, job: publish(id), replayed: false };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      record(error.status, error.code);
      return { rate, error };
    }
  });
}

function settle(row, status, result, error, now) {
  db.prepare(`UPDATE jobs SET status=?,progress=?,revision=revision+1,lease_token=NULL,lease_until=NULL,
    result_file=?,output_width=?,output_height=?,output_bytes=?,error=?,updated_at=? WHERE id=?`)
    .run(status, status === 'COMPLETED' ? 100 : row.progress, result?.file ?? null, result?.width ?? null,
      result?.height ?? null, result?.size ?? null, error, now, row.id);
  const charge = status === 'COMPLETED';
  db.prepare('UPDATE users SET reserved=reserved-?, balance=balance-? WHERE id=?')
    .run(row.cost, charge ? row.cost : 0, row.user_id);
  ledger(row.user_id, row.id, charge ? 'CHARGE' : 'RELEASE', row.cost, now);
  publish(row.id);
}

export function claim() {
  const eligible = "status='QUEUED' OR (status='PROCESSING' AND lease_until<=?)";
  if (!db.prepare(`SELECT 1 FROM jobs WHERE ${eligible} LIMIT 1`).get(Date.now())) return null;
  return transaction(() => {
    const now = Date.now();
    const row = db.prepare(`SELECT * FROM jobs WHERE ${eligible} ORDER BY created_at LIMIT 1`).get(now);
    if (!row) return null;
    if (row.attempts >= maxAttempts) {
      settle(row, 'FAILED', null, 'Processing timed out after several attempts. Credits released.', now);
      return null;
    }
    const token = randomUUID();
    db.prepare(`UPDATE jobs SET status='PROCESSING',progress=15,revision=revision+1,attempts=attempts+1,
      lease_token=?,lease_until=?,updated_at=? WHERE id=?`).run(token, now + leaseMs, now, row.id);
    publish(row.id);
    return { ...row, lease_token: token };
  });
}

export function heartbeat(id, token) {
  return transaction(() => {
    const now = Date.now();
    const change = db.prepare("UPDATE jobs SET lease_until=? WHERE id=? AND status='PROCESSING' AND lease_token=? AND lease_until>?")
      .run(now + leaseMs, id, token, now);
    return Boolean(change.changes);
  });
}

export function updateProgress(id, token, progress) {
  return transaction(() => {
    const now = Date.now();
    const change = db.prepare(`UPDATE jobs SET progress=?,updated_at=?,revision=revision+1 WHERE
      id=? AND status='PROCESSING' AND lease_token=? AND lease_until>?`).run(progress, now, id, token, now);
    if (change.changes) publish(id);
    return Boolean(change.changes);
  });
}

export function finish(id, token, result, error = null) {
  return transaction(() => {
    const now = Date.now();
    const row = db.prepare("SELECT * FROM jobs WHERE id=? AND status='PROCESSING' AND lease_token=? AND lease_until>?")
      .get(id, token, now);
    if (!row) return false;
    settle(row, error ? 'FAILED' : 'COMPLETED', result, error, now);
    return true;
  });
}
