// 실제 브라우저에서 주소를 넣어 음원을 받는다. MeTube 는 대역이다. SHOTS=폴더 를 주면 화면을 저장한다.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, it } from "node:test";
import { chromium } from "playwright";
import { startFakeMetube, tone } from "../../dev/fake-metube.ts";
import { startTestApp } from "../support/harness.ts";

const SHOTS = process.env.SHOTS;
const mt = await startFakeMetube({ stepMs: 1200 });
after(() => mt.close());
mt.videos = { privateeeee: { addError: "ERROR: Private video" }, bbbbbbbbbb2: { title: "여름밤 기타 연주 모음" } };
const t = await startTestApp({ env: { METUBE_URL: mt.origin } });
const browser = await chromium.launch({ env: { ...process.env, LC_ALL: "C.UTF-8" } as Record<string, string>, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
after(() => browser.close());

for (const width of [1280, 390])
  it(`주소를 넣고 음원을 받는다 (${width})`, async () => {
    const b = t.browser();
    await b.login("brand");
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 700, deviceScaleFactor: SHOTS ? 2 : 1, acceptDownloads: true });
    await ctx.addCookies([...b.jar].map(([name, value]) => ({ name, value, url: t.origin })));
    const page = await ctx.newPage();
    const problems: string[] = [];
    page.on("pageerror", (e) => problems.push(String(e)));
    const shot = async (name: string) => {
      if (!SHOTS) return;
      fs.mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(SHOTS, `youtube-${name}-${width}.png`), fullPage: true });
    };
    const go = page.getByRole("button", { name: "음원 추출하기" });
    await page.goto(`${t.origin}/tools/youtube-audio`);
    assert.equal(await go.isDisabled(), true);
    await page.getByRole("radio", { name: "M4A" }).check();
    assert.equal(await page.getByRole("radio", { name: "320kbps" }).isVisible(), false);
    await page.getByRole("radio", { name: "MP3" }).check();
    await shot("start");
    await page.getByLabel("유튜브 영상 주소").fill("https://youtu.be/bbbbbbbbbb1\nhttps://www.youtube.com/watch?v=bbbbbbbbbb2\nhttps://youtu.be/privateeeee\nhttps://example.com/x");
    await go.click();
    await page.locator(".tool-status", { hasText: "41%" }).waitFor({ timeout: 20_000 });
    await shot("working");
    await page.locator(".tool-status", { hasText: "2개를 추출했고 2개는 추출하지 못했습니다" }).waitFor({ timeout: 20_000 });
    const text = await page.locator(".tool-list").innerText();
    for (const re of [/봄날의 산책 _ 피아노 연주/, /비공개 영상입니다/, /유튜브 영상 주소가 아닙니다/]) assert.match(text, re);
    await shot("done");
    const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "여름밤 기타 연주 모음.mp3 받기" }).click()]);
    assert.equal(dl.suggestedFilename(), "여름밤 기타 연주 모음.mp3");
    assert.deepEqual(fs.readFileSync(await dl.path()), tone());
    assert.equal(await page.evaluate(() => (globalThis as any).document.documentElement.scrollWidth <= (globalThis as any).innerWidth), true);
    assert.equal(mt.files.size, 0);

    // 만드는 중에 화면을 떠나면 서버의 작업도 멈춘다
    mt.hold = true;
    await page.getByLabel("유튜브 영상 주소").fill("https://youtu.be/bbbbbbbbbb3");
    await page.getByRole("button", { name: "목록 비우기" }).click();
    await go.click();
    await page.locator(".tool-status", { hasText: "음원 만들기" }).waitFor({ timeout: 20_000 });
    assert.equal(mt.queue.size, 1);
    await page.goto(`${t.origin}/tools`);
    for (let i = 0; i < 100 && mt.queue.size; i++) await new Promise((ok) => setTimeout(ok, 20));
    assert.equal(mt.queue.size, 0);
    mt.hold = false;
    assert.deepEqual(problems, []);
    await ctx.close();
  });
