// 04단계 필수 통합 테스트: 모아의 원본과 파일을 바꾸고 지운 뒤 연결까지 끊어도, 새 브라우저에서 포탈의 글과 파일이 모두 열린다.
// 모아 쪽은 테스트 대역이다. 메모와 첨부를 주는 작은 서버를 열고, 테스트 발신기가 거기서 읽어 포탈로 보낸다.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, it } from "node:test";
import { chromium, type BrowserContext, type Page } from "playwright";
import { USERS } from "../../dev/fake-nuni-id.ts";
import { moaSender, type Memo } from "../../dev/moa-sender.ts";
import { sampleMemo } from "../../dev/sample-memo.ts";
import { startTestApp } from "../support/harness.ts";

const SHOTS = process.env.SHOTS;
// 로캘이 없는 컨테이너의 Chromium 은 한글 파일 이름을 download 로 바꾼다
const LAUNCH = { env: { ...process.env, LANG: "C.UTF-8" } as Record<string, string>, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) };
const t = await startTestApp();
const browser = await chromium.launch(LAUNCH);
after(() => browser.close());

async function startMoa() {
  const memos = new Map<string, Memo>();
  const requests: string[] = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url!);
    const [, kind, id] = req.url!.split("/");
    const memo = memos.get(id!);
    const file = [...memos.values()].flatMap((m) => m.files).find((f) => f.id === id);
    if (kind === "memos" && memo) return res.end(JSON.stringify({ ...memo, files: memo.files.map(({ data: _, ...f }) => f) }));
    if (kind === "files" && file) return res.end(file.data);
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    memos, requests, origin,
    /** 모아가 자기 저장소에서 메모와 파일을 읽는 것을 대신한다 */
    async read(id: string): Promise<Memo> {
      const memo = (await (await fetch(`${origin}/memos/${id}`)).json()) as Memo;
      for (const f of memo.files) f.data = Buffer.from(await (await fetch(`${origin}/files/${f.id}`)).arrayBuffer());
      return memo;
    },
    stop: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
  };
}
async function login(ctx: BrowserContext, who: keyof typeof USERS): Promise<Page> {
  t.id.autoUser = USERS[who]!;
  const page = await ctx.newPage();
  page.on("dialog", (d) => void d.accept());
  await page.goto(`${t.origin}/auth/nuni/login`);
  return page;
}

it("모아 원본을 바꾸고 지우고 연결을 끊어도 글과 세 파일이 열리고, 포탈의 수정·삭제는 원본에 닿지 않는다", async () => {
  const moa = await startMoa();
  after(moa.stop);
  moa.memos.set("a", await sampleMemo("독립해서 남는 글"));
  moa.memos.set("b", await sampleMemo("포탈에서 지울 글"));

  // 화면에서 연결 키를 만들어 모아(대역)에 넣는다
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await login(ctx, "admin");
  await page.goto(`${t.origin}/admin/moa`);
  await page.getByRole("button", { name: "연결 키 만들기" }).click();
  const key = await page.locator("input[readonly]").inputValue();
  const sender = moaSender(t.origin, key);

  const original = await moa.read("a");
  const receipt = await sender.publish(original, "e2e-transfer-a", { cover: original.files[0]!.id });
  assert.equal(receipt.ready, true);
  await page.goto(receipt.editUrl);
  await page.getByLabel("주소", { exact: false }).first().fill("kept-after-moa");
  await page.getByRole("button", { name: "저장하고 미리보기" }).click();
  await page.waitForURL("**/preview");
  await page.getByRole("button", { name: "지금 공개" }).click();
  await page.waitForURL("**/admin/posts");

  // 반대 방향: 다른 메모를 보내 포탈에서 고치고 지운다. 모아의 원본은 그대로다
  const before = JSON.stringify(await moa.read("b"));
  const other = await sender.publish(await moa.read("b"), "e2e-transfer-b");
  await page.goto(other.editUrl);
  await page.getByLabel("제목", { exact: true }).fill("포탈에서 고친 제목");
  await page.getByLabel("본문", { exact: true }).fill("포탈에서 고친 본문");
  await page.getByRole("button", { name: "저장하고 미리보기" }).click();
  await page.waitForURL("**/preview");
  await page.goto(other.editUrl);
  await page.getByRole("button", { name: "글 지우기" }).click();
  await page.waitForURL("**/admin/posts*");
  assert.equal((await t.pool.query(`SELECT count(*) AS n FROM posts WHERE title = '포탈에서 고친 제목'`)).rows[0].n, 0);
  assert.equal(JSON.stringify(await moa.read("b")), before);
  await ctx.close();

  // 모아의 원본을 바꾸고, 지우고, 서버를 끈다
  const memo = moa.memos.get("a")!;
  memo.contentHtml = "<p>모아에서 바꾼 본문</p>";
  for (const f of memo.files) f.data = Buffer.from("모아에서 바꾼 파일");
  moa.memos.clear();
  await moa.stop();
  await assert.rejects(fetch(moa.origin));
  const seen = moa.requests.length;

  // 새 브라우저. 포탈이 아닌 곳은 모두 막고 기록한다
  const fresh = await chromium.launch(LAUNCH);
  try {
    const guest = await fresh.newContext({ viewport: { width: 390, height: 800 }, acceptDownloads: true, deviceScaleFactor: 2 });
    const urls: string[] = [];
    const outside: string[] = [];
    await guest.route("**/*", (route) => {
      const url = route.request().url();
      urls.push(url);
      if (new URL(url).origin === t.origin) return route.continue();
      outside.push(url);
      return route.abort();
    });
    const view = await guest.newPage();
    await view.goto(`${t.origin}/stories/kept-after-moa`);
    assert.equal(await view.locator("h1").textContent(), "독립해서 남는 글");
    const images = view.locator(".prose img");
    assert.equal(await images.count(), 2);
    for (const img of await images.all()) {
      assert.ok(await img.evaluate((i: any) => ((i.loading = "eager"), i.decode()).then(() => i.naturalWidth > 0)));
      assert.ok(await img.getAttribute("alt"));
    }
    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await view.screenshot({ path: path.join(SHOTS, "moa-disconnected-390.png"), fullPage: true });
    }
    const [dl] = await Promise.all([view.waitForEvent("download"), view.getByRole("link", { name: /관측 메모\.txt/ }).click()]);
    assert.equal(dl.suggestedFilename(), "관측 메모.txt");
    assert.deepEqual(fs.readFileSync(await dl.path()), original.files[2]!.data);
    assert.ok(urls.length > 4);
    assert.deepEqual(outside, []);
    assert.equal(moa.requests.length, seen);
    const html = await (await fetch(`${t.origin}/stories/kept-after-moa`)).text();
    for (const s of [moa.origin, "moa.nuni.co.kr", "개인/기록", ...original.files.map((f) => f.id)]) assert.ok(!html.includes(s), s);
  } finally {
    await fresh.close();
  }
});
