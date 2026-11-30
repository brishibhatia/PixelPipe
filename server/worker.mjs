import { open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import sharp from 'sharp';
import { concurrency, leaseMs, maxPixels, resultsDir, uploadsDir } from './config.mjs';
import { claim, finish, heartbeat, updateProgress } from './jobs.mjs';

let stopping = false;
process.on('SIGINT', () => { stopping = true; });
process.on('SIGTERM', () => { stopping = true; });

async function processJob(job) {
  const { id, lease_token: token } = job;
  const file = `${id}-${token}`;
  const path = join(resultsDir, file);
  let committed = false;
  const renew = setInterval(() => {
    try { heartbeat(id, token); } catch (error) { console.error('Lease renewal failed', error.message); }
  }, Math.floor(leaseMs / 3));
  try {
    if (!updateProgress(id, token, 50)) return;
    let output;
    try {
      output = await writeOutput(job, path);
    } catch (error) {
      console.error(`Job ${id} failed`, error.message);
      finish(id, token, null, 'The image could not be processed. Reserved credits were released.');
      return;
    }
    committed = finish(id, token, { ...output, file });
  } finally {
    clearInterval(renew);
    if (!committed) await rm(path, { force: true });
  }
}

async function writeOutput(job, path) {
  const options = JSON.parse(job.options);
  const { operation, width, height, left, top, format, quality } = options;
  let image = sharp(join(uploadsDir, job.image_id), { limitInputPixels: maxPixels }).autoOrient();
  if (operation === 'resize') image = image.resize(width, height, { fit: 'fill' });
  if (operation === 'thumbnail') image = image.resize(width, height, { fit: 'cover' });
  if (operation === 'crop') image = image.extract({ left, top, width, height });
  if (format === 'png') image = image.png({
    compressionLevel: 9, palette: quality !== undefined && quality < 100, quality: quality ?? 100,
  });
  if (format === 'jpeg') image = image.flatten({ background: '#ffffff' }).jpeg({ quality: quality ?? 88, mozjpeg: true });
  if (format === 'webp') image = image.webp({ quality: quality ?? 88 });
  const output = await image.toFile(path);
  const handle = await open(path, 'r+');
  try { await handle.sync(); } finally { await handle.close(); }
  return output;
}

async function work() {
  while (!stopping) {
    try {
      const job = claim();
      if (job) await processJob(job);
      else await sleep(250);
    } catch (error) {
      console.error('Worker loop error', error.message);
      await sleep(1000);
    }
  }
}

console.info(`Pixelpipe worker ready (concurrency ${concurrency})`);
await Promise.all(Array.from({ length: concurrency }, work));
