import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { promisify } from 'node:util';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'pixelpipe-queue-'));
process.env.STARTING_CREDITS = '3';
process.env.RATE_LIMIT = '5';
process.env.MAX_ATTEMPTS = '2';
const { db, transaction } = await import('../server/db.mjs');
const { createUser, newKey, authenticate, readSession, session } = await import('../server/auth.mjs');
const { claim, enqueue, finish, heartbeat, ownedJob, updateProgress } = await import('../server/jobs.mjs');
after(() => {
  db.close();
  rmSync(process.env.DATA_DIR, { recursive: true, force: true });
});

let user, key, imageId;
beforeEach(async () => {
  db.exec('DELETE FROM job_events; DELETE FROM requests; DELETE FROM ledger; DELETE FROM jobs; DELETE FROM images; DELETE FROM api_keys; DELETE FROM sessions; DELETE FROM users;');
  user = await createUser({ name: 'Tester', email: 'test@example.com', password: 'testing-one' });
  key = newKey(user.id, 'Test');
  imageId = randomUUID();
  db.prepare("INSERT INTO images VALUES (?,?,'image.png','png',40,40,500,?)").run(imageId, user.id, Date.now());
});

const options = operation => ({ imageId, operation, width: 10, height: 10, quality: 55 });
const funds = () => ({ ...db.prepare('SELECT balance,reserved FROM users WHERE id=?').get(user.id) });
const output = { file: 'owned-result', width: 10, height: 10, size: 50 };

test('opaque sessions authenticate an account and passwords are hashed', async () => {
  const authenticated = await authenticate({ email: user.email, password: 'testing-one' });
  assert.notEqual(user.password, 'testing-one');
  const login = session(authenticated);
  assert.equal(readSession(login.token).id, user.id);
  assert.equal(readSession('wrong'), null);
  await assert.rejects(() => authenticate({ email: user.email, password: 'wrong-password' }), { code: 'LOGIN_FAILED' });
});

test('database enables WAL, foreign keys and full sync, and rolls back an interrupted write', () => {
  assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  assert.equal(db.prepare('PRAGMA synchronous').get().synchronous, 2);
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout, 5000);
  const expected = new Error('Interrupt the transaction');
  assert.throws(() => transaction(() => {
    db.prepare('UPDATE users SET reserved=1 WHERE id=?').run(user.id);
    throw expected;
  }), error => error === expected);
  assert.equal(db.isTransaction, false);
  assert.deepEqual(funds(), { balance: 3, reserved: 0 });
});

test('queue reservations prevent overspending and idempotency prevents duplicate charges', () => {
  const first = enqueue(key.id, { ...options('resize'), cost: 0, balance: 9999 }, 'first');
  assert.equal(first.job.cost, 2);
  assert.equal(first.job.status, 'QUEUED');
  assert.equal(enqueue(key.id, options('resize'), 'first').job.id, first.job.id);
  assert.equal(enqueue(key.id, options('thumbnail'), 'first').error.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(enqueue(key.id, options('resize'), 'second').error.code, 'INSUFFICIENT_CREDITS');
  assert.deepEqual(funds(), { balance: 3, reserved: 2 });
  const attempt = claim();
  assert.equal(updateProgress(attempt.id, attempt.lease_token, 50), true);
  assert.equal(finish(attempt.id, attempt.lease_token, output), true);
  assert.equal(finish(attempt.id, attempt.lease_token, output), false);
  assert.deepEqual(funds(), { balance: 1, reserved: 0 });
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM ledger WHERE kind='CHARGE'").get().count, 1);
  assert.equal(ownedJob(first.job.id, 'another-user'), undefined);
});

test('an expired worker is fenced out and a recovering worker can settle once', () => {
  const job = enqueue(key.id, options('thumbnail')).job;
  const stale = claim();
  db.prepare('UPDATE jobs SET lease_until=0 WHERE id=?').run(job.id);
  assert.equal(heartbeat(job.id, stale.lease_token), false);
  const fresh = claim();
  assert.notEqual(fresh.lease_token, stale.lease_token);
  assert.equal(heartbeat(job.id, fresh.lease_token), true);
  assert.equal(updateProgress(job.id, stale.lease_token, 99), false);
  assert.equal(finish(job.id, stale.lease_token, output), false);
  assert.equal(finish(job.id, fresh.lease_token, output), true);
  assert.deepEqual(funds(), { balance: 2, reserved: 0 });
});

test('job failures and exhausted retries only release reservations', () => {
  const failing = enqueue(key.id, options('resize'), 'failure').job;
  const first = claim();
  assert.equal(finish(failing.id, first.lease_token, null, 'Transform failed'), true);
  assert.deepEqual(funds(), { balance: 3, reserved: 0 });
  const timedOut = enqueue(key.id, options('resize'), 'timeout').job;
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal(claim().id, timedOut.id);
    db.prepare('UPDATE jobs SET lease_until=0 WHERE id=?').run(timedOut.id);
  }
  assert.equal(claim(), null);
  assert.equal(ownedJob(timedOut.id, user.id).status, 'FAILED');
  assert.deepEqual(funds(), { balance: 3, reserved: 0 });
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM ledger WHERE kind='RELEASE'").get().count, 2);
});

test('the default idempotency key deduplicates and rate limit and revocation are enforced', () => {
  const body = options('compress');
  const first = enqueue(key.id, body);
  for (let i = 0; i < 4; i++) {
    const replay = enqueue(key.id, body);
    assert.equal(replay.replayed, true);
    assert.equal(replay.job.id, first.job.id);
  }
  assert.equal(enqueue(key.id, body).error.status, 429);
  db.prepare('UPDATE api_keys SET revoked_at=? WHERE id=?').run(Date.now(), key.id);
  assert.throws(() => enqueue(key.id, body), { code: 'INVALID_KEY' });
});

test('submissions from separate processes cannot overcommit credits', async () => {
  const execute = promisify(execFile);
  const script = `import { enqueue } from './server/jobs.mjs';
    const [key, body, idempotency] = process.argv.slice(1);
    const { job, error } = enqueue(key, JSON.parse(body), idempotency);
    console.log(JSON.stringify(job?.id ?? error.code));`;
  const submissions = await Promise.all(['same', 'same', 'other'].map(async idempotency => {
    const { stdout } = await execute(process.execPath, ['--input-type=module', '-e', script, key.id,
      JSON.stringify(options('resize')), idempotency]);
    return JSON.parse(stdout);
  }));
  const accepted = submissions.filter(value => value !== 'INSUFFICIENT_CREDITS');
  assert.ok(accepted.length >= 1);
  assert.equal(new Set(accepted).size, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM jobs').get().count, 1);
  assert.deepEqual(funds(), { balance: 3, reserved: 2 });
});
