// 07단계: AI 계정과 작업의 한도·유료 차단, OpenClaw 연결과 명령
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { beforeEach, describe, it } from "node:test";
import { sampleReport } from "../dev/fake-openclaw.ts";
import { aiProblems, issueAiKey, readReport } from "../src/ops/openclaw.ts";
import { startTestApp } from "./support/harness.ts";

const t = await startTestApp();
const admin = t.browser();
await admin.login("admin");
const q = async (sql: string, params: unknown[] = []) => (await t.pool.query(sql, params)).rows;
const call = async (key: string, path: string, body: unknown = {}) => {
  const res = await fetch(`${t.origin}/api/ai${path}`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
};
const connect = async (name: string, purpose: string, report: object | null = sampleReport()) => {
  const id = (await q(`INSERT INTO ai_connections (name, purpose) VALUES ($1, $2) RETURNING id`, [name, purpose]))[0].id as number;
  const key = (await issueAiKey(t.pool, id))!;
  if (report) assert.equal((await call(key, "/agent", { report })).status, 200);
  return { id, key };
};
const account = async (name: string, o: Record<string, unknown> = {}) => {
  const v = { name, provider: "other", billing: "free", audience: "service", enabled: true, connection_id: null, auth_provider: "", ...o };
  return (await q(`INSERT INTO ai_accounts (${Object.keys(v).join(", ")}) VALUES (${Object.keys(v).map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, Object.values(v)))[0].id as number;
};
const task = async (key: string, routes: [number, string][], o: Record<string, unknown> = {}) => {
  const v = { key, name: key, audience: "service", enabled: true, daily_limit: 10, max_attempts: 3, ...o };
  const id = (await q(`INSERT INTO ai_tasks (${Object.keys(v).join(", ")}) VALUES (${Object.keys(v).map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, Object.values(v)))[0].id as number;
  for (const [i, [a, m]] of routes.entries()) await q(`INSERT INTO ai_routes VALUES ($1, $2, $3, $4)`, [id, i, a, m]);
  return id;
};
const req = () => crypto.randomUUID();
const PAID = { allow_paid: true, monthly_budget: 1, call_cap: 0.4 };
beforeEach(() => t.pool.query(`TRUNCATE ai_connections, ai_accounts, ai_tasks, ai_runs, ops_alerts RESTART IDENTITY CASCADE`));

describe("권한", () => {
  it("전체 관리자만 보고 바꿀 수 있다", async () => {
    const c = await connect("비밀연결", "personal");
    const pages = ["/admin/ai", "/admin/ai/accounts/new", "/admin/ai/accounts/1", "/admin/ai/tasks/new", "/admin/ai/tasks/1", "/admin/openclaw", "/admin/openclaw/new", `/admin/openclaw/${c.id}`, `/admin/openclaw/${c.id}/edit`, `/admin/openclaw/${c.id}/command?action=gateway.restart`];
    const posts = ["/admin/ai/accounts/new", "/admin/ai/accounts/1", "/admin/ai/accounts/1/delete", "/admin/ai/tasks/new", "/admin/ai/tasks/1", "/admin/ai/tasks/1/delete", "/admin/openclaw/new", ...["edit", "key", "delete", "command"].map((x) => `/admin/openclaw/${c.id}/${x}`)];
    const guest = t.browser();
    for (const p of pages) assert.equal((await guest.req(p)).status, 303, p);
    for (const p of posts) assert.equal((await guest.req(p, { method: "POST" })).status, 401, p);
    for (const who of ["brand", "writer", "member"] as const) {
      const b = t.browser();
      await b.login(who);
      for (const p of pages) assert.equal((await b.req(p)).status, 403, `${who} ${p}`);
      for (const p of posts) assert.equal((await b.post(p, { name: "x", action: "gateway.restart" })).status, 403, `${who} ${p}`);
      if (who !== "member") assert.doesNotMatch(await b.text("/admin"), /OpenClaw|AI 작업/);
    }
    assert.equal((await q(`SELECT count(*) AS n FROM ai_commands`))[0].n, 0);
    assert.equal((await admin.post(`/admin/openclaw/${c.id}/command`, { action: "gateway.restart" }, { origin: "https://evil.example" })).status, 403);
    for (const p of ["/", "/services", "/sitemap.xml"]) assert.doesNotMatch(await guest.text(p), /비밀연결/);
  });
  it("API 는 연결 키가 있어야 하고, 관리자 로그인이나 옛 키로는 부를 수 없다", async () => {
    const c = await connect("가", "service");
    for (const p of ["/agent", "/runs", `/runs/${req()}`]) {
      assert.equal((await call("nuni_ai_wrongwrongwrongwrongwrong", p)).status, 401);
      assert.equal((await admin.req(`/api/ai${p}`, { method: "POST", headers: { origin: t.origin, "content-type": "application/json" }, body: "{}" })).status, 401);
    }
    const page = await (await admin.post(`/admin/openclaw/${c.id}/key`)).text();
    const key = /value="(nuni_ai_[\w-]+)"/.exec(page)![1]!;
    assert.equal((await call(c.key, "/agent")).status, 401);
    assert.equal((await call(key, "/agent")).status, 200);
    assert.doesNotMatch(await admin.text(`/admin/openclaw/${c.id}`), /nuni_ai_[\w-]{20}/);
    assert.equal((await q(`SELECT 1 FROM ai_connections WHERE key_hash = $1`, [key])).length, 0);
  });
  it("다른 연결의 실행 기록은 끝낼 수 없다", async () => {
    const [a, b] = [await connect("가", "service"), await connect("나", "service")];
    await task("t-one", [[await account("무료"), "m"]]);
    const { body } = await call(a.key, "/runs", { task: "t-one", request: req() });
    assert.equal((await call(b.key, `/runs/${body.run}`, { state: "done" })).status, 404);
    assert.equal((await call(a.key, `/runs/${body.run}`, { state: "done" })).body.state, "done");
  });
});

describe("실행 확인", () => {
  it("서비스 요청은 시도할 때마다 새 세션을 받고, 개인용은 세션을 정하지 않는다", async () => {
    const s = await connect("서비스", "service");
    const p = await connect("개인", "personal");
    await task("svc", [[await account("무료"), "m"]]);
    await task("mine", [[await account("구독", { billing: "subscription", audience: "personal" }), "m"]], { audience: "personal" });
    const r = req();
    const one = await call(s.key, "/runs", { task: "svc", request: r });
    assert.equal(one.status, 201);
    assert.match(one.body.session, /^nuni-[0-9a-f-]{36}$/);
    // 같은 요청을 다시 보내면 새로 시작하지 않는다
    assert.equal((await call(s.key, "/runs", { task: "svc", request: r })).body.run, one.body.run);
    await call(s.key, `/runs/${one.body.run}`, { state: "failed", error: "network" });
    const retry = await call(s.key, "/runs", { task: "svc", request: r });
    assert.equal(retry.body.attempt, 2);
    const other = await call(s.key, "/runs", { task: "svc", request: req() });
    assert.equal(new Set([one, retry, other].map((x) => x.body.session)).size, 3);
    assert.equal((await call(p.key, "/runs", { task: "mine", request: req() })).body.session, null);
  });
  it("개인용과 서비스용을 섞지 못한다. 개인 구독은 DB 에서도 서비스용이 될 수 없다", async () => {
    const [s, p] = [await connect("서비스", "service"), await connect("개인", "personal")];
    const sub = await account("구독", { billing: "subscription", audience: "personal" });
    await task("mine", [[sub, "m"]], { audience: "personal" });
    await task("svc", [[sub, "m"]]);
    const crossed = await call(s.key, "/runs", { task: "mine", request: req() });
    assert.deepEqual([crossed.status, crossed.body.error], [403, "audience"]);
    assert.equal((await call(p.key, "/runs", { task: "svc", request: req() })).body.error, "audience");
    // 용도를 어긴 모델은 서비스 연결이 불러도 막힌다
    assert.equal((await call(s.key, "/runs", { task: "svc", request: req() })).body.error, "audience");
    await assert.rejects(q(`UPDATE ai_accounts SET audience = 'service' WHERE id = $1`, [sub]), /subscription_personal/);
    // 서비스용 계정이라도 개인용 OpenClaw 의 인증이면 막는다
    await q(`UPDATE ai_routes SET account_id = $1`, [await account("빌린 계정", { connection_id: p.id, auth_provider: "xai" })]);
    assert.equal((await call(s.key, "/runs", { task: "svc", request: req() })).body.error, "audience");
  });
  it("연결이 끊기거나 인증이 끝났거나 사용량을 다 쓰면 막는다", async () => {
    const s = await connect("서비스", "service");
    await task("svc", [[await account("그록", { connection_id: s.id, auth_provider: "xai" }), "m"]]);
    const start = async () => (await call(s.key, "/runs", { task: "svc", request: req() })).body.error;
    const auth = (state: string, used = 0) => call(s.key, "/agent", { report: sampleReport(Date.now(), { auth: [{ id: "xai", state: state as "ok", expiresAt: null, windows: [{ label: "주", used, resetAt: null }] }] }) });
    assert.equal(await start(), undefined);
    await auth("expired");
    assert.equal(await start(), "auth");
    await auth("ok", 100);
    assert.equal(await start(), "quota");
    await auth("ok");
    await q(`UPDATE ai_connections SET last_seen_at = now() - interval '6 minutes'`);
    assert.equal(await start(), "disconnected");
    await call(s.key, "/agent", { report: sampleReport(Date.now(), { gateway: false }) });
    assert.equal(await start(), "disconnected");
    assert.match(await admin.text("/admin/ai"), /차단: 연결이 끊김/);
  });
  it("하루 한도와 시도 횟수를 넘으면 막고, 동시에 와도 한도를 지킨다", async () => {
    const s = await connect("서비스", "service");
    const id = await task("svc", [[await account("무료"), "m"]], { daily_limit: 3, max_attempts: 2 });
    const all = await Promise.all(Array.from({ length: 8 }, () => call(s.key, "/runs", { task: "svc", request: req() })));
    assert.equal(all.filter((x) => x.status === 201).length, 3);
    assert.ok(all.filter((x) => x.status !== 201).every((x) => x.status === 429 && x.body.error === "daily_limit"));
    await q(`DELETE FROM ai_runs`);
    await q(`UPDATE ai_tasks SET daily_limit = 10 WHERE id = $1`, [id]);
    const r = req();
    for (let i = 0; i < 2; i++) await call(s.key, `/runs/${(await call(s.key, "/runs", { task: "svc", request: r })).body.run}`, { state: "failed", error: "timeout" });
    assert.equal((await call(s.key, "/runs", { task: "svc", request: r })).body.error, "attempts");
    await q(`UPDATE ai_tasks SET enabled = false`);
    assert.equal((await call(s.key, "/runs", { task: "svc", request: req() })).body.error, "task_off");
    assert.equal((await call(s.key, "/runs", { task: "none", request: req() })).status, 404);
    assert.equal((await call(s.key, "/runs", { task: "svc", request: "x" })).status, 400);
  });
  it("유료 대체는 허용하지 않으면 막고, 허용해도 예산 안에서만 쓴다", async () => {
    const s = await connect("서비스", "service");
    const id = await task("svc", [[await account("무료"), "free-model"], [await account("유료", { billing: "paid" }), "paid-model"]]);
    // 무료 모델이 실패한 뒤 다시 시도: 유료를 건너뛰고 무료로 다시 간다
    const r = req();
    const first = await call(s.key, "/runs", { task: "svc", request: r });
    await call(s.key, `/runs/${first.body.run}`, { state: "failed", error: "rate_limit" });
    assert.equal((await call(s.key, "/runs", { task: "svc", request: r })).body.model, "free-model");
    await q(`UPDATE ai_accounts SET enabled = false WHERE billing = 'free'`);
    const start = () => call(s.key, "/runs", { task: "svc", request: req() });
    const blocked = await start();
    assert.equal(blocked.body.error, "paid_off");
    assert.deepEqual(blocked.body.tried.map((x: any) => x.reason), ["account_off", "paid_off"]);
    await q(`UPDATE ai_tasks SET allow_paid = true WHERE id = $1`, [id]);
    assert.equal((await start()).body.error, "budget");
    await q(`UPDATE ai_tasks SET monthly_budget = $2, call_cap = $3 WHERE id = $1`, [id, PAID.monthly_budget, PAID.call_cap]);
    // 1달러 예산에 0.4달러씩: 동시에 다섯이 와도 둘만 시작한다
    const many = await Promise.all(Array.from({ length: 5 }, start));
    const ok = many.filter((x) => x.status === 201);
    assert.equal(ok.length, 2);
    assert.ok(ok.every((x) => x.body.paid));
    // 실제 금액을 알리면 남은 만큼 다시 쓸 수 있고, 알리지 않으면 최대 금액으로 센다
    await call(s.key, `/runs/${ok[0]!.body.run}`, { state: "done", cost_usd: 0.05 });
    await call(s.key, `/runs/${ok[1]!.body.run}`, { state: "done" });
    assert.equal((await start()).status, 201);
    assert.equal((await start()).body.error, "budget");
    // 지난달에 쓴 돈은 세지 않는다
    await q(`UPDATE ai_runs SET created_at = date_trunc('month', now()) - interval '1 hour' WHERE state = 'done'`);
    assert.equal((await start()).status, 201);
  });
  it("끝났다는 말이 없는 실행은 30분 뒤 실패로 보고, 늦게 온 결과로 고친다", async () => {
    const s = await connect("서비스", "service");
    await task("svc", [[await account("유료", { billing: "paid" }), "m"]], PAID);
    const { body } = await call(s.key, "/runs", { task: "svc", request: req() });
    await q(`UPDATE ai_runs SET created_at = now() - interval '31 minutes'`);
    await t.ctx.monitor.checkAi();
    const state = async () => (await q(`SELECT state, reason, cost::float8 AS cost FROM ai_runs`))[0];
    assert.deepEqual(await state(), { state: "failed", reason: "timeout", cost: 0.4 });
    await call(s.key, `/runs/${body.run}`, { state: "done", cost_usd: 0.1 });
    assert.deepEqual(await state(), { state: "done", reason: "", cost: 0.1 });
    await call(s.key, `/runs/${body.run}`, { state: "failed", cost_usd: 0 });
    assert.deepEqual(await state(), { state: "done", reason: "", cost: 0.1 });
    for (const bad of [{ state: "x" }, { state: "done", cost_usd: -1 }, { state: "done", cost_usd: "0" }]) assert.equal((await call(s.key, `/runs/${body.run}`, bad)).status, 400);
  });
});

describe("계정과 작업 화면", () => {
  it("처음에는 세 제공자가 꺼진 개인용으로 있다", async () => {
    const sql = (await import("node:fs")).readFileSync(new URL("../migrations/0007_ai.sql", import.meta.url), "utf8");
    await q(/INSERT INTO ai_accounts[^;]+;/.exec(sql)![0]);
    assert.deepEqual(await q(`SELECT DISTINCT billing, audience, enabled FROM ai_accounts`), [{ billing: "subscription", audience: "personal", enabled: false }]);
    const page = await admin.text("/admin/ai");
    for (const s of ["Grok", "ChatGPT", "Gemini", "조회 불가", "아직 연결한 곳이 없습니다"]) assert.ok(page.includes(s), s);
  });
  it("맞지 않는 용도와 예산 없는 유료 사용을 저장하지 않는다", async () => {
    const p = await connect("개인", "personal");
    const save = (f: Record<string, string>) => admin.post("/admin/ai/accounts/new", { name: "계정", provider: "grok", billing: "paid", audience: "service", enabled: "1", ...f });
    assert.match(await (await save({ billing: "subscription" })).text(), /개인 구독은 서비스에 쓸 수 없습니다/);
    assert.match(await (await save({ connection_id: String(p.id), auth_provider: "xai" })).text(), /용도가 다릅니다/);
    assert.equal((await save({})).status, 303);
    const a = String((await q(`SELECT id FROM ai_accounts`))[0].id);
    const saveTask = (f: Record<string, string>) => admin.post("/admin/ai/tasks/new", { name: "요약", key: "daily", audience: "service", daily_limit: "5", max_attempts: "2", account_0: a, model_0: "m", enabled: "1", ...f });
    assert.match(await (await saveTask({})).text(), /유료 사용 허용/);
    assert.match(await (await saveTask({ allow_paid: "1", monthly_budget: "1" })).text(), /한 번에 쓸 최대 금액/);
    assert.match(await (await saveTask({ allow_paid: "1", monthly_budget: "1", call_cap: "2" })).text(), /한 달 예산/);
    assert.match(await (await saveTask({ allow_paid: "1", monthly_budget: "1", call_cap: "0.1", audience: "personal" })).text(), /서비스용이라/);
    assert.equal((await saveTask({ allow_paid: "1", monthly_budget: "10", call_cap: "0.1" })).status, 303);
    assert.match(await admin.text("/admin/ai"), /이번 달 \$0\.00\/\$10\.00/);
    assert.equal((await admin.post(`/admin/ai/accounts/${a}/delete`)).status, 400);
    const { id } = (await q(`SELECT id FROM ai_tasks`))[0];
    assert.match(await admin.text(`/admin/ai/tasks/${id}`), /value="m"/);
    assert.equal((await admin.post(`/admin/ai/tasks/${id}`, { name: "요약", key: "daily", audience: "service", daily_limit: "5", max_attempts: "2" })).status, 303);
    assert.equal((await admin.post(`/admin/ai/accounts/${a}/delete`)).status, 303);
    assert.equal((await q(`SELECT detail FROM audit_logs WHERE action = 'ai.task' ORDER BY id LIMIT 1`))[0].detail.monthlyBudget, 10);
    for (const x of ["/admin/ai/tasks/99", "/admin/ai/accounts/x", "/admin/openclaw/99", "/admin/openclaw/99999999999"]) assert.equal((await admin.req(x)).status, 404);
  });
});

describe("OpenClaw", () => {
  it("아는 값만 저장하고 키 모양은 가린다", () => {
    const r = readReport({ ...sampleReport(), token: "gateway-token", actions: ["cron.run", "rm", "constructor"], errors: ["xai-abcdefghij0123456789abcd 실패"], jobs: [{ id: "../x" }, { id: "a", name: "<b>", payload: "비밀", state: "이상함", nextAt: "없음" }] });
    assert.doesNotMatch(JSON.stringify(r), /gateway-token|abcdefghij|비밀/);
    assert.deepEqual(r.actions, ["cron.run"]);
    assert.deepEqual([r.jobs!.length, r.jobs![0]!.state, r.jobs![0]!.nextAt], [1, "idle", null]);
    for (const x of [null, 1, "x", [], { session: 1, auth: {}, jobs: "x" }]) assert.equal(readReport(x).gateway, false);
  });
  it("연결을 만들고 상태를 보여 준다. 서비스용이 세션을 함께 쓰면 알린다", async () => {
    const secret = await admin.post("/admin/openclaw/new", { name: "톡", purpose: "service", manage_url: "https://a.example.com/?token=zzz" });
    assert.equal(secret.status, 400);
    const made = await admin.post("/admin/openclaw/new", { name: "톡", purpose: "service", manage_url: "https://a.example.com/" });
    const url = made.headers.get("location")!;
    assert.match(await admin.text(url), /키 없음/);
    const key = /value="(nuni_ai_[\w-]+)"/.exec(await (await admin.post(`${url}/key`)).text())![1]!;
    assert.match(await admin.text(url), /첫 연결 기다림/);
    await call(key, "/agent", { report: sampleReport() });
    const page = await admin.text(url);
    for (const s of ["연결됨", "대화가 섞일 수 있음", "아침 요약", "65% 남음", "남은 사용량 조회 불가", "3번 연속"]) assert.ok(page.includes(s), s);
    await t.ctx.monitor.checkAi();
    const alerts = async () => (await q(`SELECT split_part(key, ':', 1) AS k FROM ops_alerts WHERE resolved_at IS NULL ORDER BY 1`)).map((x) => x.k);
    assert.deepEqual(await alerts(), ["ai-auth", "ai-job", "ai-session"]);
    assert.match(await admin.text("/admin"), /사용자끼리 대화가 섞일 수 있습니다/);
    await call(key, "/agent", { report: sampleReport(Date.now(), { session: { scope: "per-sender", dmScope: "per-channel-peer", groupScope: "per-group", reset: "" }, auth: [], jobs: [] }) });
    await t.ctx.monitor.checkAi();
    assert.deepEqual(await alerts(), []);
    await q(`UPDATE ai_connections SET last_seen_at = now() - interval '6 minutes'`);
    await t.ctx.monitor.checkAi();
    assert.deepEqual(await alerts(), ["ai-link"]);
    assert.match(await admin.text(url), /지금과 다를 수 있습니다/);
    await admin.post(`${url}/delete`);
    assert.deepEqual(await alerts(), []);
  });
  it("개인용의 기억 정책은 문제로 보지 않는다", () => {
    const base = { id: 1, name: "맥", report: sampleReport(Date.now(), { auth: [], jobs: [] }), last_seen_at: new Date(), reported_at: new Date() };
    assert.deepEqual(aiProblems([{ ...base, purpose: "personal" }]), []);
    assert.equal(aiProblems([{ ...base, purpose: "service" }]).length, 1);
  });
  it("명령은 허락한 것만, 확인 화면을 거쳐, 한 번만 보낸다", async () => {
    const c = await connect("톡", "service");
    const url = `/admin/openclaw/${c.id}`;
    const send = (action: string, target = "") => admin.post(`${url}/command`, { action, target });
    const confirm = await admin.text(`${url}/command?action=cron.run&target=job-morning`);
    assert.match(confirm, /아침 요약/);
    assert.match(confirm, /메시지가 실제로 전송될 수/);
    for (const [a, x] of [["rm", ""], ["constructor", ""], ["cron.run", "none"], ["gateway.restart", "x"], ["cron.enable", "job-morning"]] as const) assert.equal((await send(a, x)).status, 409, a);
    assert.equal((await send("cron.run", "job-morning")).status, 303);
    assert.match(await (await send("cron.run", "job-morning")).text(), /이미 보냈습니다/);
    const got = (await call(c.key, "/agent")).body.commands;
    assert.deepEqual(got.map((x: any) => [x.action, x.target]), [["cron.run", "job-morning"]]);
    assert.deepEqual((await call(c.key, "/agent")).body.commands, []);
    // 다른 연결이 결과를 꾸밀 수 없다
    const other = await connect("다른 곳", "service");
    await call(other.key, "/agent", { results: [{ id: got[0].id, ok: true }] });
    assert.equal((await q(`SELECT state FROM ai_commands`))[0].state, "sent");
    await call(c.key, "/agent", { results: [{ id: got[0].id, ok: false, message: "안 됨" }] });
    assert.match(await admin.text(url), /안 됨/);
    assert.equal((await q(`SELECT count(*) AS n FROM audit_logs WHERE action = 'openclaw.command' AND target = $1`, [got[0].id]))[0].n, 1);
    // 허락하지 않은 연결에는 버튼도 없고 요청도 막힌다
    await call(c.key, "/agent", { report: sampleReport(Date.now(), { actions: [] }) });
    assert.doesNotMatch(await admin.text(url), /command\?action/);
    assert.equal((await send("gateway.restart")).status, 409);
  });
  it("끊긴 곳에는 보내지 않고, 오래된 명령은 버린다", async () => {
    const c = await connect("톡", "service");
    const send = () => admin.post(`/admin/openclaw/${c.id}/command`, { action: "gateway.restart" });
    await send();
    await q(`UPDATE ai_commands SET created_at = now() - interval '11 minutes'`);
    assert.deepEqual((await call(c.key, "/agent")).body.commands, []);
    assert.equal((await q(`SELECT state FROM ai_commands`))[0].state, "expired");
    await call(c.key, "/agent", { report: sampleReport(Date.now(), { gateway: false }) });
    assert.equal((await send()).status, 303);
    assert.equal((await admin.post(`/admin/openclaw/${c.id}/command`, { action: "cron.run", target: "job-morning" })).status, 409);
    await q(`UPDATE ai_connections SET last_seen_at = now() - interval '6 minutes'`);
    assert.match(await (await send()).text(), /연결되어 있지 않아/);
  });
});
