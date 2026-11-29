import { readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export interface Queryable {
  query<T = any>(sql: string, params?: any[]): Promise<{rows: T[], rowCount: number}>;
}
export interface Db extends Queryable {
  tx<T>(run: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
function scope(q: Queryable['query']): Db {
  const db: Db = {query:q, tx: async fn => fn(db), close:async () => {}};
  return db;
}

export async function openDb(url = process.env.DATABASE_URL, localPath?: string): Promise<Db> {
  if (url) {
    const { Pool } = await import('pg');
    const pool = new Pool({connectionString:url});
    return {
      query: async (sql, params) => {
        const r = await pool.query(sql, params);
        return {rows:r.rows, rowCount:r.rowCount ?? 0};
      },
      tx: async fn => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await fn(scope(async (s,p) => {
            const r = await client.query(s,p);
            return {rows:r.rows, rowCount:r.rowCount ?? 0};
          }));
          await client.query('COMMIT');
          return result;
        } catch (e) { await client.query('ROLLBACK'); throw e; }
        finally { client.release(); }
      },
      close: () => pool.end(),
    };
  }
  if (process.env.NODE_ENV === 'production') throw new Error('Production requires DATABASE_URL');
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite(localPath);
  const bind = (connection: Pick<typeof pg,'query'|'exec'>): Queryable['query'] => async (s,p) => {
    // Only the migration runner passes multiple statements (without parameters).
    const r = !p && s.trim().replace(/;$/, '').includes(';')
      ? (await connection.exec(s)).at(-1) : await connection.query(s,p);
    return {rows:r?.rows as any[] ?? [],rowCount:r?.affectedRows ?? 0};
  };
  return {query: bind(pg), tx: fn => pg.transaction(tx => fn(scope(bind(tx)))), close:() => pg.close()};
}
export async function migrate(db: Db) {
  const dir = fileURLToPath(new URL('../sql/', import.meta.url));
  await db.tx(async tx => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('troubleshooting-flow/migrate'))");
    await tx.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, digest text NOT NULL)');
    for (const name of (await readdir(dir)).filter(x => x.endsWith('.sql')).sort()) {
      const sql = (await readFile(dir + '/' + name, 'utf8')).replace(/\r\n/g,'\n');
      const hash = createHash('sha256').update(sql).digest('hex');
      const {rows} = await tx.query('SELECT digest FROM schema_migrations WHERE name=$1',[name]);
      if (rows.length) {
        if (rows[0].digest !== hash) throw new Error('Applied migration changed: ' + name);
        continue;
      }
      await tx.query(sql);
      await tx.query('INSERT INTO schema_migrations VALUES ($1,$2)',[name,hash]);
    }
  });
}
