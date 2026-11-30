import { mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';

function integer(name, fallback, min, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export const dataDir = resolve(process.env.DATA_DIR || 'data');
export const uploadsDir = join(dataDir, 'uploads');
export const resultsDir = join(dataDir, 'results');
for (const directory of [uploadsDir, resultsDir]) mkdirSync(directory, { recursive: true });

export const port = integer('PORT', 3001, 1, 65535);
export const host = process.env.HOST || '127.0.0.1';
export const credits = integer('STARTING_CREDITS', 100, 0, 1000000);
export const rateLimit = integer('RATE_LIMIT', 100, 1, 10000);
export const concurrency = integer('WORKER_CONCURRENCY', 2, 1, 8);
export const leaseMs = integer('LEASE_MS', 30000, 1000, 300000);
export const maxAttempts = integer('MAX_ATTEMPTS', 3, 1, 10);
export const demoEnabled = process.env.ALLOW_DEMO !== 'false';
export const maxBytes = 10 * 1024 * 1024;
export const maxPixels = 25_000_000;
