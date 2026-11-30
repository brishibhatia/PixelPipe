import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { db, ledger, transaction } from './db.mjs';
import { credits } from './config.mjs';
import { hash } from './jobs.mjs';
import { ApiError } from './options.mjs';

const derive = promisify(scrypt);
const sessionDuration = 7 * 86400000;

export function credentials(body, registration = false) {
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = body?.password;
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 ||
      typeof password !== 'string' || password.length < 8 || password.length > 128 ||
      (registration && (!name || name.length > 80))) {
    throw new ApiError(400, 'INVALID_CREDENTIALS', 'Enter a valid email and a password of 8–128 characters. Registration also requires a name.');
  }
  return { name, email, password };
}

export async function createUser({ name, email, password, demo = false }) {
  const id = randomUUID();
  let stored = null;
  if (password) {
    const salt = randomBytes(16).toString('hex');
    stored = `${salt}:${(await derive(password, salt, 64)).toString('hex')}`;
  }
  return transaction(() => {
    if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) {
      throw new ApiError(409, 'EMAIL_TAKEN', 'This email is already registered.');
    }
    const now = Date.now();
    db.prepare('INSERT INTO users (id,name,email,password,demo,balance,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, name, email, stored, demo ? 1 : 0, credits, now);
    ledger(id, null, 'GRANT', credits, now);
    return db.prepare('SELECT * FROM users WHERE id=?').get(id);
  });
}

export function publicUser(row) {
  return { id: row.id, name: row.name, email: row.email, role: row.role, demo: Boolean(row.demo) };
}

export async function authenticate({ email, password }) {
  const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  const [salt, expected] = (user?.password ?? `${'0'.repeat(32)}:${'0'.repeat(128)}`).split(':');
  const actual = await derive(password, salt, 64);
  if (!timingSafeEqual(actual, Buffer.from(expected, 'hex')) || !user?.password) {
    throw new ApiError(401, 'LOGIN_FAILED', 'The email or password is incorrect.');
  }
  return user;
}

export function session(user) {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(now);
  db.prepare('INSERT INTO sessions (digest,user_id,expires_at) VALUES (?,?,?)').run(hash(token), user.id, now + sessionDuration);
  return { token, user: publicUser(user) };
}

export function readSession(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return db.prepare(`SELECT u.*, s.digest AS session_digest,s.expires_at FROM sessions s
    JOIN users u ON u.id=s.user_id WHERE s.digest=? AND s.expires_at>?`).get(hash(token), Date.now());
}

export function readKey(token) {
  if (typeof token !== 'string' || !/^sk_live_[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return db.prepare('SELECT * FROM api_keys WHERE digest=? AND revoked_at IS NULL').get(hash(token));
}

export function newKey(userId, label) {
  const token = `sk_live_${randomBytes(32).toString('base64url')}`;
  const id = randomUUID();
  const masked = `${token.slice(0, 12)}••••••••${token.slice(-4)}`;
  const createdAt = Date.now();
  db.prepare('INSERT INTO api_keys (id,user_id,label,digest,masked,created_at) VALUES (?,?,?,?,?,?)')
    .run(id, userId, label, hash(token), masked, createdAt);
  return { id, label, masked, createdAt, token };
}
