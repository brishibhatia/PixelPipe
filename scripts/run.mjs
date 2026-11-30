import { spawn } from 'node:child_process';
import { db } from '../server/db.mjs';

db.close();

const children = new Set();
let stopping = false;

function start(label, args, restart = false) {
  const child = spawn(process.execPath, args, { stdio: 'inherit' });
  children.add(child);
  child.once('error', error => {
    console.error(`${label} could not start:`, error.message);
    stop(1);
  });
  child.once('exit', (code, signal) => {
    children.delete(child);
    if (stopping) return;
    console.error(`${label} exited (${signal || code}).`);
    if (restart) setTimeout(() => { if (!stopping) start(label, args, true); }, 1000);
    else stop(code || 1);
  });
}

function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill();
  const deadline = setTimeout(() => {
    for (const child of children) child.kill('SIGKILL');
  }, 8000);
  deadline.unref();
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
start('API', ['server/api.mjs']);
start('Worker', ['server/worker.mjs'], true);
if (process.argv.includes('--dev')) {
  start('Dashboard', ['node_modules/vite/bin/vite.js', '--configLoader', 'native', '--host', '127.0.0.1']);
}
