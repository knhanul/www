// 홈과 이야기 목록에 서비스의 실제 콘텐츠를 보여 준다. 처음에 넣었던 개발 소식은 내린다
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { sampleHistory, sampleQuestions, sampleSimilar, sampleStories, startFakeWeather } from "../dev/fake-weather.ts";
import { parseHighlights } from "../src/content/catalog.ts";
import { createWeather, readOnThisDay, readQuestions, readSimilar, readStories } from "../src/content/weather.ts";
import { seed } from "../src/seed.ts";
import { startTestApp } from "./support/harness.ts";

const weather = await startFakeWeather();
after(() => weather.close());
const t = await startTestApp({ env: { WEATHER_API_URL: weather.url } });
const guest = t.browser();
const block = (html: string) => /<h2>서비스에서 만나는 이야기<\/h2>[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
const NOON = Date.parse("2026-12-25T12:20:00+09:00");
const itemId = async (slug: string) => (await t.pool.query(`SELECT id FROM items WHERE slug = $1`, [slug])).rows[0].id as string;

describe("서비스 대표 콘텐츠", () => {
  it("홈과 이야기 목록에 날씨 이야기, Pops 묶음, 길담 스튜디오가 나온다", async () => {
    for (const p of ["/", "/stories"]) {
      // 홈은 첫 콘텐츠를 타일 보드에, 나머지를 아래 목록에 나누어 보여 준다
      const page = await guest.text(p);
      const html = p === "/" ? page : block(page);
      assert.match(html, /내일 아침, 이맘때보다 상당히 쌀쌀해요/, p);
      assert.match(html, /예보, \d{2}:\d{2} 기준/, p);
      assert.match(html, /서울의 지난 날씨[\s\S]*가장 더웠던 해는 2006년/, p);
      assert.match(html, /오늘과 닮은 날은 2012년 12월 19일/, p);
      assert.match(html, /예전보다 더워졌을까\?[\s\S]*1970~1979년 평균/, p);
      assert.match(html, /쉬었다가 다시 오르는 눌림목[\s\S]*투자 권유가 아닙니다/, p);
      assert.match(html, /href="https:\/\/inal\.nuni\.co\.kr\/\?tab=story&amp;stn=108"/, p);
      assert.match(html, /비 오는 날 창가에서/, p);
      assert.match(html, /href="https:\/\/maps\.nuni\.co\.kr\/"[\s\S]*새 코스 그리기/, p);
    }
    assert.equal(block(await guest.text("/stories?page=2")), "");
    assert.match(await guest.text("/services/pops"), /대표 콘텐츠[\s\S]*크리스마스/);
    assert.match(await guest.text("/search?q=Coldplay"), /누니 Pops/);
  });
  it("홈은 글보다 웹서비스 콘텐츠를 먼저 보여 준다", async () => {
    await t.pool.query(`INSERT INTO posts (slug, title, body, status, published_at) VALUES ('hello', '첫 글', 'x', 'published', now())`);
    const home = await guest.text("/");
    const at = ["<h2>오늘의 날씨와 시장", "<h2>서비스에서 만나는 이야기", "<h2>서비스</h2>", 'class="lead'].map((s) => home.indexOf(s));
    assert.ok(at.every((n, i) => n > (at[i - 1] ?? 0)), String(at));
    await t.pool.query(`DELETE FROM posts WHERE slug = 'hello'`);
  });
  it("날씨 서비스가 멈추면 날씨만 빠진다", async () => {
    weather.respond = (_q, r) => r.writeHead(500).end();
    t.ctx.weather = createWeather(weather.url);
    const html = block(await guest.text("/"));
    assert.doesNotMatch(html, /이야기가 있는 날씨/);
    assert.match(html, /누니 Pops/);
    weather.respond = null;
    t.ctx.weather = createWeather(weather.url);
  });
  it("운영자가 고치고, 틀린 주소는 받지 않는다", async () => {
    const admin = t.browser();
    await admin.login("admin");
    const id = await itemId("moa");
    const row = (await t.pool.query(`SELECT * FROM items WHERE id = $1`, [id])).rows[0];
    const save = (highlights: string, version: number) => admin.post(`/admin/items/${id}`, { version: String(version), name: row.name, slug: row.slug, tagline: row.tagline, public_url: row.public_url, highlights });
    assert.equal((await save("나쁜 줄 | 설명 | javascript:alert(1)", row.version)).status, 422);
    assert.equal((await save("<b>표</b> 만들기 | 설명 | https://moa.nuni.co.kr/x", row.version)).status, 303);
    assert.match(await guest.text("/"), /href="https:\/\/moa\.nuni\.co\.kr\/x"><img class="scene"[^>]*>\s*<div class="cap"><p class="label">누니 모아<\/p><h3>&lt;b&gt;표&lt;\/b&gt; 만들기/);
  });
});

describe("홈의 타일 보드", () => {
  const boardOf = async () => /<ul class="board">[\s\S]*?<\/ul>/.exec(await guest.text("/"))?.[0] ?? "";
  it("서비스마다 타일이 하나이고, 보드에 나온 콘텐츠는 아래에서 되풀이하지 않는다", async () => {
    const home = await guest.text("/");
    for (const s of ["장 초반 고가를 넘는 순간", "새 코스 그리기", "내일 아침, 이맘때보다"]) assert.equal(home.split(s).length - 1, 1, s);
    assert.match(await boardOf(), /투자 권유가 아닙니다/);
  });
  it("날씨를 받지 못해도 날씨 타일은 바로가기로 남는다", async () => {
    t.ctx.weather = createWeather(null);
    const html = await boardOf();
    assert.match(html, /class="tile pic big"><a href="\/services\/weather">/);
    assert.doesNotMatch(html, /class="temp"/);
    t.ctx.weather = createWeather(weather.url);
  });
  it("그림이 없는 새 서비스는 아이콘 타일로 나온다", async () => {
    await t.pool.query(`INSERT INTO items (kind, slug, name, tagline, highlights, public_url, status, sort) VALUES ('service', 'extra', '새 서비스', '소개', '첫 콘텐츠', 'https://extra.nuni.co.kr/', 'published', 99)`);
    assert.match(await boardOf(), /class="tile plain[^"]*"><a href="https:\/\/extra\.nuni\.co\.kr\/"><img class="item-icon"/);
    await t.pool.query(`DELETE FROM items WHERE slug = 'extra'`);
  });
});

describe("이미 운영 중인 자료", () => {
  it("스톡의 대표 콘텐츠는 비어 있을 때 한 번만 채운다", async () => {
    const reset = (text: string) => t.pool.query(`UPDATE items SET highlights = $1, version = 5 WHERE slug = 'stock'`, [text]);
    await reset("");
    await t.pool.query(`DELETE FROM seeds WHERE key = 'highlights:service:stock'`);
    await seed(t.pool);
    assert.match(await guest.text("/services/stock"), /그날의 평균 가격, VWAP/);
    await reset("");
    await seed(t.pool);
    assert.doesNotMatch(await guest.text("/services/stock"), /VWAP/);
    await reset("직접 적은 것");
    await t.pool.query(`DELETE FROM seeds WHERE key = 'highlights:service:stock'`);
    await seed(t.pool);
    assert.match(await guest.text("/services/stock"), /직접 적은 것/);
  });
  it("개발 소식을 한 번만 내리고, 고친 서비스는 덮어쓰지 않는다", async () => {
    await t.pool.query(`INSERT INTO posts (slug, title, body, status, published_at, seed_key) VALUES ('nuni-logo', '로고 공개', 'x', 'published', now(), 'news:logo'), ('mine', '직접 쓴 글', 'x', 'published', now(), NULL)`);
    await t.pool.query(`UPDATE items SET status = 'draft', highlights = '', public_url = '', version = 1 WHERE slug = 'gildam-studio'`);
    await t.pool.query(`UPDATE items SET status = 'draft', highlights = '', version = 2 WHERE slug = 'pops'`);
    await t.pool.query(`DELETE FROM seeds WHERE key LIKE 'retire:%' OR key LIKE 'open:%'`);
    await seed(t.pool);
    await guest.text("/stories/nuni-logo", 404);
    await guest.text("/stories/mine");
    assert.match(await guest.text("/services/gildam-studio"), /maps\.nuni\.co\.kr/);
    await guest.text("/services/pops", 404);
    // 운영자가 다시 공개하면 그대로 둔다
    await t.pool.query(`UPDATE posts SET status = 'published' WHERE slug = 'nuni-logo'`);
    await seed(t.pool);
    await guest.text("/stories/nuni-logo");
  });
});

describe("날씨 이야기 읽기", () => {
  it("오래됐거나 다른 지점이면 쓰지 않고, 이상한 항목은 뺀다", () => {
    const ok = sampleStories("108", "서울", NOON);
    assert.equal(readStories(ok, "108", NOON)?.length, 3);
    assert.equal(readStories(ok, "159", NOON), null);
    assert.equal(readStories(ok, "108", NOON + 4 * 3600_000), null);
    assert.equal(readStories({ ...ok, now: "2026-12-24 23:50" }, "108", Date.parse("2026-12-25T00:10:00+09:00")), null);
    assert.equal(readStories({ ...ok, stories: [{ title: 1, text: "x" }, { title: "a", text: "" }] }, "108", NOON)?.length, 0);
    assert.equal(readStories(null, "108", NOON), null);
    assert.equal(readOnThisDay(sampleHistory(), "108", NOON)?.[0]?.title, "12월 25일, 서울의 지난 날씨");
    assert.deepEqual(readOnThisDay({ ok: true, stories: [] }, "108", NOON), []);
    assert.equal(readOnThisDay({ ok: false }, "108", NOON), null);
  });
  it("닮은 날과 질문은 오늘 것, 자료가 있는 것만 쓴다", () => {
    const s = sampleSimilar("108", "서울", NOON);
    assert.match(readSimilar(s, "108", NOON)![0]!.text, /0시부터 11시까지/);
    assert.deepEqual(readSimilar({ ...s, ok: false, top: [] }, "108", NOON), []);
    assert.equal(readSimilar(s, "159", NOON), null);
    assert.equal(readSimilar(s, "108", NOON + 24 * 3600_000), null);
    const q = readQuestions(sampleQuestions("108"), "108")!;
    assert.deepEqual(q.map((x) => x.title), ["예전보다 더워졌을까?", "여름 폭염일은 늘었을까?", "일교차가 커졌을까?"]);
    assert.match(q[1]!.text, /1990~1999년/);
    assert.equal(readQuestions(sampleQuestions("108"), "159"), null);
  });
  it("대표 콘텐츠 줄", () => {
    const { list, bad } = parseHighlights("가 | 나\n\n다 | 라 | http://x\n| 제목 없음", "https://s/");
    assert.equal(list[0]!.href, "https://s/");
    assert.equal(bad.length, 2);
  });
});
