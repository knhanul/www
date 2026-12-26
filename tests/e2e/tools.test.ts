// 실제 브라우저에서 SVG 를 바꾸고 받은 파일의 크기와 색을 확인한다. SHOTS=폴더 를 주면 화면을 저장한다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, it } from "node:test";
import { chromium, type Page } from "playwright";
import sharp from "sharp";
import { TOOLS } from "../../src/tools/index.ts";
import { startTestApp } from "../support/harness.ts";

const SHOTS = process.env.SHOTS;
TOOLS.push({ slug: "test-echo", title: "시험용", summary: "시험", from: "TXT", to: "TXT", icon: "M4 4h16", accept: [".txt"], options: [], server: { run: async (j) => ({ data: fs.readFileSync(j.input), ext: "log", type: "text/plain" }) } });
const t = await startTestApp();
// 로캘이 UTF-8 이 아니면 크로미움이 한글 파일 이름을 버린다
const browser = await chromium.launch({ env: { ...process.env, LC_ALL: "C.UTF-8" } as Record<string, string>, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
after(() => browser.close());

const NS = `xmlns="http://www.w3.org/2000/svg"`;
const svg = (name: string, s: string) => ({ name, mimeType: "image/svg+xml", buffer: Buffer.from(s) });
// 왼쪽 위만 파랗고 나머지는 투명하다. 문서의 보안 정책이 style 을 막지 않는지도 함께 본다
const icon = svg("아이콘.svg", `<svg ${NS} viewBox="0 0 24 12"><style>.a{fill:#026ef8}</style><rect class="a" width="12" height="6"/></svg>`);
const noSpace = svg("이름공간 없음.svg", `<svg width="10mm" height="20" ><rect width="100%" height="100%" style="fill:#ff0000"/></svg>`);
const broken = svg("깨짐.svg", `<svg ${NS}><rect></svg>`);
const remote = svg("바깥 그림.svg", `<svg ${NS} width="20" height="20"><image href="https://example.com/a.png" width="20" height="20"/></svg>`);

const pixel = async (file: string, x: number, y: number) => {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)];
};
const near = (a: number[], b: number[]) => assert.ok(a.every((v, i) => Math.abs(v - b[i]!) <= 6), `${a} != ${b}`);
async function get(page: Page, name: string) {
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name }).click()]);
  return { name: dl.suggestedFilename(), path: await dl.path() };
}
async function open(width = 1280) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 700, deviceScaleFactor: SHOTS ? 2 : 1, acceptDownloads: true });
  const page = await ctx.newPage();
  const problems: string[] = [];
  const posts: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("request", (r) => r.method() !== "GET" && posts.push(r.url()));
  await page.goto(`${t.origin}/tools/svg-image`);
  return { page, problems, posts };
}
const go = (page: Page) => page.getByRole("button", { name: "변환하기" }).click();
const status = (page: Page, text: string) => page.locator(".tool-status", { hasText: text }).waitFor();

it("SVG 를 PNG 와 JPG 로 바꾸고, 파일을 서버로 보내지 않는다", async () => {
  const { page, problems, posts } = await open();
  await page.locator("#tool-file").setInputFiles(icon);
  await page.getByRole("radio", { name: "4배" }).check();
  await go(page);
  await status(page, "1개를 바꿨습니다");
  const png = await get(page, "아이콘.png 받기");
  assert.equal(png.name, "아이콘.png");
  const m = await sharp(png.path).metadata();
  assert.deepEqual([m.format, m.width, m.height], ["png", 96, 48]);
  near(await pixel(png.path, 10, 10), [2, 110, 248, 255]);
  assert.equal((await pixel(png.path, 90, 40))[3], 0);

  // 옵션을 바꾸면 이전 결과는 사라지고 새로 만든다
  await page.getByRole("radio", { name: "JPG" }).check();
  await page.getByRole("radio", { name: "너비 지정" }).check();
  await page.getByLabel("너비", { exact: true }).fill("500");
  assert.equal(await page.getByRole("button", { name: "아이콘.png 받기" }).isVisible(), false);
  await go(page);
  await status(page, "1개를 바꿨습니다");
  const jpg = await get(page, "아이콘.jpg 받기");
  const j = await sharp(jpg.path).metadata();
  assert.deepEqual([j.format, j.width, j.height], ["jpeg", 500, 250]);
  near(await pixel(jpg.path, 490, 240), [255, 255, 255, 255]);

  await page.getByRole("radio", { name: "색 고르기" }).check();
  await page.getByLabel("배경색").fill("#00ff00");
  await go(page);
  await status(page, "1개를 바꿨습니다");
  near(await pixel((await get(page, "아이콘.jpg 받기")).path, 490, 240), [0, 255, 0, 255]);
  assert.deepEqual([problems, posts], [[], []]);
});

it("여러 파일을 끌어다 놓고, 안 되는 파일은 이유를 보여 주며, ZIP 으로 받는다", async () => {
  for (const width of [1280, 390]) {
    const { page, posts } = await open(width);
    const files = [icon, icon, noSpace, broken, remote, { name: "사진.txt", mimeType: "text/plain", buffer: Buffer.from("x") }];
    const data = await page.evaluateHandle((list) => {
      const g = globalThis as any;
      const d = new g.DataTransfer();
      for (const f of list) d.items.add(new File([f.text], f.name, { type: f.type }));
      return d;
    }, files.map((f) => ({ name: f.name, type: f.mimeType, text: f.buffer.toString() })));
    await page.locator(".tool-drop").dispatchEvent("drop", { dataTransfer: data });
    await go(page);
    await status(page, "4개를 바꿨고 1개는 바꾸지 못했습니다");
    await page.waitForFunction(() => {
      const g = globalThis as any;
      const { top, bottom } = g.document.querySelector(".tool-status").getBoundingClientRect();
      return top > 60 && bottom < g.innerHeight - 60;
    });
    const text = await page.locator(".tool-list").innerText();
    assert.match(text, /SVG로 읽을 수 없는 파일/);
    assert.match(text, /\.svg 파일만/);
    assert.match(text, /연결된 그림이나 글꼴은 빠졌을/);
    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(SHOTS, `tool-result-${width}.png`), fullPage: true });
    }
    assert.equal(await page.evaluate(() => (globalThis as any).document.documentElement.scrollWidth <= (globalThis as any).innerWidth), true);
    const zip = await get(page, "모두 받기 (ZIP)");
    const out = execFileSync("python3", ["-c", "import sys,zipfile,json;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(json.dumps(z.namelist()));z.extract(z.namelist()[2],sys.argv[2])", zip.path, t.dataDir], { encoding: "utf8" });
    assert.deepEqual(JSON.parse(out), ["아이콘.png", "아이콘 (2).png", "이름공간 없음.png", "바깥 그림.png"]);
    near(await pixel(path.join(t.dataDir, "이름공간 없음.png"), 5, 5), [255, 0, 0, 255]);
    assert.equal((await sharp(path.join(t.dataDir, "이름공간 없음.png")).metadata()).width, 38);
    await page.getByRole("button", { name: "목록 비우기" }).click();
    assert.equal(await page.locator(".tool-list li").count(), 0);
    assert.deepEqual(posts, []);
  }
});

it("서버를 거치는 도구도 같은 화면에서 쓴다", async () => {
  const { page, problems } = await open();
  await page.goto(`${t.origin}/tools/test-echo`);
  await page.locator("#tool-file").setInputFiles({ name: "메모.txt", mimeType: "text/plain", buffer: Buffer.from("안녕") });
  await go(page);
  await status(page, "1개를 바꿨습니다");
  const f = await get(page, "메모.log 받기");
  assert.deepEqual([f.name, fs.readFileSync(f.path, "utf8"), problems], ["메모.log", "안녕", []]);
});
