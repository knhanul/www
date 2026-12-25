// 06단계: 관리 링크, 프로젝트와 배포 이력, 서버 상태와 알림
import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import { startFakeDiskAgent, sampleDisk } from "../dev/fake-disk-agent.ts";
import { adminUrl, githubRepo, parseLinks } from "../src/content/ops.ts";
import { problemsOf } from "../src/ops/monitor.ts";
import type { ServerStatus } from "../src/ops/disk.ts";
import { startTestApp } from "./support/harness.ts";

const agent = await startFakeDiskAgent();
after(() => agent.close());
const t = await startTestApp({ env: { DISK_AGENT_SOCKET: agent.socket } });
const admin = t.browser();
await admin.login("admin");
const q = async (sql: string, params: unknown[] = []) => (await t.pool.query(sql, params)).rows;
const idFrom = (res: Response) => /(\d+)$/.exec(res.headers.get("location")!)![1]!;

describe("권한", () => {
  it("전체 관리자만 보고 바꿀 수 있고, 서버에는 묻지도 않는다", async () => {
    agent.requests.length = 0;
    await q(`INSERT INTO admin_links (title, url) VALUES ('비밀 관리 화면', 'https://hidden.example.com/')`);
    const pages = ["/admin/links", "/admin/links/new", "/admin/links/1", "/admin/projects", "/admin/projects/new", "/admin/projects/1", "/admin/server"];
    const posts = ["/admin/links/new", "/admin/links/import", "/admin/links/order", "/admin/links/1", "/admin/links/1/favorite", "/admin/links/1/delete", "/admin/projects/new", "/admin/projects/1/edit", "/admin/projects/1/delete", "/admin/projects/1/tasks", "/admin/projects/1/deploys", "/admin/server/alerts/1/ack"];
    const guest = t.browser();
    for (const p of pages) assert.equal((await guest.req(p)).status, 303, p);
    for (const p of posts) assert.equal((await guest.req(p, { method: "POST" })).status, 401, p);
    for (const who of ["brand", "writer", "member"] as const) {
      const b = t.browser();
      await b.login(who);
      for (const p of pages) assert.equal((await b.req(p)).status, 403, `${who} ${p}`);
      for (const p of posts) assert.equal((await b.post(p, { title: "x" })).status, 403, `${who} ${p}`);
      if (who !== "member") assert.doesNotMatch(await b.text("/admin"), /서버 상태|관리 링크|운영 알림/);
    }
    for (const p of ["/", "/search?q=비밀", "/sitemap.xml", "/rss.xml", "/services"]) assert.doesNotMatch(await guest.text(p), /hidden\.example/, p);
    assert.equal(agent.requests.length, 0);
    assert.equal((await q(`SELECT count(*) AS n FROM admin_links`))[0].n, 1);
    await q(`DELETE FROM admin_links`);
  });
  it("다른 출처의 요청은 막는다", async () => {
    assert.equal((await admin.post("/admin/links/new", { title: "x", url: "https://a.example.com" }, { origin: "https://evil.example" })).status, 403);
    assert.equal((await admin.post("/admin/projects/new", { name: "x" }, { csrf: "bad" })).status, 403);
  });
});

describe("관리 링크", () => {
  it("비밀값이 든 주소와 열 수 없는 주소를 받지 않는다", () => {
    const bad = [
      "https://a.example.com/?token=abc", "https://a.example.com/?access_token=abc", "https://a.example.com/x?a=1&api_key=2", "https://a.example.com/#access_token=abc", "https://a.example.com/#/login?password=1",
      "https://user:pw@a.example.com/", "http://user:pw@192.168.0.1/", `https://a.example.com/?v=${"0f".repeat(16)}`, `https://a.example.com/ghp_${"a".repeat(36)}`, "https://hooks.slack.com/services/T0/B0/xx",
      "https://discord.com/api/webhooks/123/abc", "https://api.telegram.org/bot123456789:AAAAAAAAAAAAAAAAAAAAAAAAA/getMe", "http://a.example.com/", "http://192.168.0.1.evil.com/", "javascript:alert(1)", "file:///etc/passwd", "관리", "",
    ];
    for (const u of bad) assert.ok("error" in adminUrl(u), u);
    for (const u of ["https://a.example.com/x?tab=keys&range=7d", "http://192.168.0.1/", "http://10.0.0.5:8080/admin", "http://localhost:3000/", "https://a.example.com/#/keys", "https://a.example.com/?token="]) assert.ok("url" in adminUrl(u), u);
    assert.match((adminUrl("https://a.example.com/?token=abc123") as { error: string }).error, /token/);
    assert.doesNotMatch((adminUrl("https://a.example.com/?token=abc123") as { error: string }).error, /abc123/);
  });
  it("추가, 고치기, 찾기, 즐겨찾기, 지우기", async () => {
    assert.equal((await admin.post("/admin/links/new", { title: "콘솔", url: "https://console.example.com", category: "서버", note: "요금" })).status, 303);
    const dup = await admin.post("/admin/links/new", { title: "또", url: "https://console.example.com/" });
    assert.equal(dup.status, 400);
    assert.match(await dup.text(), /같은 주소가 이미/);
    const secret = await admin.post("/admin/links/new", { title: "키", url: "https://b.example.com/?api_key=zzz" });
    assert.equal(secret.status, 400);
    const { id } = (await q(`SELECT id FROM admin_links`))[0];
    await admin.post(`/admin/links/${id}`, { title: "<b>콘솔</b>", url: "https://console.example.com/", category: "서버" });
    const page = await admin.text("/admin/links");
    assert.match(page, /&lt;b&gt;콘솔/);
    assert.match(page, /rel="noreferrer"/);
    assert.match(await admin.text("/admin/links?q=CONSOLE"), /콘솔/);
    assert.match(await admin.text("/admin/links?q=none"), /찾는 링크가 없습니다/);
    await admin.post(`/admin/links/${id}/favorite`);
    assert.match(await admin.text("/admin/links"), /<h2>즐겨찾기<\/h2>/);
    assert.equal((await admin.post("/admin/links/999", { title: "x", url: "https://c.example.com" })).status, 404);
    for (const p of ["/admin/links/999", "/admin/links/abc", "/admin/links/99999999999"]) assert.equal((await admin.req(p)).status, 404);
    await admin.post(`/admin/links/${id}/delete`);
    assert.equal((await q(`SELECT 1 FROM admin_links`)).length, 0);
  });
  it("여러 줄을 한 번에 넣고, 틀린 줄이 있으면 아무것도 넣지 않는다", async () => {
    const bad = await admin.post("/admin/links/import", { lines: "서버 | 가 | https://a.example.com\n서버 | 나 | ftp://b" });
    assert.equal(bad.status, 400);
    assert.match(await bad.text(), /2번째 줄/);
    assert.equal((await q(`SELECT 1 FROM admin_links`)).length, 0);
    await admin.post("/admin/links/import", { lines: "서버 | 가 | https://a.example.com | 설명\r\n\r\n집 | 나 | http://192.168.0.1" });
    await admin.post("/admin/links/import", { lines: "바뀐 | 이름 | https://a.example.com/\n집 | 다 | https://c.example.com" });
    assert.deepEqual((await q(`SELECT title FROM admin_links ORDER BY sort`)).map((r) => r.title), ["가", "나", "다"]);
    const ids = (await q(`SELECT id FROM admin_links ORDER BY sort DESC`)).map((r) => String(r.id));
    await admin.post("/admin/links/order", { id: ids });
    assert.deepEqual((await q(`SELECT title FROM admin_links ORDER BY sort`)).map((r) => r.title), ["다", "나", "가"]);
    assert.equal(parseLinks("a | b | https://x.example.com | 1 | 2").links[0]!.note, "1 | 2");
  });
});

describe("프로젝트", () => {
  it("서버에서 버전이 바뀔 때만 배포 이력이 쌓이고, 프로젝트에서 볼 수 있다", async () => {
    await t.ctx.monitor.check();
    await t.ctx.monitor.check();
    assert.equal((await q(`SELECT 1 FROM deploys WHERE service = 'sample-app'`)).length, 1);
    const app = agent.sample.server.services.items[0]!;
    [app.previous, app.version, app.deployedAt] = [app.version, "d".repeat(40), new Date().toISOString()];
    await t.ctx.monitor.check();
    assert.deepEqual((await q(`SELECT version FROM deploys WHERE service = 'sample-app' ORDER BY id`)).map((r) => r.version[0]), ["a", "d"]);
    assert.match(await admin.text("/admin/projects"), /projects\/new\?service=sample-app/);
    const made = await admin.post("/admin/projects/new", { name: "앱", service: "sample-app", repo_url: "https://github.com/example/app.git", status: "active" });
    const page = await admin.text(`/admin/projects/${idFrom(made)}`);
    assert.match(page, new RegExp(`https://github.com/example/app/commit/${"d".repeat(40)}`));
    assert.match(page, /github\.com\/example\/app\/issues/);
    assert.match(page, /서버에서 확인/);
    assert.doesNotMatch(await admin.text("/admin/projects"), /service=sample-app/);
    assert.equal((await admin.post("/admin/projects/new", { name: "다른 앱", service: "sample-app" })).status, 400);
  });
  it("작업과 직접 적은 기록은 그 프로젝트 안에서만 바뀐다", async () => {
    const a = idFrom(await admin.post("/admin/projects/new", { name: "가" }));
    const b = idFrom(await admin.post("/admin/projects/new", { name: "나" }));
    await admin.post(`/admin/projects/${a}/tasks`, { title: "할 것" });
    const [{ id }] = (await q(`SELECT id FROM project_tasks`)) as [{ id: number }];
    await admin.post(`/admin/projects/${b}/tasks/${id}`, { state: "done" });
    await admin.post(`/admin/projects/${b}/tasks/${id}/delete`);
    assert.equal((await q(`SELECT state FROM project_tasks`))[0].state, "todo");
    await admin.post(`/admin/projects/${a}/tasks/${id}`, { state: "done" });
    assert.match(await admin.text(`/admin/projects/${a}`), /끝낸 작업 1개/);
    await admin.post(`/admin/projects/${a}/deploys`, { version: "1.0", deployed_on: "2026-12-01", note: "첫 배포" });
    await admin.post(`/admin/projects/${a}/deploys`, { version: "1.1", deployed_on: "2026-02-31" });
    assert.equal((await q(`SELECT 1 FROM deploys WHERE project_id = $1`, [a])).length, 1);
    assert.match(await admin.text(`/admin/projects/${a}`), /2026-12-01 00:00 · 직접 적음 · 첫 배포/);
    // 서버에서 확인한 기록은 지울 수 없다
    const [server] = await q(`SELECT id FROM deploys WHERE service = 'sample-app'`);
    await admin.post(`/admin/projects/${a}/deploys/${server!.id}/delete`);
    assert.equal((await q(`SELECT 1 FROM deploys WHERE id = $1`, [server!.id])).length, 1);
    await admin.post(`/admin/projects/${a}/delete`);
    assert.equal((await q(`SELECT 1 FROM project_tasks`)).length, 0);
    assert.equal((await admin.req(`/admin/projects/${a}`)).status, 404);
  });
  it("GitHub 저장소 주소만 알아본다", () => {
    assert.equal(githubRepo("https://github.com/a/b.git"), "https://github.com/a/b");
    assert.equal(githubRepo("https://github.com/a/b.c/"), "https://github.com/a/b.c");
    assert.equal(githubRepo("https://github.com/a"), null);
    assert.equal(githubRepo("https://example.com/a/b"), null);
  });
});

describe("서버 상태와 알림", () => {
  const open = () => q(`SELECT key, acked_at, detail FROM ops_alerts WHERE resolved_at IS NULL ORDER BY key`);
  const fresh = sampleDisk();
  beforeEach(async () => {
    Object.assign(agent.sample.server, structuredClone(fresh.server));
    agent.sample.runs.splice(0, Infinity, ...structuredClone(fresh.runs));
    agent.respond = null;
    await q(`DELETE FROM ops_alerts`);
  });
  it("실패한 백업과 정리를 알리고, 할 일의 맨 앞에 보여 준다", async () => {
    const page = await admin.text("/admin/server");
    assert.match(page, /예시 파일 \(NAS\) 백업 실패/);
    assert.match(page, /꺼짐/);
    assert.deepEqual((await open()).map((a) => a.key), ["backup:sample-files-backup", "clean:backups"]);
    const home = await admin.text("/admin");
    assert.ok(home.indexOf("운영 알림") > 0 && home.indexOf("운영 알림") < home.indexOf("운영 상태"));
    assert.match(home, /에 마지막으로 확인/);
  });
  it("확인한 알림은 할 일에서 빠지고, 다시 실패하면 돌아온다", async () => {
    await t.ctx.monitor.check();
    for (const { id } of await q(`SELECT id FROM ops_alerts`)) assert.equal((await admin.post(`/admin/server/alerts/${id}/ack`)).status, 303);
    assert.doesNotMatch(await admin.text("/admin"), /운영 알림/);
    await t.ctx.monitor.check();
    assert.ok((await open()).every((a) => a.acked_at));
    agent.sample.server.backups.items[1]!.failedAt = new Date().toISOString();
    await t.ctx.monitor.check();
    assert.deepEqual((await open()).filter((a) => !a.acked_at).map((a) => a.key), ["backup:sample-files-backup"]);
  });
  it("문제가 풀리면 닫고, 읽지 못한 부분의 알림은 그대로 둔다", async () => {
    await t.ctx.monitor.check();
    const { server } = agent.sample;
    const items = server.backups.items;
    server.backups = { items: [], error: "예약 작업을 조회하지 못했습니다" };
    await t.ctx.monitor.check();
    assert.deepEqual((await open()).map((a) => a.key), ["backup:sample-files-backup", "clean:backups", "part:backups"]);
    items[1]!.state = "ok";
    server.backups = { items };
    await t.ctx.monitor.check();
    assert.deepEqual((await open()).map((a) => a.key), ["clean:backups"]);
    assert.match(await admin.text("/admin/server"), /해결된 알림 2개/);
  });
  it("이상한 컨테이너, 디스크, NAS 를 알리고 일부러 멈춘 것은 알리지 않는다", () => {
    const s: ServerStatus = { ...structuredClone(fresh.server), measuredAt: "", disk: { ...fresh.status.disk, percent: 75 }, threshold: 75, nas: { ok: false, error: "끊김" } };
    s.backups.items = [];
    const [a, b] = s.services.items[0]!.containers;
    a!.health = "unhealthy";
    b!.state = "restarting";
    assert.deepEqual(problemsOf(s, []).problems.map((p) => p.key), ["disk:usage", "nas:mount", "container:sample-app", "container:sample-app-worker"]);
    const run = fresh.runs[0]!;
    assert.equal(problemsOf(s, [{ ...run, state: "done" }, run]).problems.some((p) => p.key.startsWith("clean:")), false);
  });
  it("동시에 확인해도 알림과 이력이 겹치지 않는다", async () => {
    await q(`DELETE FROM deploys WHERE service IS NOT NULL`);
    const { createMonitor } = await import("../src/ops/monitor.ts");
    const other = createMonitor(t.pool, t.ctx.disk, () => {});
    agent.requests.length = 0;
    await Promise.all([t.ctx.monitor.check(), t.ctx.monitor.check(), other.check()]);
    assert.equal(agent.requests.filter((r) => r.url === "/v1/server").length, 2);
    assert.equal((await open()).length, 2);
    assert.equal((await q(`SELECT 1 FROM deploys WHERE service = 'sample-app'`)).length, 1);
  });
  it("에이전트가 멈추면 이유를 보여 주고, 계속되면 알린다", async (c) => {
    await t.ctx.monitor.check();
    agent.respond = (res) => res.destroy();
    c.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const page = await admin.text("/admin/server", 503);
    assert.match(page, /응답하지 않습니다/);
    assert.match(page, /백업 실패/);
    assert.match(await admin.text("/admin"), /아직 확인하지 못함/);
    assert.equal((await open()).some((a) => a.key === "agent:down"), false);
    c.mock.timers.tick(5 * 60_000);
    await assert.rejects(t.ctx.monitor.check());
    assert.equal((await open()).length, 3);
    agent.respond = null;
    await t.ctx.monitor.check();
    assert.equal((await open()).some((a) => a.key === "agent:down"), false);
  });
  it("옛 에이전트면 새로 설치하라고 알려 준다", async () => {
    agent.respond = (res) => res.writeHead(404, { "content-type": "application/json" }).end(`{"error":"없는 주소입니다"}`);
    assert.match(await admin.text("/admin/server", 503), /새 버전으로 설치/);
    assert.equal((await open()).length, 0);
  });
  it("에이전트가 보낸 이름은 화면에서 실행되지 않는다", async () => {
    agent.sample.server.services.items[0]!.name = "<script>alert(1)</script>";
    assert.doesNotMatch(await admin.text("/admin/server"), /<script>alert/);
  });
});
