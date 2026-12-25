// 01단계: 기반 화면, 누니 ID 연결, 관리자 접근 제어
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { safeNext } from "../src/auth/oidc.ts";
import { loadConfig } from "../src/config.ts";
import { migrate } from "../src/migrate.ts";
import { startTestApp } from "./support/harness.ts";

const t = await startTestApp();

describe("공개 화면", () => {
  it("비회원이 모든 공개 화면을 연다", async () => {
    const b = t.browser();
    for (const p of ["/", "/stories", "/series", "/services", "/downloads", "/together", "/search", "/about", "/services/weather", "/downloads/nunu-player"]) await b.text(p);
    const home = await b.text("/");
    assert.match(home, /brand\/nuni_logo\.svg/);
    assert.match(home, /로그인/);
    assert.doesNotMatch(home, /href="\/admin/);
  });
  it("없는 주소는 404, 상태 확인은 로그인 없이 열린다", async () => {
    const b = t.browser();
    await b.text("/none", 404);
    await b.text("/services/none", 404);
    await b.text("/stories/%00", 404);
    assert.equal(await b.text("/healthz"), `{"ok":true}`);
  });
  it("예전 홈페이지 주소가 이어진다", async () => {
    const b = t.browser();
    const to = async (p: string) => (await b.req(p)).headers.get("location");
    assert.equal(await to("/products/"), "/downloads");
    assert.equal(await to("/products/nuniplayer/"), "/downloads/nunu-player");
    assert.equal(await to("/products/weather/"), "/services/weather");
    assert.equal(await to("/products/note/"), "/downloads");
    assert.equal(await to("/products/constructor/"), "/downloads");
    assert.equal(await to("/news/"), "/stories?category=news");
    await b.text("/services/");
    await b.text("/about/");
  });
  it("보안 헤더가 붙는다", async () => {
    const r = await t.browser().req("/");
    assert.match(r.headers.get("content-security-policy")!, /script-src 'self'/);
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  });
});

describe("누니 ID 로그인", () => {
  it("로그인하고 원래 화면으로 돌아온 뒤 로그아웃한다", async () => {
    const b = t.browser();
    const start = await b.req("/auth/nuni/login");
    const u = new URL(start.headers.get("location")!);
    assert.equal(u.searchParams.get("code_challenge_method"), "S256");
    assert.equal(u.searchParams.has("idp_hint"), false);
    const done = await b.login("member", "/services");
    assert.equal(done.status, 303);
    assert.equal(done.headers.get("location"), "/services");
    const cookie = done.headers.getSetCookie().find((c) => c.startsWith("nuni_www_dev="))!;
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    assert.match(await b.text("/me"), /회원/);
    assert.ok(t.id.revoked > 0);
    const out = await b.post("/auth/logout");
    assert.ok(out.headers.get("location")!.startsWith(`${t.issuer}/oauth/end_session?`));
    assert.equal((await b.req("/me")).status, 303);
  });
  it("다른 기기에서 로그인해도 같은 사용자로 이어지고 세션은 따로다", async () => {
    const [b, c] = [t.browser(), t.browser()];
    await b.login("member");
    await c.login("member");
    assert.notEqual(c.jar.get("nuni_www_dev"), b.jar.get("nuni_www_dev"));
    const r = await t.pool.query(`SELECT count(*) AS n FROM users WHERE nickname = '회원'`);
    assert.equal(r.rows[0].n, 1);
  });
  for (const [name, tamper] of Object.entries({
    "다른 발급자": { iss: "https://evil.example" },
    "다른 클라이언트": { aud: "other" },
    만료: { exp: Math.floor(Date.now() / 1000) - 3600 },
    "nonce 불일치": { nonce: "x" },
    "다른 브랜드": { brand_id: "gildam" },
    "sub 형식 오류": { sub: "1" },
    "at_hash 불일치": { at_hash: "x" },
  })) {
    it(`잘못된 토큰을 거부한다: ${name}`, async () => {
      t.id.tamper = tamper;
      const b = t.browser();
      const r = await b.login("admin");
      t.id.tamper = {};
      assert.equal(r.status, 502);
      assert.equal(b.jar.has("nuni_www_dev"), false);
    });
  }
  it("서명이 다른 토큰을 거부한다", async () => {
    t.id.badSignature = true;
    const r = await t.browser().login("admin");
    t.id.badSignature = false;
    assert.equal(r.status, 502);
  });
  it("state 가 다르거나 흐름 쿠키가 없으면 거부한다", async () => {
    const b = t.browser();
    await b.req("/auth/nuni/login");
    assert.equal((await b.req("/auth/nuni/callback?code=x&state=wrong")).status, 400);
    assert.equal((await t.browser().req("/auth/nuni/callback?code=x&state=y")).status, 400);
  });
  it("돌아갈 주소는 같은 사이트만 허용한다", () => {
    for (const bad of ["//evil.example", "https://evil.example", "/\\evil.example", "javascript:alert(1)", "/a\nb", undefined]) assert.equal(safeNext(bad), "/");
    assert.equal(safeNext("/stories?tag=a"), "/stories?tag=a");
  });
});

describe("관리자 접근 제어", () => {
  const pages: Record<string, string[]> = {
    write: ["/admin", "/admin/posts", "/admin/posts/new"],
    review: ["/admin/series", "/admin/home", "/admin/community"],
    release: ["/admin/services", "/admin/downloads", "/admin/services/new"],
    system: ["/admin/users"],
  };
  const allowed: Record<string, string[]> = { member: [], writer: ["write"], brand: ["write", "review", "release"], admin: ["write", "review", "release", "system"] };
  for (const [who, perms] of Object.entries(allowed)) {
    it(`${who}: 허용된 화면만 열린다`, async () => {
      const b = t.browser();
      await b.login(who);
      for (const [perm, list] of Object.entries(pages)) for (const p of list) assert.equal((await b.req(p)).status, perms.includes(perm) ? 200 : 403, `${who} ${p}`);
    });
  }
  it("비회원은 화면에서 로그인으로, API 에서 401 로 막힌다", async () => {
    const b = t.browser();
    for (const p of ["/admin", "/admin/posts", "/Admin/users", "/admin/items/x"]) assert.notEqual((await b.req(p)).status, 200, p);
    assert.equal((await b.req("/admin")).headers.get("location"), "/auth/nuni/login?next=%2Fadmin");
    assert.equal((await b.req("/admin/posts/new", { method: "POST", body: new URLSearchParams({ title: "x" }) })).status, 401);
    assert.equal((await b.req("/admin/images", { method: "POST", body: "x", headers: { "content-type": "image/png" } })).status, 401);
  });
  it("다른 출처의 요청과 잘못된 CSRF 토큰을 거부한다", async () => {
    const b = t.browser();
    await b.login("admin");
    assert.equal((await b.post("/admin/home", {}, { origin: "https://evil.example" })).status, 403);
    assert.equal((await b.post("/admin/home", {}, { origin: null })).status, 403);
    assert.equal((await b.post("/admin/home", {}, { csrf: "wrong" })).status, 403);
    assert.equal((await b.req("/admin/home", { method: "DELETE", headers: { origin: t.origin } })).status, 404);
  });
  it("만료된 세션은 쓸 수 없다", async () => {
    const b = t.browser();
    await b.login("admin");
    await t.pool.query(`UPDATE sessions SET expires_at = now() - interval '1 second'`);
    assert.equal((await b.req("/admin")).status, 303);
  });
  it("공개 화면에 관리 정보가 실리지 않는다", async () => {
    const b = t.browser();
    for (const p of ["/", "/services", "/downloads/nuni-studio", "/sitemap.xml", "/rss.xml"]) {
      const text = await b.text(p);
      assert.doesNotMatch(text, /길담 스튜디오|gildam-studio|studio-v2|admin_note|name="csrf"/, p);
    }
  });
});

describe("설정과 마이그레이션", () => {
  it("운영 주소에서는 http 누니 ID 를 쓸 수 없다", () => {
    const env = { PUBLIC_ORIGIN: "https://www.nuni.co.kr", DATABASE_URL: "x", NUNI_ID_CLIENT_ID: "a", NUNI_ID_CLIENT_SECRET: "b", SESSION_SECRET: "c".repeat(32) };
    assert.throws(() => loadConfig({ ...env, NUNI_ID_ISSUER: "http://127.0.0.1:1" }), /https/);
    assert.equal(loadConfig(env).secure, true);
    assert.throws(() => loadConfig({ ...env, SESSION_SECRET: "short" }), /SESSION_SECRET/);
  });
  it("다시 실행해도 안전하고, 적용한 파일이 바뀌면 멈춘다", async () => {
    await migrate(t.pool);
    await t.pool.query(`UPDATE schema_migrations SET checksum = 'x'`);
    await assert.rejects(migrate(t.pool), /바뀌었습니다/);
  });
});
