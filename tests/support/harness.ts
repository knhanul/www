import { after } from "node:test";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { ensureDatabase } from "../../dev/ensure-db.ts";
import { startFakeNuniId, USERS } from "../../dev/fake-nuni-id.ts";
import { createApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { migrate } from "../../src/migrate.ts";
import { seed } from "../../src/seed.ts";

const freePort = () =>
  new Promise<number>((ok) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => ok(port));
    });
  });

/** 테스트 DB 만 비운다. 이름이 _test 로 끝나지 않으면 멈춘다 */
export async function resetDatabase(): Promise<string> {
  const url = process.env.TEST_DATABASE_URL ?? "postgresql://nuni_www:nuni_www@127.0.0.1:5432/nuni_www_test";
  if (!new URL(url).pathname.endsWith("_test")) throw new Error("TEST_DATABASE_URL 의 DB 이름은 _test 로 끝나야 합니다");
  await ensureDatabase(url);
  const c = new pg.Client(url);
  await c.connect();
  await c.query(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`);
  await c.end();
  return url;
}

export async function startTestApp(o: { login?: boolean; env?: Record<string, string> } = {}) {
  const [port, idPort, DATABASE_URL] = await Promise.all([freePort(), freePort(), resetDatabase()]);
  const origin = `http://127.0.0.1:${port}`;
  const issuer = `http://127.0.0.1:${idPort}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nuni-www-test-"));
  const client = { clientId: "nuni-www-web", clientSecret: "test-secret" };
  const cfg = loadConfig({
    PORT: String(port), PUBLIC_ORIGIN: origin, DATABASE_URL, DATA_DIR: dataDir, LOG: "0", WEATHER_API_URL: "off", MAX_RELEASE_MB: "2", NUNI_ID_ISSUER: issuer,
    ...(o.login === false ? {} : { NUNI_ID_CLIENT_ID: client.clientId, NUNI_ID_CLIENT_SECRET: client.clientSecret, SESSION_SECRET: "test-session-secret-0123456789-abcdef" }),
    ...o.env,
  });
  const id = await startFakeNuniId({ port: idPort, origin: issuer, ...client, redirectUri: `${origin}/auth/nuni/callback`, postLogoutUri: `${origin}/` });
  const { app, pool, ctx } = await createApp(cfg);
  await migrate(pool);
  await seed(pool);
  await app.listen({ port, host: "127.0.0.1" });
  after(async () => {
    await app.close();
    await id.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  function browser() {
    const jar = new Map<string, string>();
    const b = {
      jar,
      async req(target: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
        const url = new URL(target, origin);
        const headers: Record<string, string> = { ...init.headers };
        if (url.origin === origin && jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
        const res = await fetch(url, { ...init, headers, redirect: "manual" });
        if (url.origin === origin) {
          for (const line of res.headers.getSetCookie()) {
            const [pair] = line.split(";");
            const i = pair!.indexOf("=");
            if (/max-age=0|expires=thu, 01 jan 1970/i.test(line)) jar.delete(pair!.slice(0, i));
            else jar.set(pair!.slice(0, i), pair!.slice(i + 1));
          }
        }
        return res;
      },
      async text(target: string, status = 200) {
        const r = await b.req(target);
        const t = await r.text();
        if (r.status !== status) throw new Error(`${target}: ${r.status} (기대 ${status})\n${t.slice(0, 300)}`);
        return t;
      },
      async login(who: keyof typeof USERS, next = "/") {
        id.autoUser = USERS[who]!;
        const r1 = await b.req(`/auth/nuni/login?next=${encodeURIComponent(next)}`);
        const r2 = await b.req(r1.headers.get("location")!);
        const r3 = await b.req(r2.headers.get("location")!);
        return r3;
      },
      async csrf() {
        return /name="_csrf" value="([^"]+)"/.exec(await b.text("/about"))?.[1] ?? "";
      },
      async post(target: string, form: Record<string, string | string[]> = {}, o: { origin?: string | null; csrf?: string } = {}) {
        const body = new URLSearchParams();
        for (const [k, v] of Object.entries({ _csrf: o.csrf ?? (await b.csrf()), ...form })) for (const x of [v].flat()) body.append(k, x);
        return b.req(target, { method: "POST", body, headers: o.origin === null ? {} : { origin: o.origin ?? origin } });
      },
      async upload(target: string, body: Uint8Array, type = "application/octet-stream") {
        return b.req(target, { method: "POST", body: Buffer.from(body), headers: { origin, "content-type": type, "x-csrf-token": await b.csrf(), accept: "application/json" } });
      },
    };
    return b;
  }
  return { app, pool, ctx, id, origin, issuer, dataDir, browser };
}
export type Browser = ReturnType<Awaited<ReturnType<typeof startTestApp>>["browser"]>;
