import pg from "pg";

pg.types.setTypeParser(20, (v) => Number(v)); // bigint(count, size)
pg.types.setTypeParser(1082, (v) => v); // date 는 'YYYY-MM-DD' 그대로

export type Row = Record<string, any>;

export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: Row[]; rowCount: number | null }>;
}

export function createPool(databaseUrl: string): pg.Pool {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 6,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
    application_name: "nuni-www",
    options: "-c timezone=Asia/Seoul",
  });
  pool.on("error", (e) => console.error(`db pool error: ${e.message}`));
  return pool;
}

export async function rows(db: Queryable, sql: string, params: unknown[] = []): Promise<Row[]> {
  return (await db.query(sql, params)).rows;
}

export async function one(db: Queryable, sql: string, params: unknown[] = []): Promise<Row | null> {
  return (await db.query(sql, params)).rows[0] ?? null;
}

export async function tx<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export async function audit(db: Queryable, userId: string | null, action: string, target = "", detail: object = {}) {
  await db.query(`INSERT INTO audit_logs (user_id, action, target, detail) VALUES ($1, $2, $3, $4)`, [userId, action, target, JSON.stringify(detail)]);
}

export const isUniqueViolation = (e: unknown): boolean => (e as { code?: string })?.code === "23505";
