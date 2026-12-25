// 누니 저장소에서 프로그램 가져오기: 권한, 초안, 검증값, 실패했을 때 남는 것이 없는지
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, afterEach, describe, it } from "node:test";
import { startFakeRepo } from "../dev/fake-repo.ts";
import { loadConfig } from "../src/config.ts";
import { readPrograms } from "../src/content/repo.ts";
import { startTestApp } from "./support/harness.ts";

const PAGE = "/admin/downloads/repo";
const repo = await startFakeRepo();
after(() => repo.close());
const t = await startTestApp({ env: { REPO_URL: repo.url, REPO_API_KEY: repo.key } });
const [ops, guest] = [t.browser(), t.browser()];
await ops.login("brand");
const player = (await t.pool.query(`SELECT id FROM items WHERE slug = 'nunu-player'`)).rows[0].id as string;
const count = async () => (await t.pool.query(`SELECT (SELECT count(*) FROM releases)::int AS releases, (SELECT count(*) FROM items)::int AS items`)).rows[0];
const stored = () => ["releases", "tmp"].flatMap((d) => fs.readdirSync(path.join(t.dataDir, d)));
afterEach(() => (repo.respond = null));

describe("저장소에서 가져오기", () => {
  it("배포 권한이 없으면 저장소에 요청하지 않는다", async () => {
    repo.requests.length = 0;
    assert.equal((await guest.req(PAGE)).status, 303);
    for (const who of ["writer", "member"] as const) {
      const b = t.browser();
      await b.login(who);
      assert.equal((await b.req(PAGE)).status, 403);
      assert.equal((await b.post(PAGE, { release: "11", item: player, file: "1" })).status, 403);
    }
    assert.equal(repo.requests.length, 0);
  });

  it("목록에서 짝이 되는 프로그램과 대표 파일만 골라 둔다", async () => {
    const html = await ops.text(PAGE);
    assert.match(html, /예시 문서 변환기/);
    assert.match(html, new RegExp(`value="${player}" selected`));
    assert.match(html, /value="1" checked/);
    assert.match(html, /value="2">/);
    assert.match(html, /value="3" disabled/);
    assert.doesNotMatch(html, new RegExp(repo.key));
  });

  it("검증값이 다르거나 전송이 끊기면 아무것도 남기지 않는다", async () => {
    const before = await count();
    repo.respond = (req, res) => req.url === "/api/portal/files/1" && Boolean(res.writeHead(200).end("MZ changed"));
    const bad = await ops.post(PAGE, { release: "11", item: "new", file: ["2", "1"] });
    assert.equal(bad.status, 409);
    assert.match(await bad.text(), /검증값이 다릅니다/);
    repo.respond = (req, res) => req.url === "/api/portal/files/1" && (res.writeHead(200, { "content-length": "100" }), res.write("MZ"), setTimeout(() => res.destroy(), 50), true);
    const cut = await ops.post(PAGE, { release: "11", item: player, file: "1" });
    assert.equal(cut.status, 409);
    assert.match(await cut.text(), /연결이 끊겼습니다/);
    assert.deepEqual(await count(), before);
    assert.deepEqual(stored(), []);
  });

  it("고른 파일만 초안으로 받고, 공개한 뒤에 방문자가 받는다", async () => {
    const r = await ops.post(PAGE, { release: "11", item: player, file: ["1", "3"] });
    assert.equal(r.status, 303);
    const at = r.headers.get("location")!;
    const id = at.split("/").pop()!;
    const row = (await t.pool.query(`SELECT version, status, released_on::text AS day, changelog FROM releases WHERE id = $1`, [id])).rows[0];
    assert.deepEqual(row, { version: "1.4.0", status: "draft", day: "2026-12-21", changelog: "- 예시 변경 내용" });
    const { rows } = await t.pool.query(`SELECT id, filename FROM release_files WHERE release_id = $1`, [id]);
    assert.deepEqual(rows.map((x) => x.filename), ["nunu-player-setup-1.4.0.exe"]);
    const link = `/downloads/file/${rows[0].id}`;
    assert.equal((await guest.req(link)).status, 404);
    await ops.post(`${at}/status`, { action: "review" });
    await ops.post(`${at}/status`, { action: "publish" });
    assert.match(await guest.text("/downloads/nunu-player"), /nunu-player-setup-1\.4\.0\.exe 받기/);
    assert.equal(Buffer.from(await (await guest.req(link)).arrayBuffer()).toString(), "MZplayer 1.4.0");
    assert.match(await ops.text(PAGE), new RegExp(`가져옴[\\s\\S]*href="/admin/releases/${id}"`));
  });

  it("같은 버전은 다시 받지 않는다", async () => {
    repo.requests.length = 0;
    const r = await ops.post(PAGE, { release: "11", item: player, file: "1" });
    assert.equal(r.status, 409);
    assert.match(await r.text(), /이미 있습니다/);
    assert.deepEqual(repo.requests, ["/api/portal/programs"]);
    assert.equal(stored().length, 1);
  });

  it("포탈에 없던 프로그램은 비공개로 추가한다", async () => {
    assert.equal((await ops.post(PAGE, { release: "20", item: "new", file: "5" })).status, 303);
    const item = (await t.pool.query(`SELECT slug, status, os FROM items WHERE name = '예시 문서 변환기'`)).rows[0];
    assert.deepEqual(item, { slug: "sample-converter", status: "draft", os: "Windows" });
    await guest.text("/downloads/sample-converter", 404);
  });

  it("잘못 고른 값과 저장소 오류는 이유를 보여 준다", async () => {
    for (const [form, why] of [
      [{ release: "99", item: player, file: "1" }, /찾지 못했습니다/], [{ release: "10", item: player }, /하나 이상/], [{ release: "10", item: "", file: "4" }, /어느 프로그램/],
      // 다른 버전의 파일 번호는 받지 않는다
      [{ release: "10", item: player, file: "5" }, /하나 이상/],
    ] as [Record<string, string>, RegExp][]) {
      const r = await ops.post(PAGE, form);
      assert.equal(r.status, 409);
      assert.match(await r.text(), why);
    }
    for (const [status, why] of [[403, /키가 같은지/], [404, /지원하는 버전/], [500, /HTTP 500/]] as [number, RegExp][]) {
      repo.respond = (_req, res) => Boolean(res.writeHead(status).end("{}"));
      assert.match(await ops.text(PAGE, 502), why);
    }
  });
});

describe("응답과 설정", () => {
  it("모양이 다른 값은 빼고 파일 이름을 정리한다", () => {
    const f = { id: 1, name: '../설치 "본".exe', size: 3, sha256: "a".repeat(64), primary: true };
    const [p, ...rest] = readPrograms({ programs: [{ id: 1, name: "x", releases: [{ id: 1, version: "1", created_at: "2026-01-01T00:00:00Z", files: [f, { ...f, sha256: "" }, null] }, { id: 2, version: "2", created_at: "?" }] }, { name: "no id" }] });
    assert.equal(rest.length, 0);
    assert.deepEqual(p!.releases.map((r) => r.files.map((x) => x.name)), [["설치 _본_.exe"]]);
    assert.throws(() => readPrograms({}), /읽을 수 없습니다/);
  });
  it("키가 짧거나 운영에서 https 가 아니면 시작하지 않는다", () => {
    const env = { DATABASE_URL: "postgresql://x/y" };
    assert.equal(loadConfig(env).repo, null);
    assert.throws(() => loadConfig({ ...env, REPO_API_KEY: "short" }), /REPO_API_KEY/);
    assert.throws(() => loadConfig({ ...env, REPO_API_KEY: "k".repeat(32), REPO_URL: "http://repo.example" }), /REPO_URL/);
  });
});
