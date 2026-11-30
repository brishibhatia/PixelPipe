import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from './config.mjs';

export const db = new DatabaseSync(join(dataDir, 'pixelpipe.sqlite'));
db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
const { journal_mode: journalMode } = db.prepare('PRAGMA journal_mode=WAL').get();
if (journalMode !== 'wal') throw new Error('The database must support WAL mode.');
transaction(() => db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8')));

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

export function isDatabaseLocked(error) {
  return error?.code === 'ERR_SQLITE_ERROR' && [5, 6].includes(error.errcode & 0xff);
}

export function ledger(userId, jobId, kind, amount, now) {
  db.prepare(`INSERT INTO ledger (user_id, job_id, kind, amount, balance_after, created_at)
    SELECT id, ?, ?, ?, balance-reserved, ? FROM users WHERE id=?`).run(jobId, kind, amount, now, userId);
}
