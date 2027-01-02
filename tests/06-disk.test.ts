// 06단계(디스크): 권한, 미리보기 후 실행, 에이전트가 멈춘 경우, n8n 전용 API
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { startFakeDiskAgent } from "../dev/fake-disk-agent.ts";
import { loadConfig } from "../src/config.ts";
import { startTestApp } from "./support/harness.ts";

const TOKEN = "ops-token-0123456789-abcdefghijklmnop";
const agent = await startFakeDiskAgent();
after(() => agent.close());
const t = await startTestApp({ env: { DISK_AGENT_SOCKET: agent.socket, OPS_TOKEN: TOKEN } });
const admin = t.browser();
await admin.login("admin");
const planOf = (html: string) => /name="plan" value="([0-9a-f]+)"/.exec(html)![1]!;
const itemsOf = (html: string) => [...html.matchAll(/name="item" value="([0-9a-f]+)"/g)].map((m) => m[1]!);
const sent = (url: string) => agent.requests.filter((r) => r.method === "POST" && r.url === url);

describe("디스크 정리 화면", () => {
  it("시스템 관리 권한이 없으면 조회도 실행도 할 수 없다", async () => {
    agent.requests.length = 0;
    const guest = t.browser();
    assert.equal((await guest.req("/admin/disk")).status, 303);
    for (const who of ["brand", "writer", "member"] as const) {
      const b = t.browser();
      await b.login(who);
      for (const p of ["/admin/disk", "/admin/disk/preview/tmp", "/admin/disk/runs/20261220-050000-ab12"]) assert.equal((await b.req(p)).status, 403, `${who} ${p}`);
      assert.equal((await b.post("/admin/disk/run", { plan: "0".repeat(16), item: "x" })).status, 403);
      assert.doesNotMatch(await b.text("/about"), /디스크/);
    }
    assert.equal(agent.requests.length, 0);
  });
  it("항목별 용량과 이력을 보여 준다", async () => {
    const html = await admin.text("/admin/disk");
    assert.match(html, /68%/);
    assert.match(html, /Docker 미사용 이미지/);
    assert.match(html, /지금 크기\(메모리\)/);
    assert.match(html, /지금 <b>꺼져<\/b> 있습니다/);
    assert.match(html, /일부 완료/);
    assert.match(await admin.text("/admin"), /68% 사용/);
    assert.match(html, /스왑 [^<]*사용 \(93%\)/);
    for (const title of ["안 쓰는 도구 이미지", "스톡 운영 DB 백업"]) assert.match(html, new RegExp(`<h3>${title}</h3><span class="badge gray">직접 확인`));
    assert.match(html, /직접 선택/);
    assert.match(html, /<h3>안 쓰는 빌드 저장 공간<\/h3><span class="badge gray">직접 확인/);
    assert.match(html, /maps 게시 안 된 지도 5개, [^<]* · maps 관리 화면에서 게시·삭제/);
  });
  it("미리보기는 실행하지 않고, 고른 대상만 보낸다", async () => {
    agent.requests.length = 0;
    const html = await admin.text("/admin/disk/preview/docker-images");
    assert.match(html, /컨테이너가 사용 중/);
    assert.equal(sent("/v1/runs").length, 0);
    const [one] = itemsOf(html);
    const res = await admin.post("/admin/disk/run", { plan: planOf(html), item: one! });
    assert.equal(res.status, 303);
    assert.deepEqual(sent("/v1/runs").map((r) => r.body), [{ plan: planOf(html), items: [one], by: "누니" }]);
    assert.match(await admin.text(res.headers.get("location")!), /1개 중 1개 완료/);
    assert.match(await admin.text("/admin/users"), /디스크 정리 실행/);
    // 같은 미리보기로 두 번 실행할 수 없다
    const again = await admin.post("/admin/disk/run", { plan: planOf(html), item: one! });
    assert.equal(again.status, 409);
    assert.match(await again.text(), /다시 미리보기/);
  });
  it("처음부터 고르지 않은 대상은 체크하지 않은 채로 보여 준다", async () => {
    const html = await admin.text("/admin/disk/preview/old-sources");
    assert.equal((html.match(/data-bytes="\d+" checked/g) ?? []).length, 1);
    assert.equal(itemsOf(html).length, 2);
  });
  it("NAS 로 옮기는 항목은 지운다고 하지 않고, 도구 이미지는 아무것도 고르지 않은 채 보여 준다", async () => {
    for (const a of ["backups", "stock-daily"]) {
      const html = await admin.text(`/admin/disk/preview/${a}`);
      assert.match(html, /NAS 로 옮기기/);
      assert.match(html, /아직 아무것도 옮기지 않았습니다/);
    }
    const html = await admin.text("/admin/disk/preview/tool-images");
    assert.match(html, /정리하기/);
    assert.equal(itemsOf(html).length, 2);
    assert.doesNotMatch(html, /data-bytes="\d+" checked/);
  });
  it("대상 없이, 다른 출처에서, 토큰 없이는 실행하지 않는다", async () => {
    agent.requests.length = 0;
    const plan = "0".repeat(16);
    assert.equal((await admin.post("/admin/disk/run", { plan })).status, 409);
    assert.equal((await admin.post("/admin/disk/run", { plan, item: "x" }, { origin: "https://evil.example" })).status, 403);
    assert.equal((await admin.post("/admin/disk/run", { plan, item: "x" }, { csrf: "bad" })).status, 403);
    assert.equal(sent("/v1/runs").length, 0);
    assert.equal((await admin.req("/admin/disk/preview/..%2F..%2Fetc")).status, 404);
    assert.equal((await admin.req("/admin/disk/runs/..%2Fstatus")).status, 404);
  });
  it("에이전트가 보낸 이름은 화면에서 실행되지 않는다", async () => {
    agent.sample.plans.tmp!.items[0]!.label = `/tmp/<script>alert(1)</script>`;
    const html = await admin.text("/admin/disk/preview/tmp");
    assert.doesNotMatch(html, /<script>alert/);
  });
});

describe("에이전트를 쓸 수 없을 때", () => {
  it("이유를 보여 주고 다른 화면은 그대로 연다", async () => {
    agent.respond = (res) => res.destroy();
    assert.match(await admin.text("/admin/disk", 503), /응답하지 않습니다/);
    assert.match(await admin.text("/admin"), /조회 안 됨/);
    agent.respond = (res) => res.writeHead(200).end("<html>");
    await admin.text("/admin/disk", 503);
    agent.respond = (res) => res.writeHead(500).end(`{"error":"에이전트에서 오류가 났습니다"}`);
    await admin.text("/admin/disk", 502);
    agent.respond = null;
  });
  it("설정하지 않으면 연결 필요로 나온다", async () => {
    const { createDiskAgent } = await import("../src/ops/disk.ts");
    await assert.rejects(createDiskAgent(null).status(), /설정되지 않았습니다/);
    assert.throws(() => loadConfig({ DATABASE_URL: "x", OPS_TOKEN: "short" }), /OPS_TOKEN/);
  });
});

describe("n8n 이 쓰는 API", () => {
  const call = (method: string, path: string, headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }) => fetch(t.origin + path, { method, headers });
  it("서버 안에서 토큰으로만 부른다", async () => {
    agent.requests.length = 0;
    for (const h of [{}, { authorization: "Bearer wrong" }, { authorization: `Bearer ${TOKEN}`, "x-forwarded-for": "1.2.3.4" }] as Record<string, string>[]) {
      assert.equal((await call("GET", "/api/ops/disk", h)).status, 401);
      assert.equal((await call("POST", "/api/ops/disk/auto", h)).status, 401);
    }
    assert.equal((await admin.req("/api/ops/disk")).status, 401);
    assert.equal(agent.requests.length, 0);
    const body = (await (await call("GET", "/api/ops/disk")).json()) as Record<string, unknown>;
    assert.deepEqual([body.percent, body.threshold, body.over, body.autoEnabled], [68, 75, false, false]);
    assert.doesNotMatch(JSON.stringify(body), /\/example|\/tmp/);
  });
  it("자동 정리는 에이전트 설정이 켜져 있어야 한다", async () => {
    const off = await call("POST", "/api/ops/disk/auto");
    assert.equal(off.status, 409);
    assert.match(((await off.json()) as { error: string }).error, /꺼져/);
    agent.sample.status.autoEnabled = true;
    assert.equal((await call("POST", "/api/ops/disk/auto")).status, 200);
  });
});
