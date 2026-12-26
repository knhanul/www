// 도구: 공개 화면, 관리 화면의 순서와 노출, 서버를 거치는 도구의 자동 삭제와 제한
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { TOOLS } from "../src/tools/index.ts";
import { createToolJobs, MAX_TOOL_BYTES } from "../src/tools/jobs.ts";
import { ToolError, type Tool, type ToolJob } from "../src/tools/types.ts";
import { startTestApp } from "./support/harness.ts";

// 서버를 거치는 시험용 도구. 받은 글자를 대문자로 바꾼다
const jobs: ToolJob[] = [];
let hold: Promise<void> | null = null;
const upper: Tool = {
  slug: "test-upper", title: "시험용 대문자", summary: "시험", from: "TXT", to: "TXT", icon: "M4 4h16", accept: [".txt"],
  options: [{ type: "choice", name: "mode", label: "방식", choices: [["upper", "대문자"], ["fail", "실패"], ["crash", "오류"]] }, { type: "number", name: "times", label: "횟수", value: 1, min: 1, max: 3 }],
  server: {
    async run(job) {
      jobs.push(job);
      await hold;
      const s = fs.readFileSync(job.input, "utf8").toUpperCase();
      fs.writeFileSync(path.join(job.dir, "out.txt"), s);
      if (job.options.mode === "fail") throw new ToolError("바꿀 수 없는 파일입니다.");
      if (job.options.mode === "crash") throw new Error(`secret ${job.dir}`);
      return { data: Buffer.from(s.repeat(Number(job.options.times))), ext: "txt", type: "text/plain; charset=utf-8" };
    },
  },
};
TOOLS.push(upper);
const t = await startTestApp();
const root = path.join(os.tmpdir(), `nuni-tools-${t.ctx.cfg.port}`);
after(() => fs.rmSync(root, { recursive: true, force: true }));
const left = () => (fs.existsSync(root) ? fs.readdirSync(root) : []);
const run = (query: string, body: string | Buffer = "abc", headers: Record<string, string> = {}, slug = "test-upper") =>
  fetch(`${t.origin}/tools/${slug}/run?${query}`, { method: "POST", body, headers: { origin: t.origin, "content-type": "application/octet-stream", ...headers } });

describe("도구 화면", () => {
  it("로그인하지 않아도 열리고 사이트맵에 들어간다", async () => {
    const b = t.browser();
    assert.match(await b.text("/tools"), /href="\/tools\/svg-image"/);
    const page = await b.text("/tools/svg-image");
    assert.match(page, /서버로 보내지 않고/);
    assert.match(page, /data-module="\/assets\/tools\/svg-image\.js\?v=/);
    assert.match(await b.text("/tools/test-upper"), /자동으로 지웁니다/);
    assert.match(await b.text("/sitemap.xml"), /\/tools\/svg-image</);
    await b.text("/tools/none", 404);
  });
  it("관리 화면에서 순서를 바꾸고, 끄면 화면과 실행이 모두 닫힌다", async () => {
    const admin = t.browser();
    await admin.login("brand");
    assert.equal((await admin.post("/admin/tools", { tool: ["test-upper", "svg-image", "unknown"], on: ["test-upper"] })).status, 303);
    const b = t.browser();
    assert.doesNotMatch(await b.text("/tools"), /svg-image/);
    await b.text("/tools/svg-image", 404);
    await admin.post("/admin/tools", { tool: ["test-upper", "svg-image"], on: ["svg-image"] });
    assert.equal((await run("ext=.txt")).status, 404);
    await admin.post("/admin/tools", { tool: ["test-upper", "svg-image"], on: ["svg-image", "test-upper"] });
    const list = await b.text("/tools");
    assert.ok(list.indexOf("/tools/test-upper") < list.indexOf("/tools/svg-image"));
  });
});

describe("서버를 거치는 도구", () => {
  it("로그인 없이 바꾸고, 결과를 받았을 때 서버에는 파일이 없다", async () => {
    const r = await run("ext=.txt&mode=upper&times=2");
    assert.equal(r.status, 200);
    assert.equal(await r.text(), "ABCABC");
    assert.equal(r.headers.get("x-tool-ext"), "txt");
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.ok(jobs.at(-1)!.dir.startsWith(root));
    assert.deepEqual(left(), []);
  });
  it("실패하거나 오류가 나도 지우고, 내부 사정은 보여 주지 않는다", async () => {
    const fail = await run("ext=.txt&mode=fail");
    assert.deepEqual([fail.status, await fail.json()], [422, { error: "바꿀 수 없는 파일입니다." }]);
    const crash = await run("ext=.txt&mode=crash");
    assert.deepEqual([crash.status, await crash.json()], [500, { error: "파일을 처리하지 못했습니다." }]);
    assert.deepEqual(left(), []);
  });
  it("다른 사이트의 요청, 맞지 않는 형식과 옵션, 큰 파일을 거절한다", async () => {
    const n = jobs.length;
    assert.equal((await run("ext=.txt", "abc", { origin: "https://evil.example" })).status, 403);
    assert.equal((await run("ext=.exe")).status, 422);
    assert.equal((await run("ext=.txt&mode=other")).status, 422);
    assert.equal((await run("ext=.txt&times=9")).status, 422);
    assert.equal((await run("ext=.txt", "")).status, 422);
    assert.equal((await run("ext=.svg", "<svg/>", {}, "svg-image")).status, 404);
    assert.equal((await run("ext=.txt", Buffer.alloc(MAX_TOOL_BYTES + 1))).status, 413);
    assert.equal(jobs.length, n);
  });
  it("한 번에 세 개까지만 처리하고, 끝나면 다시 받는다", async () => {
    let open = () => {};
    hold = new Promise((ok) => (open = ok));
    const n = jobs.length;
    const three = [run("ext=.txt"), run("ext=.txt"), run("ext=.txt")];
    while (jobs.length < n + 3) await new Promise((ok) => setTimeout(ok, 10));
    assert.equal(left().length, 3);
    assert.equal((await run("ext=.txt")).status, 503);
    hold = null;
    open();
    for (const r of await Promise.all(three)) assert.equal(await r.text(), "ABC");
    assert.deepEqual(left(), []);
    assert.equal((await run("ext=.txt")).status, 200);
  });
  it("시간이 넘으면 멈추고 지우며, 꺼졌다 켜지면 남은 파일을 비운다", async () => {
    const port = 1;
    const dir = path.join(os.tmpdir(), `nuni-tools-${port}`);
    fs.mkdirSync(path.join(dir, "job-old"), { recursive: true });
    const q = createToolJobs(port, 50);
    assert.equal(fs.existsSync(dir), false);
    let seen!: ToolJob;
    // 멈추라는 신호 뒤에도 파일을 만드는 도구
    const slow: Tool = { ...upper, server: { run: async (job) => {
      seen = job;
      await new Promise((ok) => setTimeout(ok, 150));
      fs.mkdirSync(job.dir, { recursive: true });
      fs.writeFileSync(path.join(job.dir, "late"), "x");
      return { data: Buffer.from("x"), ext: "txt", type: "text/plain" };
    } } };
    await assert.rejects(q.run(slow, ".txt", Buffer.from("a"), {}), /너무 오래/);
    assert.equal(fs.existsSync(seen.dir), false);
    await new Promise((ok) => setTimeout(ok, 250));
    assert.deepEqual(fs.readdirSync(dir), []);
    fs.rmSync(dir, { recursive: true });
  });
});
