// 화면을 바로 확인하는 개발용 실행: 가짜 누니 ID + 예시 글. 운영 자료와 섞이지 않게 별도 DB 와 폴더를 쓴다.
//   npm run demo                       이 컴퓨터에서 http://127.0.0.1:8090
//   npm run demo -- --host 192.168.0.10   같은 와이파이의 휴대폰에서도 열기
import path from "node:path";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { migrate } from "../src/migrate.ts";
import { seed } from "../src/seed.ts";
import { demoSeed } from "./demo-seed.ts";
import { sampleDisk, startFakeDiskAgent } from "./fake-disk-agent.ts";
import { ensureDatabase } from "./ensure-db.ts";
import { startFakeMetube } from "./fake-metube.ts";
import { startFakeNuniId } from "./fake-nuni-id.ts";

if (process.env.NODE_ENV === "production") throw new Error("운영 환경에서는 실행하지 않습니다");
const at = process.argv.indexOf("--host");
const host = at > 0 ? process.argv[at + 1]! : "127.0.0.1";
const port = Number(process.env.PORT ?? 8090);
const origin = `http://${host}:${port}`;
const issuer = `http://${host}:${port + 1}`;
const client = { clientId: "nuni-www-web", clientSecret: "demo" };

const disk = await startFakeDiskAgent(sampleDisk());
const metube = await startFakeMetube({ stepMs: 1500 });
const cfg = loadConfig({
  HOST: host, PORT: String(port), PUBLIC_ORIGIN: origin, LOG: "0",
  DATABASE_URL: process.env.DEMO_DATABASE_URL ?? "postgresql://nuni_www:nuni_www@127.0.0.1:5432/nuni_www_demo",
  DATA_DIR: path.join(import.meta.dirname, "../var/demo"),
  NUNI_ID_ISSUER: issuer, NUNI_ID_CLIENT_ID: client.clientId, NUNI_ID_CLIENT_SECRET: client.clientSecret, SESSION_SECRET: "demo-session-secret-0123456789-abcdef", DISK_AGENT_SOCKET: disk.socket, METUBE_URL: metube.origin,
});
await ensureDatabase(cfg.databaseUrl);
await startFakeNuniId({ host, port: port + 1, origin: issuer, ...client, redirectUri: `${origin}/auth/nuni/callback`, postLogoutUri: `${origin}/` });
const { app, pool, ctx } = await createApp(cfg);
await migrate(pool, console.log);
await seed(pool, console.log);
await demoSeed(pool, ctx.storage);
await app.listen({ host, port });
console.log(`\n누니 포탈 개발 화면: ${origin}\n로그인은 개발용입니다. 전체 관리자·작성자·회원 중에서 고르면 됩니다.`);
