// 마이그레이션: 파일마다 트랜잭션 하나, 적용한 파일의 해시를 기록한다. 적용된 파일이 바뀌면 멈춘다.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type pg from "pg";
import { loadConfig } from "./config.ts";
import { createPool, tx } from "./db.ts";
import { seed } from "./seed.ts";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "migrations");

export async function migrate(pool: pg.Pool, log: (m: string) => void = () => {}) {
  await tx(pool, async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('nuni-www-migrate'))`);
    await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Map((await c.query(`SELECT version, checksum FROM schema_migrations`)).rows.map((r) => [r.version, r.checksum]));
    for (const file of fs.readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort()) {
      const sql = fs.readFileSync(path.join(DIR, file), "utf8");
      const sum = crypto.createHash("sha256").update(sql).digest("hex");
      const prev = done.get(file);
      if (prev && prev !== sum) throw new Error(`이미 적용한 마이그레이션이 바뀌었습니다: ${file}. 새 파일을 추가하세요`);
      if (prev) continue;
      await c.query(sql);
      await c.query(`INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)`, [file, sum]);
      log(`적용: ${file}`);
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pool = createPool(loadConfig().databaseUrl);
  try {
    await migrate(pool, console.log);
    await seed(pool, console.log);
    console.log("마이그레이션과 초기 자료 확인 완료");
  } finally {
    await pool.end();
  }
}
