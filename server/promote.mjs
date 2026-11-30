import { db } from './db.mjs';

const email = process.argv[2]?.trim();
if (!email) throw new Error('Usage: npm run admin:promote -- email@example.com');
const result = db.prepare("UPDATE users SET role='admin' WHERE email=? AND demo=0").run(email);
if (!result.changes) throw new Error('Register a regular account with this email before promoting it.');
console.info('Administrator access granted.');
