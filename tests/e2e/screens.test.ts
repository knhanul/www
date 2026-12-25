// 실제 브라우저로 화면을 연다: 네 가지 너비에서 가로 넘침·콘솔 오류·이미지·키보드 이동, 그리고 운영자의 작업 흐름.
// SHOTS=폴더 를 주면 화면을 저장한다.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import { chromium, type BrowserContext, type Page } from "playwright";
import { demoSeed } from "../../dev/demo-seed.ts";
import { startFakeDiskAgent } from "../../dev/fake-disk-agent.ts";
import { startFakeWeather } from "../../dev/fake-weather.ts";
import { moaSender } from "../../dev/moa-sender.ts";
import { sampleMemo } from "../../dev/sample-memo.ts";
import { issueKey } from "../../src/content/moa.ts";
import { USERS } from "../../dev/fake-nuni-id.ts";
import { startTestApp } from "../support/harness.ts";

const SHOTS = process.env.SHOTS;
const weather = await startFakeWeather();
after(() => weather.close());
const disk = await startFakeDiskAgent();
after(() => disk.close());
const t = await startTestApp({ env: { WEATHER_API_URL: weather.url, DISK_AGENT_SOCKET: disk.socket } });
await demoSeed(t.pool, t.ctx.storage);
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
after(() => browser.close());
const id = async (table: string, slug: string) => (await t.pool.query(`SELECT id FROM ${table} WHERE slug = $1`, [slug])).rows[0].id as string;

// 모아에서 온 글 둘: 하나는 공개, 하나는 파일을 다 받지 못한 초안
{
  const b = t.browser();
  await b.login("writer");
  const sender = moaSender(t.origin, await issueKey(t.pool, (await t.pool.query(`SELECT id FROM users WHERE nickname = '글쓴이'`)).rows[0].id));
  const memo = await sampleMemo();
  await sender.publish(memo, "screen-done", { tags: ["날씨"], cover: memo.files[0]!.id });
  await t.pool.query(`UPDATE posts SET status = 'published', slug = 'from-moa', published_at = now() - interval '30 days' WHERE title = $1`, [memo.title]);
  const half = await sampleMemo("파일을 기다리는 글");
  const { body } = await sender.start(half, "screen-half");
  await sender.sendFile(body.id, half.files[0]!);
  await sender.sendFile(body.id, half.files[1]!, Buffer.from("broken"));
  await t.pool.query(`UPDATE posts SET slug = 'waiting-files' WHERE title = $1`, [half.title]);
}

const contribution = async (title: string) => (await t.pool.query(`SELECT id FROM contributions WHERE title LIKE $1`, [`${title}%`])).rows[0].id as string;
const PUBLIC: Record<string, string> = {
  home: "/", stories: "/stories", story: "/stories/play-music-all-day", "story-series": "/stories/skip-header-footer", "story-long": "/stories/long-title-sample",
  "story-moa": "/stories/from-moa", series: "/series/pdf", search: "/search?q=PDF", services: "/services", service: "/services/weather", downloads: "/downloads", download: "/downloads/nunu-player", "download-file": "/downloads/pdf-compare",
  together: "/together", "together-question": `/together/${await contribution("스캔한")}`, "together-story": `/together/${await contribution("작은 카페")}`, "not-found": "/none",
};
const reported = (await t.pool.query(`SELECT comment_id FROM reports LIMIT 1`)).rows[0].comment_id as string;
const MEMBER: Record<string, string> = {
  "member-story": "/stories/play-music-all-day", "member-new": "/together/new?kind=bug&item=nunu-player", "member-returned": `/together/${await contribution("지난주와")}`,
  "member-edit": `/together/${await contribution("스캔한")}/edit`, "member-report": `/report?kind=comment&id=${reported}`, "member-me": "/me",
};
await t.ctx.monitor.check();
const sampleProject = (await t.pool.query(`SELECT id FROM projects WHERE service = 'sample-app'`)).rows[0].id as number;
const ADMIN: Record<string, string> = {
  "admin-home": "/admin", "admin-posts": "/admin/posts", "admin-post": `/admin/posts/${await id("posts", "play-music-all-day")}`, "admin-preview": `/admin/posts/${await id("posts", "draft-sample")}/preview`,
  "admin-community": "/admin/community", "admin-community-all": "/admin/community?view=all", "admin-community-post": `/admin/community/${await contribution("예약 시간이")}`,
  "admin-series": "/admin/series", "admin-blocks": "/admin/home", "admin-services": "/admin/services", "admin-service": `/admin/items/${await id("items", "pops")}`,
  "admin-download": `/admin/items/${await id("items", "pdf-compare")}`, "admin-users": "/admin/users",
  "admin-moa": "/admin/moa", "admin-moa-post": `/admin/posts/${await id("posts", "waiting-files")}`, "admin-moa-preview": `/admin/posts/${await id("posts", "waiting-files")}/preview`,
  "admin-links": "/admin/links", "admin-link-new": "/admin/links/new", "admin-projects": "/admin/projects", "admin-project": `/admin/projects/${sampleProject}`, "admin-project-edit": `/admin/projects/${sampleProject}/edit`, "admin-server": "/admin/server",
  "admin-ai": "/admin/ai", "admin-ai-account": "/admin/ai/accounts/1", "admin-ai-task": "/admin/ai/tasks/1", "admin-openclaw": "/admin/openclaw", "admin-openclaw-page": "/admin/openclaw/1", "admin-openclaw-service": "/admin/openclaw/2",
  "admin-openclaw-new": "/admin/openclaw/new", "admin-openclaw-command": "/admin/openclaw/1/command?action=cron.run&target=job-weekly",
  "admin-disk": "/admin/disk", "admin-disk-preview": "/admin/disk/preview/docker-images", "admin-disk-run": "/admin/disk/runs/20261220-050000-ab12",
};

function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && !/404 \(Not Found\)/.test(m.text()) && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}
async function login(ctx: BrowserContext, who: keyof typeof USERS) {
  t.id.autoUser = USERS[who]!;
  const p = await ctx.newPage();
  await p.goto(`${t.origin}/auth/nuni/login`);
  await p.close();
}
async function check(page: Page, name: string, url: string, width: number) {
  await page.goto(t.origin + url, { waitUntil: "networkidle" });
  // 화면 밖 이미지까지 불러오게 끝까지 내린다
  await page.evaluate(async () => {
    const g = globalThis as any;
    for (const img of g.document.images) img.loading = "eager";
    await Promise.all([...g.document.images].filter((i: any) => i.src && !i.hidden).map((i: any) => i.decode().catch(() => {})));
  });
  const r = await page.evaluate(() => {
    const d = (globalThis as any).document;
    return {
      over: d.documentElement.scrollWidth - d.documentElement.clientWidth,
      broken: [...d.images].filter((i: any) => i.getAttribute("src") && !i.hidden && !i.naturalWidth).map((i: any) => i.src),
      noAlt: [...d.images].filter((i: any) => !i.hasAttribute("alt")).length,
      h1: d.querySelectorAll("h1").length,
    };
  });
  // 다 받지 못한 초안의 미리보기에는 아직 오지 않은 이미지 자리가 하나 있다
  if (name === "admin-moa-preview") assert.equal(r.broken.splice(0).length, 1);
  assert.deepEqual(r, { over: 0, broken: [], noAlt: 0, h1: 1 }, `${name} ${width}px`);
  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: true });
  }
}

describe("화면", { concurrency: 4 }, () => {
  for (const width of [360, 390, 768, 1440]) {
    it(`${width}px: 공개 화면과 관리 화면`, async () => {
      const ctx = await browser.newContext({ viewport: { width, height: width < 768 ? 800 : 900 }, isMobile: width < 768, hasTouch: width < 768, deviceScaleFactor: SHOTS ? 2 : 1 });
      const page = await ctx.newPage();
      const errors = watch(page);
      for (const [name, url] of Object.entries(PUBLIC)) await check(page, name, url, width);
      await login(ctx, "member");
      for (const [name, url] of Object.entries(MEMBER)) await check(page, name, url, width);
      await ctx.clearCookies();
      await login(ctx, "admin");
      for (const [name, url] of Object.entries(ADMIN)) await check(page, name, url, width);
      assert.deepEqual(errors, []);
      await ctx.close();
    });
  }
  it("모바일 메뉴와 키보드로 이동한다", async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(t.origin);
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => (globalThis as any).document.activeElement.textContent), "본문 바로가기");
    const menu = page.getByLabel("메뉴", { exact: true });
    await menu.focus();
    await page.keyboard.press("Enter");
    const link = page.getByRole("navigation", { name: "모바일 메뉴" }).getByRole("link", { name: "다운로드" });
    await link.waitFor();
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "menu-390.png") });
    await page.keyboard.press("Escape");
    await link.waitFor({ state: "hidden" });
    await menu.click();
    await link.click();
    await page.waitForURL("**/downloads");
    const dock = page.getByRole("navigation", { name: "아래쪽 메뉴" });
    assert.equal(await dock.locator("[aria-current]").textContent(), "다운로드");
    await dock.getByRole("link", { name: "이야기" }).click();
    await page.waitForURL("**/stories");
    // 끝까지 내려도 바닥글이 메뉴에 가리지 않는다
    await page.evaluate(() => (globalThis as any).scrollTo(0, 1e6));
    const [foot, bar] = [await page.locator(".foot-in").boundingBox(), await dock.boundingBox()];
    assert.ok(foot!.y + foot!.height <= bar!.y + 1, JSON.stringify([foot, bar]));
    await ctx.close();
  });
});

describe("운영자 작업 흐름", () => {
  it("글을 쓰고 이미지를 올려 미리 본 뒤 공개하고, 새로고침해도 남는다", async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await login(ctx, "admin");
    const page = await ctx.newPage();
    const errors = watch(page);
    page.on("dialog", (d) => void d.accept());
    await page.goto(`${t.origin}/admin/posts/new`);
    await page.getByLabel("제목", { exact: true }).fill("브라우저로 쓴 글");
    await page.getByLabel("본문", { exact: true }).fill("첫 문단입니다.");
    const image = path.join(import.meta.dirname, "../../dev/samples/weather-gaps.webp");
    await page.locator("[data-editor] input[type=file]").setInputFiles(image);
    await page.waitForFunction(() => (globalThis as any).document.querySelector("textarea[name=body]").value.includes("/media/"));
    await page.locator("[data-picker] input[type=file]").setInputFiles(image);
    await page.locator("[data-picker] img:not([hidden])").waitFor();
    await page.getByRole("button", { name: "저장하고 미리보기" }).click();
    await page.waitForURL("**/preview");
    assert.equal(await page.locator(".prose img").count(), 1);
    await page.getByRole("button", { name: "지금 공개" }).click();
    await page.waitForURL("**/admin/posts");
    const guest = await (await browser.newContext()).newPage();
    await guest.goto(t.origin);
    await guest.getByRole("link", { name: /브라우저로 쓴 글/ }).click();
    await guest.reload();
    assert.equal(await guest.locator("h1").textContent(), "브라우저로 쓴 글");
    assert.ok(await guest.locator(".prose img").evaluate((i: any) => i.decode().then(() => i.naturalWidth > 0)));
    assert.deepEqual(errors, []);
    await ctx.close();
  });
  it("새 버전을 올려 검토하고 공개한 뒤 방문자가 받는다", async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
    await login(ctx, "brand");
    const page = await ctx.newPage();
    page.on("dialog", (d) => void d.accept());
    await page.goto(`${t.origin}/admin/items/${await id("items", "nuni-studio")}`);
    await page.getByText("파일 없이 버전만 만들기").click();
    await page.locator("#releases input[name=version]").fill("9.9.9");
    await page.getByRole("button", { name: "초안 만들기" }).click();
    await page.locator("input[name=file]").setInputFiles({ name: "test-only.exe", mimeType: "application/octet-stream", buffer: Buffer.from("MZ test only") });
    await page.getByRole("button", { name: "올리기" }).click();
    await page.getByRole("link", { name: "test-only.exe" }).waitFor();
    await page.getByRole("button", { name: "검토 요청" }).click();
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "admin-release-1280.png"), fullPage: true });
    await page.getByRole("button", { name: "검증하고 공개" }).click();
    await page.getByRole("button", { name: "배포 중지" }).waitFor();
    const guest = await (await browser.newContext()).newPage();
    await guest.goto(`${t.origin}/downloads/nuni-studio`);
    const [dl] = await Promise.all([guest.waitForEvent("download"), guest.getByRole("link", { name: "test-only.exe 받기" }).click()]);
    assert.equal(fs.readFileSync(await dl.path(), "utf8"), "MZ test only");
    await ctx.close();
  });
  it("관리 링크를 넣고 순서를 바꾸고, 프로젝트의 작업을 끝낸다", async () => {
    for (const width of [1280, 390]) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 } });
      await login(ctx, "admin");
      const page = await ctx.newPage();
      const errors = watch(page);
      page.on("dialog", (d) => void d.accept());
      await page.goto(`${t.origin}/admin/links/new`);
      await page.getByLabel("이름", { exact: true }).fill(`새 링크 ${width}`);
      await page.getByLabel(/^주소/).fill(`https://new.example.com/${width}`);
      await page.getByLabel("분류", { exact: true }).fill("서버");
      await page.getByRole("button", { name: "저장" }).click();
      const names = () => page.locator("section", { has: page.getByRole("heading", { name: "서버", exact: true }) }).locator("li > div > a").allTextContents();
      const before = await names();
      assert.equal(before.at(-1), `새 링크 ${width}`);
      await page.locator("li", { hasText: `새 링크 ${width}` }).getByRole("button", { name: "위로" }).click();
      await page.getByRole("button", { name: "순서 저장" }).click();
      await page.waitForLoadState();
      assert.equal((await names()).at(-2), `새 링크 ${width}`);
      await page.getByRole("button", { name: `새 링크 ${width} 즐겨찾기` }).click();
      await page.locator("section", { has: page.getByRole("heading", { name: "즐겨찾기" }) }).getByText(`새 링크 ${width}`).waitFor();
      await page.goto(`${t.origin}/admin/projects/${sampleProject}`);
      await page.getByLabel("새 작업").fill(`브라우저 작업 ${width}`);
      await page.locator("#tasks").getByRole("button", { name: "추가" }).click();
      await page.locator("li", { hasText: `브라우저 작업 ${width}` }).getByRole("button", { name: "완료" }).click();
      await page.getByText(/끝낸 작업/).click();
      await page.locator("details li", { hasText: `브라우저 작업 ${width}` }).getByRole("button", { name: "되돌리기" }).waitFor();
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  });
  it("설치 파일 여러 개를 끌어다 놓으면 버전별 초안으로 묶인다", async () => {
    for (const [width, slug] of [[1280, "nunu-player"], [390, "pdf-compare"]] as [number, string][]) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
      await login(ctx, "brand");
      const page = await ctx.newPage();
      const errors = watch(page);
      page.on("dialog", (d) => void d.accept());
      await page.goto(`${t.origin}/admin/items/${await id("items", slug)}`);
      const data = await page.evaluateHandle(() => {
        const g = globalThis as any;
        const dt = new g.DataTransfer();
        for (const [name, body] of [["sample-setup-1.4.0.exe", "MZ a"], ["sample-1.4.0-portable.zip", "PK\x03\x04b"], ["sample-final.exe", "MZ c"], ["readme.txt", "x"]]) dt.items.add(new g.File([body], name));
        return dt;
      });
      await page.dispatchEvent("[data-drop]", "drop", { dataTransfer: data });
      await page.getByLabel("sample-final.exe 버전").waitFor();
      assert.equal(await page.getByLabel("sample-setup-1.4.0.exe 버전").inputValue(), "1.4.0");
      assert.equal(await page.getByLabel("readme.txt 버전").count(), 0);
      assert.equal(await page.evaluate(() => (globalThis as any).document.documentElement.scrollWidth - (globalThis as any).innerWidth), 0);
      if (SHOTS) await page.locator("#releases").screenshot({ path: path.join(SHOTS, `admin-drop-${width}.png`) });
      await page.getByRole("button", { name: "초안으로 올리기" }).click();
      await page.getByText("버전을 적어 주세요.", { exact: true }).waitFor();
      await page.getByLabel("sample-final.exe 버전").fill("1.4.0");
      await page.getByRole("button", { name: "초안으로 올리기" }).click();
      await page.waitForURL("**/admin/releases/**");
      assert.equal(await page.locator(".hash").count(), 3);
      await page.locator("li", { hasText: "sample-1.4.0-portable.zip" }).getByRole("button", { name: "대표로" }).click();
      await page.locator("li", { hasText: "sample-1.4.0-portable.zip" }).getByText("대표", { exact: true }).waitFor();
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `admin-release-files-${width}.png`), fullPage: true });
      await page.getByRole("button", { name: "검토 요청" }).click();
      await page.getByRole("button", { name: "검증하고 공개" }).click();
      await page.getByRole("button", { name: "배포 중지" }).waitFor();
      await page.goto(`${t.origin}/downloads/${slug}`);
      assert.equal(await page.locator("#get .btn.primary").textContent(), "sample-1.4.0-portable.zip 받기");
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `download-versions-${width}.png`), fullPage: true });
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  });
  it("홈 순서를 바꾸고 로그아웃한다", async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await login(ctx, "admin");
    const page = await ctx.newPage();
    await page.goto(`${t.origin}/admin/home`);
    const row = page.locator("[data-sortable] li", { hasText: "다운로드" });
    await row.getByLabel("위로").click();
    await row.getByLabel("위로").click();
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await page.goto(t.origin);
    const heads = await page.locator(".block-head h2").allTextContents();
    assert.ok(heads.indexOf("다운로드") < heads.indexOf("서비스"), heads.join());
    await page.locator(".account summary").click();
    await page.getByRole("button", { name: "로그아웃" }).click();
    await page.getByRole("link", { name: "로그인" }).waitFor();
    assert.equal(page.url(), `${t.origin}/`);
    await ctx.close();
  });
});

describe("회원 작업 흐름", () => {
  it("이미지를 넣어 오류를 알리고, 운영자가 승인하면 다른 사람이 보고 댓글을 남긴다", async () => {
    const mobile = { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true };
    const [memberCtx, adminCtx, otherCtx] = await Promise.all([browser.newContext(mobile), browser.newContext({ viewport: { width: 1280, height: 900 } }), browser.newContext(mobile)]);
    await login(memberCtx, "member");
    const page = await memberCtx.newPage();
    const errors = watch(page);
    page.on("dialog", (d) => void d.accept());
    await page.goto(`${t.origin}/downloads/nunu-player`);
    await page.getByRole("link", { name: "오류 알리기" }).click();
    assert.equal(await page.getByLabel("종류").inputValue(), "bug");
    assert.equal(await page.getByLabel(/서비스나 프로그램/).locator("option:checked").textContent(), "nunu player");
    await page.getByText("무엇을 했을 때").waitFor();
    await page.getByLabel("종류").selectOption("idea");
    await page.getByText("지금 불편한 점과").waitFor();
    await page.getByLabel("종류").selectOption("bug");
    await page.getByLabel("제목").fill("브라우저로 보낸 오류");
    await page.getByLabel("본문", { exact: true }).fill("목록이 비어 보입니다.");
    await page.locator("[data-editor] input[type=file]").setInputFiles(path.join(import.meta.dirname, "../../dev/samples/weather-gaps.webp"));
    await page.waitForFunction(() => (globalThis as any).document.querySelector("textarea[name=body]").value.includes("/media/"));
    await page.getByRole("button", { name: "보내기" }).click();
    await page.getByText("운영자가 확인하고 있습니다").waitFor();
    const url = page.url();
    assert.ok(await page.locator(".prose img").evaluate((i: any) => i.decode().then(() => i.naturalWidth > 0)));

    const other = await otherCtx.newPage();
    assert.equal((await other.goto(url))!.status(), 404);

    await login(adminCtx, "admin");
    const admin = await adminCtx.newPage();
    admin.on("dialog", (d) => void d.accept());
    await admin.goto(`${t.origin}/admin`);
    await admin.getByRole("link", { name: "검토할 글" }).click();
    await admin.getByRole("link", { name: "브라우저로 보낸 오류" }).click();
    await admin.getByLabel(/^답변/).fill("다음 버전에서 고치겠습니다.");
    await admin.getByRole("button", { name: "승인하고 공개" }).click();
    await admin.waitForURL("**/admin/community");

    assert.equal((await other.goto(url))!.status(), 200);
    await other.getByText("다음 버전에서 고치겠습니다.").waitFor();
    t.id.autoUser = USERS.member2!;
    await other.locator(".comments").getByRole("link", { name: "로그인" }).click();
    await other.getByLabel(/댓글 쓰기/).fill("저도 같은 증상이 있어요.");
    await other.getByRole("button", { name: "남기기" }).click();
    await other.locator(".comments li", { hasText: "저도 같은 증상" }).getByText("검토 중").waitFor();

    await admin.goto(`${t.origin}/admin/community`);
    await admin.locator("#comments li", { hasText: "저도 같은 증상" }).getByRole("button", { name: "승인" }).click();
    await page.goto(url);
    await page.getByText("저도 같은 증상이 있어요.").waitFor();
    assert.deepEqual(errors, []);
    await Promise.all([memberCtx.close(), adminCtx.close(), otherCtx.close()]);
  });
});
