import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { pauseBeforeSettlement } from './worker-inspector.mjs';

const temporary = await mkdtemp(join(tmpdir(), 'pixelpipe-smoke-'));
const listener = createServer().listen(0, '127.0.0.1');
await once(listener, 'listening');
const port = listener.address().port;
await new Promise(resolve => listener.close(resolve));
const base = `http://127.0.0.1:${port}`;
const children = [];
const env = {
  ...process.env,
  HOST: '127.0.0.1', PORT: String(port), DATA_DIR: temporary, RATE_LIMIT: '12',
  STARTING_CREDITS: '12', WORKER_CONCURRENCY: '1', LEASE_MS: '4000', MAX_ATTEMPTS: '3',
};
function launch(path, ...args) {
  const child = spawn(process.execPath, [path, ...args], { env, stdio: 'inherit' });
  children.push(child);
  return child;
}
async function call(path, status, { token, key, method = 'GET', input, idempotency } = {}) {
  const response = await fetch(base + path, {
    method, body: input instanceof FormData ? input : input === undefined ? undefined : JSON.stringify(input),
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(key ? { 'X-API-Key': key } : {}),
      ...(input && !(input instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...(idempotency ? { 'Idempotency-Key': idempotency } : {}),
    },
  });
  assert.equal(response.status, status, `${path} returned ${response.status}, expected ${status}`);
  if (status === 429 || status === 503) assert.ok(Number(response.headers.get('Retry-After')) > 0);
  if (status === 429) assert.equal(response.headers.get('X-RateLimit-Remaining'), '0');
  if (status === 200 && path.endsWith('?download=1')) {
    assert.match(response.headers.get('Content-Disposition'), /^attachment; filename=/);
  }
  if (status === 204) return;
  return response.headers.get('Content-Type').startsWith('image/') ? response.arrayBuffer() : response.json();
}
async function waitFor(check, label) {
  for (let i = 0; i < 150; i++) {
    const value = await check();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${label || 'the app'}.`);
}
async function stop(child, signal = 'SIGTERM') {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, 'exit', { signal: AbortSignal.timeout(10000) });
  assert.equal(child.kill(signal), true);
  await exit;
}
const sockets = [];
const inspectors = [];
let database;
try {
  const api = launch('server/api.mjs');
  await waitFor(async () => {
    if (api.exitCode !== null || api.signalCode !== null) throw new Error('The API process exited before it could accept requests.');
    const response = await fetch(base + '/api/health').catch(() => null);
    return response?.ok;
  });
  const spec = await call('/api/openapi.json', 200);
  assert.equal(spec.openapi, '3.1.0');
  assert.deepEqual(spec.paths['/api/transform'].post.security, [{ ApiKey: [] }]);
  assert.equal(spec.components.securitySchemes.ApiKey.name, 'X-API-Key');
  assert.equal(spec.components.securitySchemes.SessionToken.scheme, 'bearer');
  const docsPage = await fetch(base + '/api/docs');
  assert.equal(docsPage.status, 200);
  assert.match(await docsPage.text(), /id="swagger-ui"/);
  for (const asset of ['/api/docs/assets/swagger-ui.css', '/api/docs/assets/swagger-ui-bundle.js', '/api/docs/init.js']) {
    const response = await fetch(base + asset);
    assert.equal(response.status, 200, `Swagger UI asset ${asset} is available`);
    await response.arrayBuffer();
  }
  console.info('PASS OpenAPI specification and self-hosted Swagger UI');
  const register = email => call('/api/auth/register', 201, { method: 'POST', input: { name: 'Evaluator', email, password: 'pixelpipe-test-123' } });
  const { token } = await register('smoke@example.com');
  const outsider = await register('outsider@example.com');
  await call('/api/auth/login', 200, { method: 'POST', input: { email: 'smoke@example.com', password: 'pixelpipe-test-123' } });
  const { token: key, id: keyId } = await call('/api/keys/generate', 201, { token, method: 'POST', input: { label: 'Smoke test' } });
  const { token: outsiderKey } = await call('/api/keys/generate', 201, { token: outsider.token, method: 'POST', input: { label: 'Another workspace' } });
  database = new DatabaseSync(join(temporary, 'pixelpipe.sqlite'));
  assert.equal(database.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  const storageKey = database.prepare('SELECT digest,masked FROM api_keys WHERE id=?').get(keyId);
  assert.equal(storageKey.digest, createHash('sha256').update(key).digest('hex'));
  assert.notEqual(storageKey.masked, key);
  const listed = await call('/api/keys', 200, { token });
  assert.equal(listed.keys[0].id, keyId);
  assert.equal(listed.keys[0].token, undefined);
  const sample = await readFile('public/sample.jpg');
  const upload = async (blob, filename, expected = 201, ownerKey = key) => {
    const input = new FormData();
    input.append('image', blob, filename);
    return call('/api/images/upload', expected, { key: ownerKey, method: 'POST', input });
  };
  await upload(new Blob(['unsupported']), 'test.gif', 415);
  await upload(new Blob([Buffer.from([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }), 'spoof.jpg', 415);
  await upload(new Blob([Buffer.alloc(10 * 1024 * 1024 + 1)]), 'oversized.jpg', 413);
  const image = await upload(new Blob([sample], { type: 'image/jpeg' }), 'test.jpg');
  await call('/api/transform', 404, { key: outsiderKey, method: 'POST', input: { imageId: image.id, operation: 'quality' } });
  const events = [];
  function connect(sessionToken, receive) {
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/live');
    sockets.push(socket);
    socket.onopen = () => socket.send(JSON.stringify({ token: sessionToken }));
    socket.onmessage = event => receive(JSON.parse(event.data));
    return socket;
  }
  const firstSocket = connect(token, event => events.push(event));
  const outsiderEvents = [];
  const outsiderSocket = connect(outsider.token, event => outsiderEvents.push(event));
  const invalidSocket = connect('invalid-session', () => assert.fail('Unauthenticated socket received an event'));
  const [closedInvalid] = await once(invalidSocket, 'close', { signal: AbortSignal.timeout(10000) });
  assert.equal(closedInvalid.code, 4001);
  await waitFor(() => events.some(event => event.type === 'ready') && outsiderEvents.some(event => event.type === 'ready'));
  const transform = (input, status = 202, idempotency) => call('/api/transform', status, {
    key, method: 'POST', input: { imageId: image.id, ...input }, idempotency,
  });
  const jobs = await Promise.all([
    transform({ operation: 'resize', width: 110, height: 80 }, 202, 'resize-test'),
    transform({ operation: 'thumbnail', width: 40, height: 40 }),
    transform({ operation: 'convert', format: 'webp' }),
    transform({ operation: 'convert', format: 'png' }),
    transform({ operation: 'crop', width: 40, height: 40, left: 10, top: 10 }),
    transform({ operation: 'compress', quality: 45 }),
    transform({ operation: 'quality', quality: 65 }),
  ]);
  const { job } = jobs[0];
  assert.equal((await transform({ operation: 'resize', width: 110, height: 80 }, 200, 'resize-test')).job.id, job.id);
  assert.equal((await transform({ operation: 'resize', width: 111, height: 80 }, 409, 'resize-test')).error.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await transform({ operation: 'resize', width: 110, height: 80 }, 402, 'overspend')).error.code, 'INSUFFICIENT_CREDITS');
  await call(`/api/jobs/${job.id}/result`, 404, { token: outsider.token });
  await call(`/api/jobs/${job.id}/result`, 409, { token });
  await call('/api/admin', 403, { token });
  await waitFor(() => events.some(event => event.job?.status === 'QUEUED'));
  const worker = launch('server/worker.mjs');
  await waitFor(() => events.some(event => event.job?.id === job.id && event.job.progress === 50));
  firstSocket.close();
  let reconnected = false;
  connect(token, event => { if (event.type === 'ready') reconnected = true; });
  await waitFor(() => reconnected);
  await waitFor(async () => (await call('/api/jobs', 200, { token })).jobs.every(item => item.status === 'COMPLETED'));
  const expectedResults = [
    ['jpeg', 110, 80], ['jpeg', 40, 40], ['webp', image.width, image.height],
    ['png', image.width, image.height], ['jpeg', 40, 40],
    ['jpeg', image.width, image.height], ['jpeg', image.width, image.height],
  ];
  for (const [{ job }, [format, width, height]] of jobs.map((job, index) => [job, expectedResults[index]])) {
    const output = await call(`/api/jobs/${job.id}/result?download=1`, 200, { key });
    const metadata = await sharp(Buffer.from(output)).metadata();
    assert.deepEqual([metadata.format, metadata.width, metadata.height], [format, width, height]);
  }
  await call(`/api/jobs/${job.id}/result`, 404, { token: outsider.token });
  const usage = await call('/api/usage', 200, { token });
  assert.equal(usage.completed, 7);
  assert.equal(usage.consumed, 11);
  assert.equal(usage.available, 1);
  const missing = await upload(new Blob([sample], { type: 'image/jpeg' }), 'failure.jpg');
  await unlink(join(temporary, 'uploads', missing.id));
  const failure = await transform({ operation: 'quality', imageId: missing.id, quality: 40 });
  await waitFor(async () => (await call(`/api/jobs/${failure.job.id}`, 200, { token })).job.status === 'FAILED');
  assert.equal((await call('/api/usage', 200, { token })).available, 1);
  assert.equal(outsiderEvents.some(event => event.type === 'job:update'), false);
  console.info('PASS registration, file validation, workspace isolation, seven decoded outputs, socket authentication/reconnect, and credit accounting');

  database.exec('BEGIN IMMEDIATE');
  try {
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM jobs').get().count, 8);
    const startedAt = performance.now();
    const busy = await transform({ operation: 'resize', width: 110, height: 80 }, 503, 'resize-test');
    assert.ok(performance.now() - startedAt >= 4500, 'The API waited for the configured SQLite busy timeout.');
    assert.equal(busy.error.code, 'DATABASE_BUSY');
  } finally {
    database.exec('ROLLBACK');
  }
  assert.equal((await transform({ operation: 'resize', width: 110, height: 80 }, 200, 'resize-test')).job.id, job.id);
  console.info('PASS WAL and real write contention with a 503 and a safe retry');

  const { token: limitedKey } = await call('/api/keys/generate', 201, { token, method: 'POST', input: { label: 'Rate test' } });
  const nextMinute = 60000 - Date.now() % 60000;
  if (nextMinute < 4000) await sleep(nextMinute + 50);
  const invalidInput = { key: limitedKey, method: 'POST', input: {} };
  await Promise.all(Array.from({ length: 12 }, () => call('/api/transform', 400, invalidInput)));
  assert.equal((await call('/api/transform', 429, invalidInput)).error.code, 'RATE_LIMIT');
  await call(`/api/keys/${keyId}`, 204, { token, method: 'DELETE' });
  await transform({ operation: 'quality' }, 401);
  await upload(new Blob([sample]), 'revoked.jpg', 401);
  const logoutClose = once(outsiderSocket, 'close', { signal: AbortSignal.timeout(10000) });
  await call('/api/auth/logout', 204, { token: outsider.token, method: 'POST' });
  assert.equal((await logoutClose)[0].code, 4001);
  assert.equal((await once(launch('server/promote.mjs', 'smoke@example.com'), 'exit'))[0], 0);
  assert.equal((await call('/api/admin', 200, { token })).totals.completed, 7);
  console.info('PASS digest-only key storage, rate limits, revocation, socket logout, and admin access');

  await stop(worker);
  // The inspector pauses a real Sharp worker after writing its file and before settling SQLite.
  function launchInspectableWorker() {
    const child = spawn(process.execPath, ['--inspect-brk=127.0.0.1:0', 'server/worker.mjs'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
    children.push(child);
    return child;
  }
  const recovery = await register('recovery@example.com');
  const { token: recoveryKey } = await call('/api/keys/generate', 201, {
    token: recovery.token, method: 'POST', input: { label: 'Recovery' },
  });
  const recoveryImage = await upload(new Blob([sample]), 'recovery.jpg', 201, recoveryKey);
  const rowFor = id => database.prepare('SELECT status,attempts,lease_token,result_file,revision FROM jobs WHERE id=?').get(id);
  const resultPath = (id, lease) => join(temporary, 'results', `${id}-${lease}`);
  for (const shouldKill of [true, false]) {
    const isolated = launchInspectableWorker();
    const inspector = await pauseBeforeSettlement(isolated);
    inspectors.push(inspector);
    const { job } = await call('/api/transform', 202, {
      key: recoveryKey, method: 'POST',
      input: { imageId: recoveryImage.id, operation: 'thumbnail', width: 55, height: shouldKill ? 40 : 41 },
    });
    await waitFor(inspector.reached, 'the worker to finish writing its attempt file');
    const first = rowFor(job.id);
    assert.equal(first.status, 'PROCESSING');
    assert.equal(first.attempts, 1);
    assert.equal(first.result_file, null);
    assert.ok((await readFile(resultPath(job.id, first.lease_token))).length > 0);
    if (shouldKill) {
      await stop(isolated, 'SIGKILL');
      inspector.close();
    }
    const replacement = launch('server/worker.mjs');
    await waitFor(() => rowFor(job.id).status === 'COMPLETED', 'a replacement worker to finish the job');
    const settled = rowFor(job.id);
    assert.equal(settled.attempts, 2);
    assert.notEqual(settled.result_file, `${job.id}-${first.lease_token}`);
    const path = join(temporary, 'results', settled.result_file);
    const winningImage = await readFile(path);
    if (!shouldKill) {
      await inspector.resume();
      await waitFor(async () => !(await readdir(join(temporary, 'results'))).includes(`${job.id}-${first.lease_token}`), 'the stale worker to discard its file');
      await stop(isolated);
    }
    assert.deepEqual(rowFor(job.id), settled);
    assert.deepEqual(await readFile(path), winningImage);
    assert.deepEqual(Buffer.from(await call(`/api/jobs/${job.id}/result?download=1`, 200, { key: recoveryKey })), winningImage);
    const settlements = database.prepare("SELECT kind FROM ledger WHERE job_id=? ORDER BY id").all(job.id).map(row => row.kind);
    assert.deepEqual(settlements, ['HOLD', 'CHARGE']);
    await stop(replacement);
    console.info(shouldKill ? 'PASS forcibly terminated worker recovered and charged once' : 'PASS late worker discarded only its own file and could not overwrite or charge again');
  }
  const recoveryUsage = await call('/api/usage', 200, { token: recovery.token });
  assert.deepEqual([recoveryUsage.balance, recoveryUsage.available, recoveryUsage.reserved, recoveryUsage.consumed], [10, 10, 0, 2]);
  console.info('Smoke test passed');
} finally {
  for (const socket of sockets) socket.close();
  for (const inspector of inspectors) inspector.close();
  await Promise.all(children.map(child => stop(child, 'SIGKILL')));
  database?.close();
  await rm(temporary, { recursive: true, force: true });
}
