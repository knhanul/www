// 개발·테스트용 DB 가 없으면 만든다 (docker-compose.dev.yml 의 계정은 만들 권한이 있다)
import pg from "pg";

export async function ensureDatabase(url: string) {
  const c = new pg.Client(url);
  try {
    await c.connect();
  } catch (e) {
    if ((e as { code?: string }).code !== "3D000") throw e; // 3D000: 그 이름의 DB 가 없음
    const admin = new URL(url);
    const name = admin.pathname.slice(1);
    admin.pathname = "/postgres";
    const a = new pg.Client(admin.href);
    await a.connect();
    try {
      await a.query(`CREATE DATABASE ${pg.escapeIdentifier(name)}`);
    } finally {
      await a.end();
    }
    return;
  }
  await c.end();
}
