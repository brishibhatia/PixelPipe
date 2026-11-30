import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import multer from 'multer';
import sharp from 'sharp';
import swaggerUiDist from 'swagger-ui-dist';
import { WebSocket, WebSocketServer } from 'ws';
import { host, port, demoEnabled, maxBytes, maxPixels, rateLimit, resultsDir, uploadsDir } from './config.mjs';
import { db, isDatabaseLocked } from './db.mjs';
import { ApiError, formats, costs } from './options.mjs';
import { enqueue, listJobs, ownedJob, publicJob } from './jobs.mjs';
import { authenticate, createUser, credentials, newKey, publicUser, readKey, readSession, session } from './auth.mjs';

const app = express();
const server = createServer(app);
const sockets = new WebSocketServer({ server, path: '/live', maxPayload: 8192 });
const rooms = new Map();
const upload = multer({ limits: { fileSize: maxBytes, files: 1, fields: 0 } });
app.disable('x-powered-by');
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: { directives: { imgSrc: ["'self'", 'data:', 'blob:'], upgradeInsecureRequests: null } },
  strictTransportSecurity: process.env.NODE_ENV === 'production' ? undefined : false,
}));
app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
app.use('/api', express.json({ limit: '32kb' }));

function currentSession(req, _res, next) {
  req.user = readSession(req.get('Authorization')?.match(/^Bearer (.+)$/i)?.[1]);
  if (!req.user) throw new ApiError(401, 'SIGN_IN_REQUIRED', 'Sign in to continue.');
  next();
}
function currentKey(req, _res, next) {
  req.key = readKey(req.get('X-API-Key'));
  if (!req.key) throw new ApiError(401, 'INVALID_KEY', 'Provide a valid API key in X-API-Key.');
  next();
}
function sessionOrKey(req, res, next) {
  if (req.get('X-API-Key') !== undefined) {
    return currentKey(req, res, () => { req.user = { id: req.key.user_id }; next(); });
  }
  currentSession(req, res, next);
}
function requireAdmin(req, _res, next) {
  if (req.user.role !== 'admin') throw new ApiError(403, 'ADMIN_REQUIRED', 'Administrator access is required.');
  next();
}

let authWindows = new Map();
let currentMinute = 0;
function limitAuth(req, _res, next) {
  const minute = Math.floor(Date.now() / 60000);
  if (minute !== currentMinute) {
    currentMinute = minute;
    authWindows = new Map();
  }
  const count = authWindows.get(req.ip) ?? 0;
  if (count >= 20) throw new ApiError(429, 'AUTH_RATE_LIMIT', 'Too many attempts. Try again in a minute.');
  authWindows.set(req.ip, count + 1);
  next();
}

app.get('/api/health', (_req, res) => { db.prepare('SELECT 1').get(); res.json({ status: 'ok' }); });
app.get('/api/config', (_req, res) => res.json({ demoEnabled, costs, rateLimit }));
const apiDocs = fileURLToPath(new URL('./api-docs', import.meta.url));
app.get('/api/openapi.json', (_req, res) => res.sendFile(fileURLToPath(new URL('./openapi.json', import.meta.url))));
app.get('/api/docs', (_req, res) => res.sendFile('index.html', { root: apiDocs }));
app.get('/api/docs/init.js', (_req, res) => res.sendFile('init.js', { root: apiDocs }));
app.use('/api/docs/assets', express.static(swaggerUiDist.getAbsoluteFSPath(), { index: false, redirect: false }));

app.post('/api/auth/register', limitAuth, async (req, res) => {
  res.status(201).json(session(await createUser(credentials(req.body, true))));
});
app.post('/api/auth/login', limitAuth, async (req, res) => {
  res.json(session(await authenticate(credentials(req.body))));
});
app.post('/api/auth/demo', limitAuth, async (_req, res) => {
  if (!demoEnabled) throw new ApiError(404, 'DEMO_DISABLED', 'The demo is disabled.');
  const user = await createUser({ name: 'Demo Developer', email: `demo-${randomUUID()}@pixelpipe.invalid`, demo: true });
  res.status(201).json(session(user));
});
app.get('/api/auth/me', currentSession, (req, res) => res.json({ user: publicUser(req.user) }));
app.post('/api/auth/logout', currentSession, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE digest=?').run(req.user.session_digest);
  for (const socket of rooms.get(req.user.id) ?? []) {
    if (socket.sessionDigest === req.user.session_digest) socket.close(4001, 'Signed out');
  }
  res.sendStatus(204);
});

app.get('/api/keys', currentSession, (req, res) => {
  const minute = Math.floor(Date.now() / 60000) * 60000;
  const keys = db.prepare(`SELECT k.id,k.label,k.masked,k.created_at AS createdAt,k.revoked_at AS revokedAt,
    k.last_used_at AS lastUsedAt,CASE WHEN k.window_start=? THEN k.window_count ELSE 0 END AS used,
    (SELECT COUNT(*) FROM requests r WHERE r.key_id=k.id) AS requests
    FROM api_keys k WHERE k.user_id=? ORDER BY k.created_at DESC`).all(minute, req.user.id);
  res.json({ keys, limit: rateLimit, resetAt: minute + 60000 });
});
app.post('/api/keys/generate', currentSession, (req, res) => {
  const label = typeof req.body?.label === 'string' ? req.body.label.trim() : '';
  if (!label || label.length > 64) throw new ApiError(400, 'INVALID_KEY_LABEL', 'Enter a key name of 1–64 characters.');
  res.status(201).json(newKey(req.user.id, label));
});
app.delete('/api/keys/:id', currentSession, (req, res) => {
  const result = db.prepare('UPDATE api_keys SET revoked_at=COALESCE(revoked_at,?) WHERE id=? AND user_id=?')
    .run(Date.now(), req.params.id, req.user.id);
  if (!result.changes) throw new ApiError(404, 'KEY_NOT_FOUND', 'API key not found.');
  res.sendStatus(204);
});

app.post('/api/images/upload', sessionOrKey, upload.single('image'), async (req, res) => {
  if (!req.file) throw new ApiError(400, 'IMAGE_REQUIRED', 'Attach a file using the image field.');
  const file = req.file.buffer;
  const recognizable = file.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    || (file[0] === 255 && file[1] === 216 && file[2] === 255)
    || (file.toString('ascii', 0, 4) === 'RIFF' && file.toString('ascii', 8, 12) === 'WEBP');
  if (!recognizable) throw new ApiError(415, 'UNSUPPORTED_IMAGE', 'Upload a PNG, JPEG, or WebP image.');
  const metadata = await sharp(file, { limitInputPixels: maxPixels }).metadata().catch(() => null);
  const { width, height } = metadata?.autoOrient ?? metadata ?? {};
  if (!metadata || !formats.includes(metadata.format) || !width || !height || width * height > maxPixels ||
      (metadata.pages ?? 1) > 1) {
    throw new ApiError(415, 'UNSUPPORTED_IMAGE', 'Upload a valid, still PNG, JPEG, or WebP image under 25 megapixels.');
  }
  const id = randomUUID();
  const name = basename(req.file.originalname.replaceAll('\\', '/')).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 160) || 'image';
  const path = join(uploadsDir, id);
  try {
    const handle = await open(path, 'wx');
    try { await handle.writeFile(file); await handle.sync(); } finally { await handle.close(); }
    db.prepare('INSERT INTO images (id,user_id,name,format,width,height,bytes,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, req.user.id, name, metadata.format, width, height, file.length, Date.now());
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  }
  res.status(201).json({ id, name, format: metadata.format, width, height, bytes: file.length });
});

app.post('/api/transform', currentKey, (req, res) => {
  const { rate, error, job, replayed } = enqueue(req.key.id, req.body, req.get('Idempotency-Key'));
  res.set({
    'X-RateLimit-Limit': String(rate.limit),
    'X-RateLimit-Remaining': String(rate.remaining),
    'X-RateLimit-Reset': String(Math.floor(rate.reset / 1000)),
  });
  if (error?.status === 429) res.set('Retry-After', String(Math.max(1, Math.ceil((rate.reset - Date.now()) / 1000))));
  if (error) throw error;
  res.location(`/api/jobs/${job.id}`).status(replayed ? 200 : 202).json({ job, replayed });
});
app.get('/api/jobs', sessionOrKey, (req, res) => res.json({ jobs: listJobs(req.user.id) }));
function requireJob(req, _res, next) {
  req.job = ownedJob(req.params.jobId, req.user.id);
  if (!req.job) throw new ApiError(404, 'JOB_NOT_FOUND', 'Job not found.');
  next();
}
app.get('/api/jobs/:jobId', sessionOrKey, requireJob, (req, res) => res.json({ job: publicJob(req.job) }));
app.get('/api/jobs/:jobId/result', sessionOrKey, requireJob, (req, res, next) => {
  const job = publicJob(req.job);
  if (!job.result) throw new ApiError(409, 'RESULT_UNAVAILABLE', 'This job does not have a completed result.');
  const base = job.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_.-]/g, '-').slice(0, 100) || 'image';
  const name = `${base}-${job.operation}.${job.format === 'jpeg' ? 'jpg' : job.format}`;
  if (req.query.download === '1') res.attachment(name);
  res.type(`image/${job.format}`).sendFile(req.job.result_file, { root: resultsDir, cacheControl: false }, error => {
    if (error) next(error);
  });
});

app.get('/api/usage', currentSession, (req, res) => {
  const id = req.user.id;
  const usage = db.prepare(`SELECT
    (SELECT COUNT(*) FROM requests WHERE user_id=u.id) AS totalRequests,
    (SELECT COUNT(*) FROM requests WHERE user_id=u.id AND status>=400) AS rejectedRequests,
    (SELECT COUNT(*) FROM jobs WHERE user_id=u.id AND status='COMPLETED') AS completed,
    (SELECT COUNT(*) FROM jobs WHERE user_id=u.id AND status='FAILED') AS failed,
    (SELECT COALESCE(SUM(cost),0) FROM jobs WHERE user_id=u.id AND status='COMPLETED') AS consumed,
    balance,reserved,balance-reserved AS available FROM users u WHERE u.id=?`).get(id);
  const midnight = Date.parse(new Date().toISOString().slice(0, 10));
  const start = midnight - 29 * 86400000;
  const counts = db.prepare(`SELECT (created_at-?)/86400000 AS day, COUNT(*) AS requests
    FROM requests WHERE user_id=? AND created_at>=? GROUP BY day`).all(start, id, start);
  const countByDay = new Map(counts.map(row => [row.day, row.requests]));
  const days = Array.from({ length: 30 }, (_, i) => ({
    date: new Date(start + i * 86400000).toISOString().slice(0, 10),
    requests: countByDay.get(i) ?? 0,
  }));
  res.json({ ...usage, failedRequests: usage.rejectedRequests + usage.failed, days });
});
app.get('/api/usage/history', currentSession, (req, res) => {
  const id = req.user.id;
  const requests = db.prepare(`SELECT r.id,r.job_id AS jobId,r.status,r.code,r.created_at AS createdAt,k.label AS keyLabel
    FROM requests r JOIN api_keys k ON k.id=r.key_id WHERE r.user_id=? ORDER BY r.id DESC LIMIT 100`).all(id);
  const transactions = db.prepare(`SELECT id,job_id AS jobId,kind,amount,balance_after AS balanceAfter,created_at AS createdAt
    FROM ledger WHERE user_id=? ORDER BY id DESC LIMIT 100`).all(id);
  res.json({ requests, transactions });
});
app.get('/api/admin', currentSession, requireAdmin, (_req, res) => {
  const totals = db.prepare(`SELECT
    (SELECT COUNT(*) FROM users WHERE demo=0) AS users,
    (SELECT COUNT(*) FROM requests) AS requests,
    (SELECT COUNT(*) FROM jobs WHERE status='COMPLETED') AS completed,
    (SELECT COALESCE(SUM(cost),0) FROM jobs WHERE status='COMPLETED') AS consumed,
    (SELECT COUNT(*) FROM api_keys WHERE revoked_at IS NULL) AS activeKeys,
    (SELECT COUNT(*) FROM jobs WHERE status='FAILED') AS failed`).get();
  const users = db.prepare(`SELECT id,name,email,role,demo,balance-reserved AS available,created_at AS createdAt
    FROM users ORDER BY created_at DESC LIMIT 100`).all();
  const jobs = db.prepare(`SELECT j.id, j.status, j.progress, j.cost, j.created_at AS createdAt, u.email,
    i.name FROM jobs j JOIN users u ON u.id=j.user_id JOIN images i ON i.id=j.image_id
    ORDER BY j.created_at DESC LIMIT 100`).all();
  const requests = db.prepare(`SELECT r.id,r.status,r.code,r.created_at AS createdAt,u.email,k.label
    FROM requests r JOIN users u ON u.id=r.user_id JOIN api_keys k ON k.id=r.key_id
    ORDER BY r.id DESC LIMIT 100`).all();
  res.json({ totals, users, jobs, requests });
});

app.use('/api', (_req, _res, next) => next(new ApiError(404, 'NOT_FOUND', 'API endpoint not found.')));
const dist = resolve('dist');
if (existsSync(join(dist, 'index.html'))) {
  app.use(express.static(dist));
  app.get('/{*path}', (_req, res) => res.sendFile(join(dist, 'index.html')));
}
app.use((_req, res) => res.status(404).send('Run npm run build before serving the dashboard.'));
app.use((error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (isDatabaseLocked(error)) {
    res.set('Retry-After', '1');
    error = new ApiError(503, 'DATABASE_BUSY', 'The database is busy. Try again shortly.');
  }
  if (error instanceof multer.MulterError) {
    error = new ApiError(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400, error.code,
      error.code === 'LIMIT_FILE_SIZE' ? 'Images must be 10 MB or smaller.' : 'Send one file in the image field.');
  }
  if (!(error instanceof ApiError) && error.status >= 400 && error.status < 500) {
    error = new ApiError(error.status, 'INVALID_REQUEST', 'The request could not be read.');
  }
  if (!(error instanceof ApiError)) {
    console.error(error);
    error = new ApiError(500, 'SERVER_ERROR', 'The request could not be completed.');
  }
  res.removeHeader('Content-Disposition');
  res.status(error.status).type('json').json({ error: { code: error.code, message: error.message } });
});

sockets.on('connection', socket => {
  const timeout = setTimeout(() => socket.close(4001, 'Authentication required'), 5000);
  socket.alive = true;
  socket.on('pong', () => { socket.alive = true; });
  socket.on('error', () => socket.terminate());
  socket.once('close', () => clearTimeout(timeout));
  socket.once('message', message => {
    let user;
    try { user = readSession(JSON.parse(message.toString()).token); } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof TypeError)) console.error('Socket authentication failed', error.message);
    }
    if (!user) { socket.close(4001, 'Authentication required'); return; }
    clearTimeout(timeout);
    const room = rooms.get(user.id) ?? new Set();
    rooms.set(user.id, room);
    socket.sessionDigest = user.session_digest;
    room.add(socket);
    const expiry = setTimeout(() => socket.close(4001, 'Session expired'), Math.max(0, user.expires_at - Date.now()));
    socket.once('close', () => {
      clearTimeout(expiry);
      room.delete(socket);
      if (!room.size) rooms.delete(user.id);
    });
    socket.send(JSON.stringify({ type: 'ready' }));
  });
});
const ping = setInterval(() => {
  for (const socket of sockets.clients) {
    if (!socket.alive) socket.terminate();
    else if (socket.readyState === WebSocket.OPEN) { socket.alive = false; socket.ping(); }
  }
}, 25000);
let cursor = db.prepare('SELECT COALESCE(MAX(seq),0) AS cursor FROM job_events').get().cursor;
const nextEvents = db.prepare('SELECT * FROM job_events WHERE seq>? ORDER BY seq LIMIT 300');
const eventPump = setInterval(() => {
  try {
    for (const event of nextEvents.all(cursor)) {
      const message = JSON.stringify({ type: 'job:update', job: JSON.parse(event.payload) });
      for (const socket of rooms.get(event.user_id) ?? []) {
        if (socket.bufferedAmount > 1024 * 1024) socket.terminate();
        else if (socket.readyState === WebSocket.OPEN) socket.send(message);
      }
      cursor = event.seq;
    }
  } catch (error) { console.error('Job update relay failed', error.message); }
}, 125);
server.listen(port, host, () => console.info(`Pixelpipe API http://${host}:${port}`));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    clearInterval(eventPump);
    clearInterval(ping);
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close(() => process.exit(0));
  });
}
