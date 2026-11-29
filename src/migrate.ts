import { openDb, migrate } from './db.ts';
if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to migrate PostgreSQL; local mode migrates on startup.');
const db = await openDb();
try { await migrate(db); } finally { await db.close(); }
