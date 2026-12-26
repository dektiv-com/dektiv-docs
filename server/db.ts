import pg from 'pg'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

// bigint counts come back as numbers; nothing here gets near 2^53.
pg.types.setTypeParser(20, (v) => Number(v))

export type Db = pg.Pool
export type Queryable = pg.Pool | pg.PoolClient

export function createPool(databaseUrl: string): Db {
  return new pg.Pool({ connectionString: databaseUrl, max: 10 })
}

export async function tx<T>(db: Db, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await db.connect()
  try {
    await c.query('begin')
    const out = await fn(c)
    await c.query('commit')
    return out
  } catch (e) {
    await c.query('rollback').catch(() => {})
    throw e
  } finally {
    c.release()
  }
}

export async function migrate(db: Db, dir: string): Promise<string[]> {
  const applied: string[] = []
  const c = await db.connect()
  try {
    await c.query('select pg_advisory_lock(823471)')
    await c.query('create table if not exists migrations (name text primary key, applied_at timestamptz not null default now())')
    const done = new Set((await c.query('select name from migrations')).rows.map((r) => r.name as string))
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()
    for (const f of files) {
      if (done.has(f)) continue
      const sql = await readFile(join(dir, f), 'utf8')
      await c.query('begin')
      try {
        await c.query(sql)
        await c.query('insert into migrations (name) values ($1)', [f])
        await c.query('commit')
      } catch (e) {
        await c.query('rollback')
        throw new Error(`migration ${f} failed: ${(e as Error).message}`)
      }
      applied.push(f)
    }
  } finally {
    await c.query('select pg_advisory_unlock(823471)').catch(() => {})
    c.release()
  }
  return applied
}
