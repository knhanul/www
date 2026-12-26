// 실제 누니 ID 서버 코드와 로그인·권한·로그아웃을 맞춰 본다. 카카오만 누니 ID 저장소의 테스트 대역을 쓴다.
// 필요: NUNI_ID_DIR(누니 ID 저장소, server 에서 npm ci 완료), TEST_OWNER_DATABASE_URL, TEST_APP_DATABASE_URL(누니 ID 테스트 DB)
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { after, it } from "node:test";
import { createApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { migrate } from "../../src/migrate.ts";
import { seed } from "../../src/seed.ts";
import { resetDatabase } from "../support/harness.ts";

const dir = process.env.NUNI_ID_DIR;
const WWW = "https://www.nuni.co.kr"; // 운영과 같은 설정값. 실제 주소로는 접속하지 않고 아래에서 로컬 서버로 바꿔 부른다

it("실제 누니 ID 서버로 로그인하고, 역할에 맞게 열리고, 로그아웃한다", { skip: !dir && "NUNI_ID_DIR 없음" }, async () => {
  const server = path.join(dir!, "server");
  const h = await import(pathToFileURL(path.join(server, "test/helpers.mjs")).href);
  const owner = h.ownerPool();
  await h.resetDb(owner);
  const kakao = await h.startFakeKakao();
  const nuniId = await h.startApp(kakao, { NICKNAME_STEP: "1", ADMIN_API_CLIENTS: "nuni-www-web" });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nuni-www-int-"));
  const secretFile = path.join(tmp, "client.env");
  const cli = (...args: string[]) =>
    execFileSync(process.execPath, ["scripts/admin.mjs", ...args], { cwd: server, env: { ...process.env, DATABASE_URL: h.testEnv().owner, NUNI_ID_PEPPER: "ab".repeat(32) }, encoding: "utf8" });
  // 운영에 등록할 때와 같은 명령
  cli("create-client", "--brand", "nuni", "--platform", "web", "--name", "누니 홈페이지", "--client-id", "nuni-www-web",
    "--redirect-uri", `${WWW}/auth/nuni/callback`, "--post-logout-uri", `${WWW}/`, "--first-party", "--secret-out", secretFile);
  const clientSecret = /NUNI_ID_CLIENT_SECRET=(.+)/.exec(fs.readFileSync(secretFile, "utf8"))![1]!;

  const { app, pool } = await createApp(loadConfig({
    PUBLIC_ORIGIN: WWW, TRUST_PROXY: "1", DATABASE_URL: await resetDatabase(), DATA_DIR: tmp, LOG: "0",
    NUNI_ID_ISSUER: h.ORIGIN, NUNI_ID_INTERNAL_URL: nuniId.base, NUNI_ID_CLIENT_ID: "nuni-www-web", NUNI_ID_CLIENT_SECRET: clientSecret, SESSION_SECRET: "integration-secret-0123456789-abcdef",
  }));
  await migrate(pool);
  await seed(pool);
  const base = await app.listen({ port: 0, host: "127.0.0.1" });
  after(async () => {
    await app.close();
    nuniId.app?.server?.close();
    nuniId.server.close();
    await nuniId.pool?.end?.();
    await kakao.close();
    await owner.end();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function visitor() {
    const id = h.client(nuniId, kakao); // 누니 ID 쪽 쿠키
    const jar = new Map<string, string>();
    const www = async (url: string, form?: Record<string, string>) => {
      const res = await fetch(base + url.replace(WWW, ""), {
        method: form ? "POST" : "GET", redirect: "manual", body: form && new URLSearchParams(form),
        headers: { "x-forwarded-proto": "https", origin: WWW, cookie: [...jar].map((c) => c.join("=")).join("; ") },
      });
      for (const line of res.headers.getSetCookie()) {
        const [, k, v] = /^([^=]+)=([^;]*)/.exec(line)!;
        assert.match(line, /Secure/);
        if (v) jar.set(k!, v);
        else jar.delete(k!);
      }
      return res;
    };
    /** 브라우저처럼 리디렉션을 따라간다. 누니 ID 화면이 나오면 이용자가 누르는 단추를 대신 누른다 */
    async function follow(start: Response): Promise<Response> {
      let res: any = start;
      const trail: string[] = [];
      for (let n = 0; n < 15; n++) {
        const to = res.headers.get("location");
        trail.push(`${res.status} ${to?.split("?")[0] ?? ""}`);
        if (to) {
          const abs = new URL(to, res.fromId ? h.ORIGIN : WWW).href;
          const inWww = abs.startsWith(WWW);
          res = inWww ? await www(abs) : await id.req(abs);
          if (!inWww) res.fromId = true;
          continue;
        }
        if (!res.fromId) return res;
        const html: string = res.text_;
        const kakaoLogin = /href="([^"]*\/auth\/kakao\/login[^"]*)"/.exec(html);
        const formTag = /<form[^>]*action="([^"]*(?:nickname|authorize|end_session)[^"]*)"[\s\S]*?<\/form>/.exec(html);
        const unescape = (s: string) => s.replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"');
        const refresh = /http-equiv="refresh" content="\d+;url=([^"]+)"/.exec(html);
        if (refresh) res = await id.req(new URL(unescape(refresh[1]!), h.ORIGIN).href);
        else if (formTag) {
          const form: Record<string, string> = {};
          for (const [tag] of formTag[0].matchAll(/<input[^>]*>/g)) {
            const name = /name="([^"]+)"/.exec(tag)?.[1];
            if (name) form[name] = unescape(/value="([^"]*)"/.exec(tag)?.[1] ?? "");
          }
          if ("nickname" in form) form.nickname = `연동확인${kakao.nextKakaoId.slice(-4)}`;
          res = await id.req(new URL(unescape(formTag[1]!), h.ORIGIN).href, { method: "POST", form, headers: { origin: h.ORIGIN } });
        } else if (kakaoLogin) res = await id.req(new URL(unescape(kakaoLogin[1]!), h.ORIGIN).href);
        else throw new Error(`알 수 없는 누니 ID 화면\n${trail.join("\n")}\n${html.slice(0, 1500)}`);
        res.fromId = true;
      }
      throw new Error(`리디렉션이 끝나지 않음\n${trail.join("\n")}`);
    }
    return { id, jar, www, follow, login: async (kakaoId: string, next: string) => ((kakao.nextKakaoId = kakaoId), follow(await www(`/auth/nuni/login?next=${encodeURIComponent(next)}`))) };
  }

  // 일반 회원: 로그인은 되고 관리자는 막힌다
  const member = visitor();
  const home = await member.login("2000000001", "/about");
  assert.equal(home.status, 200);
  assert.match(await home.text(), /로그아웃/);
  assert.ok(member.jar.has("__Host-nuni_www"));
  assert.equal((await member.www("/admin")).status, 403);

  // 누니 ID 에서 역할을 주고 다시 로그인하면 적용된다
  cli("membership", "2000000001", "--brand", "nuni", "--role", "staff", "--reason", "연동 확인");
  const html = await (await member.www("/about")).text();
  const out = await member.www("/auth/logout", { _csrf: /name="_csrf" value="([^"]+)"/.exec(html)![1]! });
  assert.ok(out.headers.get("location")!.startsWith(`${h.ORIGIN}/oauth/end_session`));
  const back = await member.follow(out);
  assert.equal(back.status, 200);
  assert.doesNotMatch(await back.text(), /로그아웃/);
  assert.ok(!member.jar.has("__Host-nuni_www"));
  assert.equal((await member.login("2000000001", "/admin/posts")).status, 200);
  assert.equal((await member.www("/admin/downloads")).status, 403);

  // 전체 관리자
  const admin = visitor();
  assert.equal((await admin.login("5107991059", "/admin/users")).status, 200);
  assert.equal((await owner.query(`SELECT count(*)::int n FROM nuni_id.refresh_tokens WHERE revoked_at IS NULL`)).rows[0].n, 0, "쓰지 않는 갱신 토큰은 폐기");

  // 관리 화면에서 회원을 찾아 역할을 바꾸고 정지한다
  const page = async (url: string, form?: Record<string, string>) => {
    const res = await admin.www(url, form);
    return { status: res.status, to: res.headers.get("location"), html: await res.text() };
  };
  const found = await page(`/admin/users?q=${encodeURIComponent("연동확인0001")}`);
  assert.match(found.html, /누니 ID 회원 1명/);
  const at = /href="(\/admin\/users\/[0-9a-f-]{36})"/.exec(found.html)![1]!;
  const detail = await page(at);
  assert.match(detail.html, /카카오/);
  assert.doesNotMatch(detail.html, /2000000001/, "카카오 회원번호는 보이지 않는다");
  assert.match((await page("/admin/users/stats")).html, /누니 홈페이지/);
  const _csrf = /name="_csrf" value="([^"]+)"/.exec(detail.html)![1]!;

  assert.equal((await page(`${at}/role`, { _csrf, brand_id: "nuni", role: "brand_admin", status: "active", reason: "연동 확인" })).status, 303);
  assert.equal((await member.login("2000000001", "/admin/downloads")).status, 200, "바뀐 역할로 다시 로그인");
  assert.equal((await page(`${at}/suspend`, { _csrf, reason: "연동 확인" })).status, 303);
  assert.match((await page(at)).html, /정지 풀기/);
  assert.equal((await member.www("/admin/downloads")).status, 303, "포탈에서 바로 로그아웃");
  assert.equal((await member.login("2000000001", "/about")).status, 403, "정지된 회원은 로그인할 수 없다");
  assert.equal((await page(`${at}/unsuspend`, { _csrf, reason: "연동 확인" })).status, 303);
  assert.equal((await member.login("2000000001", "/admin/downloads")).status, 200);
  assert.equal((await owner.query(`SELECT count(*)::int n FROM nuni_id.audit_logs WHERE action LIKE 'admin.%' AND actor_client_id = 'nuni-www-web'`)).rows[0].n, 3);

  // 누니 ID 에서 관리자가 로그아웃하면 회원 관리도 바로 막힌다
  await admin.id.post("/logout", {});
  assert.equal((await page(at)).status, 409);
});
