// 실제 브라우저에서 스캔 여러 개를 한꺼번에 올려 사진만 잘라내고, 받은 파일의 크기와 방향을 확인한다. SHOTS=폴더 를 주면 화면을 저장한다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, it } from "node:test";
import { chromium } from "playwright";
import sharp from "sharp";
import { startTestApp } from "../support/harness.ts";
import { landscape, pdf, scan } from "../support/scan.ts";

const SHOTS = process.env.SHOTS;
const t = await startTestApp();
const browser = await chromium.launch({ env: { ...process.env, LC_ALL: "C.UTF-8" } as Record<string, string>, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
after(() => browser.close());

const photo = await landscape(900, 600);
const tall = await landscape(500, 700, ["#c96f4a", "#f0c38e"], "#5b4632");
const A4 = { width: 1654, height: 2339 };
const jpeg = async (...a: Parameters<typeof scan>) => (await scan(a[0], { ...A4, ...a[1] })).jpeg({ quality: 88 }).toBuffer();
const one = await jpeg([{ image: photo, x: 780, y: 900, w: 1000, h: 667, angle: 3.4 }]);
const three = await jpeg([
  { image: photo, x: 430, y: 450, w: 640, h: 427, angle: -4 },
  { image: tall, x: 1180, y: 520, w: 520, h: 728, angle: 2 },
  { image: photo, x: 700, y: 1600, w: 900, h: 600, angle: 1.2, frame: 30 },
]);
const blank = await jpeg([]);
const files = [
  { name: "스캔 1.jpg", mimeType: "image/jpeg", buffer: one },
  { name: "앨범.pdf", mimeType: "application/pdf", buffer: pdf([three, blank, one].map((j) => ({ jpeg: j, ...A4 }))) },
  { name: "빈 용지.jpg", mimeType: "image/jpeg", buffer: blank },
  { name: "깨짐.pdf", mimeType: "application/pdf", buffer: Buffer.from("not a pdf") },
];
const close = (a: number, b: number, tol = 8) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);

for (const width of [1280, 390])
  it(`스캔을 한꺼번에 올려 사진만 잘라낸다 (${width}px)`, async () => {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 700, deviceScaleFactor: SHOTS ? 2 : 1, acceptDownloads: true });
    const page = await ctx.newPage();
    const problems: string[] = [];
    const posts: string[] = [];
    page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
    page.on("pageerror", (e) => problems.push(String(e)));
    page.on("request", (r) => r.method() !== "GET" && posts.push(r.url()));
    const get = async (name: string) => {
      const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name, exact: true }).click()]);
      return { name: dl.suggestedFilename(), path: await dl.path() };
    };
    await page.goto(`${t.origin}/tools/photo-crop`);
    await page.locator("#tool-file").setInputFiles(files);
    await page.getByRole("button", { name: "변환하기" }).click();
    await page.locator(".tool-status", { hasText: "2개를 바꿨고 2개는 바꾸지 못했습니다" }).waitFor({ timeout: 60_000 });
    const text = await page.locator(".tool-list").innerText();
    assert.match(text, /2쪽에서는 사진을 찾지 못했습니다/);
    assert.match(text, /사진을 찾지 못했습니다\. 여백 없이/);
    assert.match(text, /PDF로 읽을 수 없는 파일/);
    assert.match(await page.locator(".tool-status").innerText(), /모두 5개/);
    assert.equal(await page.evaluate(() => (globalThis as any).document.documentElement.scrollWidth <= (globalThis as any).innerWidth), true);
    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(SHOTS, `photo-crop-${width}.png`), fullPage: true });
    }

    // 원본 해상도로 잘리고, 네 모서리까지 사진이며, 위가 하늘이고 아래가 물이다
    const jpg = await get("스캔 1.jpg 받기");
    const { data, info } = await sharp(jpg.path).raw().toBuffer({ resolveWithObject: true });
    close(info.width, 1000);
    close(info.height, 667);
    const px = (x: number, y: number) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
    for (const [x, y] of [[1, 1], [info.width - 2, 1]] as const) assert.ok(px(x, y)[2]! - px(x, y)[0]! > 40, `${px(x, y)}`);
    for (const [x, y] of [[1, info.height - 2], [info.width - 2, info.height - 2]] as const) assert.ok(px(x, y)[0]! < 90, `${px(x, y)}`);

    // PDF 는 쪽을 이어 번호를 붙인다. 그림의 해상도를 그대로 쓴다
    const sizes = [[640, 427], [520, 728], [840, 540], [1000, 667]];
    const zip = await get("모두 받기 (ZIP)");
    const dir = fs.mkdtempSync(path.join(t.dataDir, "zip-"));
    const names = JSON.parse(execFileSync("python3", ["-c", "import sys,zipfile,json;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(json.dumps(z.namelist()));z.extractall(sys.argv[2])", zip.path, dir], { encoding: "utf8" }));
    assert.deepEqual(names, ["스캔 1.jpg", "앨범-1.jpg", "앨범-2.jpg", "앨범-3.jpg", "앨범-4.jpg"]);
    for (const [i, [w, h]] of sizes.entries()) {
      const m = await sharp(path.join(dir, `앨범-${i + 1}.jpg`)).metadata();
      close(m.width, w!);
      close(m.height, h!);
    }

    // 잘못 찾은 결과는 하나씩 뺀다. 마지막 결과를 빼면 파일도 목록에서 빠진다
    await page.getByRole("button", { name: "앨범-2.jpg 빼기" }).click();
    assert.equal(await page.locator(".tool-many li").count(), 4);
    await page.getByRole("button", { name: "스캔 1.jpg 빼기" }).last().click();
    assert.equal(await page.locator(".tool-list > li").count(), 3);

    // 옵션을 바꾸면 새로 만든다
    await page.getByRole("radio", { name: "PNG" }).check();
    await page.getByRole("radio", { name: "남기기" }).check();
    await page.getByRole("button", { name: "변환하기" }).click();
    await page.locator(".tool-status", { hasText: "1개를 바꿨고" }).waitFor({ timeout: 60_000 });
    const png = await sharp((await get("앨범-3.png 받기")).path).metadata();
    assert.equal(png.format, "png");
    close(png.width, 900, 14);
    assert.deepEqual([problems, posts], [[], []]);
    await ctx.close();
  });
