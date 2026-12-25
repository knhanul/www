// 02단계: 글쓰기, 공개·예약·취소, 검색, 시리즈, 홈 편집
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import sharp from "sharp";
import { seed } from "../src/seed.ts";
import { toKstInput } from "../src/lib/text.ts";
import { startTestApp, type Browser } from "./support/harness.ts";

const t = await startTestApp();
const [admin, writer, writer2, guest] = [t.browser(), t.browser(), t.browser(), t.browser()];
await admin.login("admin");
await writer.login("writer");
await writer2.login("writer2");

const png = await sharp({ create: { width: 1200, height: 800, channels: 3, background: "#026ef8" } }).png().toBuffer();
async function image(b: Browser): Promise<string> {
  const r = await b.upload("/admin/images?name=a.png", png, "image/png");
  assert.equal(r.status, 200);
  return ((await r.json()) as { id: string }).id;
}
async function write(b: Browser, form: Record<string, string | string[]>): Promise<string> {
  const r = await b.post("/admin/posts/new", { body: "본문입니다.", ...form });
  assert.equal(r.status, 303, await r.text());
  return /posts\/([0-9a-f-]{36})/.exec(r.headers.get("location")!)![1]!;
}
const version = async (id: string) => String((await t.pool.query(`SELECT version FROM posts WHERE id = $1`, [id])).rows[0].version);
const publish = (id: string, form = {}) => admin.post(`/admin/posts/${id}/publish`, form);

/** 비공개 글이 새어 나갈 수 있는 모든 곳에 그 글이 없는지 확인한다 */
async function hiddenEverywhere(slug: string, title: string) {
  await guest.text(`/stories/${slug}`, 404);
  for (const p of ["/", "/stories", "/stories?category=making", "/stories?tag=비밀", `/search?q=${encodeURIComponent(title)}`, "/series", "/services/weather", "/sitemap.xml", "/rss.xml"]) {
    // 검색어는 입력칸과 제목에 되풀이되므로 글 주소로 확인한다
    assert.ok(!(await guest.text(p)).includes(slug), `${p} 에 노출됨`);
  }
}

describe("글 공개", () => {
  it("초안 → 공개 → 비공개가 모든 화면과 이미지에 반영된다", async () => {
    const cover = await image(admin);
    const inline = await image(admin);
    const item = (await t.pool.query(`SELECT id FROM items WHERE slug = 'weather'`)).rows[0].id;
    const category = String((await t.pool.query(`SELECT id FROM categories WHERE slug = 'making'`)).rows[0].id);
    const id = await write(admin, { title: "숨은 글 하나", slug: "hidden-one", tags: "비밀, #날씨", cover_id: cover, category_id: category, item_ids: item, body: `첫 문단\n\n![그림](/media/${inline})` });
    await hiddenEverywhere("hidden-one", "숨은 글 하나");
    for (const m of [cover, inline]) assert.equal((await guest.req(`/media/${m}`)).status, 404);
    assert.match(await admin.text(`/admin/posts/${id}/preview`), /첫 문단/);

    assert.equal((await publish(id)).status, 303);
    const html = await guest.text("/stories/hidden-one");
    assert.match(html, /property="og:image" content="http[^"]+\/media\/[^"]+\/og\.jpg"/);
    assert.match(html, /application\/ld\+json/);
    assert.match(html, /이야기가 있는 날씨/);
    assert.match(await guest.text("/services/weather"), /hidden-one/);
    for (const p of ["/", "/stories", "/stories?tag=비밀", "/search?q=숨은", "/sitemap.xml", "/rss.xml"]) assert.ok((await guest.text(p)).includes("hidden-one"), p);
    const img = await guest.req(`/media/${cover}`);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get("cache-control"), "no-cache");
    assert.equal((await guest.req(`/media/${cover}/og.jpg`)).headers.get("content-type"), "image/jpeg");
    assert.equal((await guest.req(`/media/${cover}`, { headers: { "if-none-match": img.headers.get("etag")! } })).status, 304);

    const first = (await t.pool.query(`SELECT published_at FROM posts WHERE id = $1`, [id])).rows[0].published_at;
    await admin.post(`/admin/posts/${id}/unpublish`);
    await hiddenEverywhere("hidden-one", "숨은 글 하나");
    // 브라우저가 기억한 이미지도 다시 물으면 막힌다
    assert.equal((await guest.req(`/media/${cover}`, { headers: { "if-none-match": img.headers.get("etag")! } })).status, 404);
    await publish(id);
    assert.deepEqual((await t.pool.query(`SELECT published_at FROM posts WHERE id = $1`, [id])).rows[0].published_at, first, "다시 공개해도 처음 게시일을 지킨다");
  });

  it("예약한 글은 시각이 되어야 보인다", async () => {
    const id = await write(admin, { title: "예약 글", slug: "later-one" });
    assert.match((await publish(id, { when: "later", at: "2020-01-01T09:00" })).headers.get("location")!, /error=time/);
    assert.match((await publish(id, { when: "later", at: "엉뚱한 값" })).headers.get("location")!, /error=time/);
    const at = toKstInput(new Date(Date.now() + 3600_000));
    await publish(id, { when: "later", at });
    await hiddenEverywhere("later-one", "예약 글");
    const saved = (await t.pool.query(`SELECT published_at FROM posts WHERE id = $1`, [id])).rows[0].published_at as Date;
    assert.equal(saved.toISOString(), new Date(`${at}:00+09:00`).toISOString());
    assert.match(await admin.text("/admin/posts"), new RegExp(`예약 ${at.replace("T", " ")}`));
    await t.pool.query(`UPDATE posts SET published_at = now() - interval '1 second' WHERE id = $1`, [id]);
    await guest.text("/stories/later-one");
  });

  it("예약을 취소하면 초안으로 돌아간다", async () => {
    const id = await write(admin, { title: "취소할 예약", slug: "cancel-one" });
    await publish(id, { when: "later", at: toKstInput(new Date(Date.now() + 7200_000)) });
    await admin.post(`/admin/posts/${id}/unpublish`);
    assert.deepEqual((await t.pool.query(`SELECT status, published_at FROM posts WHERE id = $1`, [id])).rows[0], { status: "draft", published_at: null });
  });

  it("빈 글은 공개하지 않고, 공개 중인 글은 지우지 않는다", async () => {
    const id = await write(admin, { title: "빈 글", slug: "empty-one", body: "" });
    assert.match((await publish(id)).headers.get("location")!, /error=empty/);
    const pub = await write(admin, { title: "지울 글", slug: "delete-one" });
    await publish(pub);
    assert.equal((await admin.post(`/admin/posts/${pub}/delete`)).status, 409);
    await admin.post(`/admin/posts/${pub}/unpublish`);
    assert.equal((await admin.post(`/admin/posts/${pub}/delete`)).status, 303);
    assert.equal((await admin.req(`/admin/posts/${pub}`)).status, 404);
  });

  it("공개한 글의 주소를 바꾸면 예전 주소가 이어진다", async () => {
    const id = await write(admin, { title: "주소 바꾸기", slug: "old-url" });
    await publish(id);
    await admin.post(`/admin/posts/${id}`, { version: await version(id), title: "주소 바꾸기", slug: "새-주소", body: "본문" });
    const r = await guest.req("/stories/old-url");
    assert.equal(r.status, 301);
    assert.equal(r.headers.get("location"), `/stories/${encodeURIComponent("새-주소")}`);
    await guest.text(r.headers.get("location")!);
    await admin.post(`/admin/posts/${id}/unpublish`);
    await guest.text("/stories/old-url", 404);
  });
});

describe("쓰기 권한과 충돌", () => {
  it("작성자는 자기 초안만 고치고 공개는 못 한다", async () => {
    const id = await write(writer, { title: "작성자 글", slug: "writer-one" });
    assert.equal((await writer.req(`/admin/posts/${id}`)).status, 200);
    for (const p of ["", "/preview"]) assert.equal((await writer2.req(`/admin/posts/${id}${p}`)).status, 403);
    assert.equal((await writer2.post(`/admin/posts/${id}`, { version: "1", title: "뺏기" })).status, 403);
    assert.equal((await writer2.post(`/admin/posts/${id}/delete`)).status, 403);
    assert.ok(!(await writer2.text("/admin/posts")).includes("작성자 글"));
    assert.equal((await writer.post(`/admin/posts/${id}/publish`)).status, 403);
    await publish(id);
    assert.equal((await writer.post(`/admin/posts/${id}`, { version: await version(id), title: "몰래 고치기" })).status, 403);
    assert.equal((await writer.post(`/admin/posts/${id}/unpublish`)).status, 403);
    assert.match(await guest.text("/stories/writer-one"), /작성자 글/);
  });
  it("다른 창에서 먼저 저장했으면 덮어쓰지 않고 입력을 돌려준다", async () => {
    const id = await write(admin, { title: "충돌", slug: "conflict-one" });
    const v = await version(id);
    assert.equal((await admin.post(`/admin/posts/${id}`, { version: v, title: "첫 저장", body: "하나" })).status, 303);
    const r = await admin.post(`/admin/posts/${id}`, { version: v, title: "늦은 저장", body: "잃으면 안 되는 글" });
    assert.equal(r.status, 422);
    assert.match(await r.text(), /잃으면 안 되는 글/);
    assert.equal((await t.pool.query(`SELECT title FROM posts WHERE id = $1`, [id])).rows[0].title, "첫 저장");
  });
  it("같은 주소와 외부 이미지를 거부한다", async () => {
    assert.equal((await admin.post("/admin/posts/new", { title: "x", slug: "hidden-one" })).status, 422);
    assert.equal((await admin.post("/admin/posts/new", { title: "x", body: "![](https://evil.example/a.png)" })).status, 422);
    assert.equal((await admin.post("/admin/posts/new", { title: "" })).status, 422);
  });
});

describe("본문과 이미지 안전", () => {
  it("HTML 과 위험한 링크는 실행되지 않는다", async () => {
    const id = await write(admin, { title: `<img src=x onerror=alert(1)>`, slug: "xss", summary: `"><script>alert(2)</script>`, tags: "<b>", body: "<script>alert(3)</script>\n\n[a](javascript:alert(4))\n\n<img src=x onerror=alert(5)>" });
    await publish(id);
    for (const p of ["/stories/xss", "/", "/rss.xml"]) assert.doesNotMatch(await guest.text(p), /<script>alert|<img src=x|href="javascript:/, p);
  });
  it("위치 정보 같은 메타데이터를 지우고, 이미지가 아닌 파일은 거부한다", async () => {
    const withGps = await sharp(png).jpeg().withExif({ IFD0: { Copyright: "SECRET-PLACE" } }).toBuffer();
    assert.ok(withGps.includes("SECRET-PLACE"));
    const r = await admin.upload("/admin/images?name=gps.jpg", withGps, "image/jpeg");
    const { url } = (await r.json()) as { url: string };
    const out = Buffer.from(await (await admin.req(url)).arrayBuffer());
    assert.equal((await sharp(out).metadata()).exif, undefined);
    for (const bad of [Buffer.from("not an image"), Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>`)]) {
      assert.equal((await admin.upload("/admin/images?name=x.png", bad, "image/png")).status, 422);
    }
  });
});

describe("시리즈·검색·홈", () => {
  it("시리즈는 목차와 이전·다음 편을 보여 주고 비공개 편은 뺀다", async () => {
    await admin.post("/admin/series", { title: "만들기 연재", slug: "build", is_public: "1" });
    const sid = String((await t.pool.query(`SELECT id FROM series WHERE slug = 'build'`)).rows[0].id);
    await guest.text("/series/build", 404); // 공개한 글이 아직 없다
    const ids: string[] = [];
    for (const n of [1, 2, 3, 4]) ids.push(await write(admin, { title: `연재 ${n}편`, slug: `part-${n}`, series_id: sid, series_no: String(n) }));
    for (const id of [ids[2]!, ids[0]!, ids[1]!]) await publish(id);
    const list = await guest.text("/series/build");
    assert.ok(list.indexOf("part-1") < list.indexOf("part-2") && list.indexOf("part-2") < list.indexOf("part-3"));
    assert.ok(!list.includes("part-4"));
    const mid = await guest.text("/stories/part-2");
    assert.match(mid, /rel="prev" href="\/stories\/part-1"/);
    assert.match(mid, /rel="next" href="\/stories\/part-3"/);
    assert.doesNotMatch(await guest.text("/stories/part-3"), /part-4/);
    await admin.post("/admin/series", { id: sid, title: "만들기 연재", slug: "build" }); // 비공개로
    await guest.text("/series/build", 404);
    assert.ok(!(await guest.text("/stories/part-2")).includes("만들기 연재"));
  });
  it("검색은 여러 낱말과 특수문자를 다루고 페이지를 나눈다", async () => {
    assert.match(await guest.text("/search?q=날씨"), /이야기가 있는 날씨/);
    assert.match(await guest.text(`/search?q=${encodeURIComponent("100%_\\")}`), /결과가 없습니다/);
    assert.match(await guest.text("/search?q=PDF 비교"), /pdf-compare/);
    await guest.text("/search?q=a&q=b&page=-3");
    for (let i = 0; i < 8; i++) await publish(await write(admin, { title: `많은 글 ${i}`, slug: `many-${i}` }));
    const p1 = await guest.text("/stories");
    assert.match(p1, /rel="next" href="\/stories\?page=2"/);
    const p2 = await guest.text("/stories?page=2");
    const slugs = (s: string) => [...s.matchAll(/class="story[^"]*" href="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(slugs(p1).length, 10);
    assert.equal(slugs(p2).filter((s) => slugs(p1).includes(s)).length, 0);
  });
  it("운영자가 추천 글과 순서를 바꾸면 홈에 반영되고, 추천 글은 최신 목록과 겹치지 않는다", async () => {
    const pick = (await t.pool.query(`SELECT id FROM posts WHERE slug = 'part-1'`)).rows[0].id;
    const blocks = ["downloads", "featured", "latest", "today", "series", "services", "community"];
    await admin.post("/admin/home", { featured: [pick, "", ""], block: blocks, on: ["featured", "latest", "downloads"] });
    const home = await guest.text("/");
    assert.match(home, /class="lead-main" href="\/stories\/part-1"/);
    assert.equal(home.split("/stories/part-1").length - 1, 1);
    assert.ok(home.indexOf("<h2>다운로드") > 0 && home.indexOf("<h2>다운로드") < home.indexOf("<h2>최신 이야기"));
    assert.doesNotMatch(home, /<h2>서비스</);
    // 추천한 글이 비공개가 되면 최근 글이 대신한다
    await admin.post(`/admin/posts/${pick}/unpublish`);
    const after = await guest.text("/");
    assert.ok(!after.includes("part-1") && after.includes("lead-main"));
  });
  it("초기 자료를 다시 넣어도 중복되거나 편집을 되돌리지 않는다", async () => {
    await t.pool.query(`UPDATE posts SET title = '고친 제목' WHERE slug = 'nuni-logo'`);
    await t.pool.query(`DELETE FROM posts WHERE slug = 'player-lyrics'`);
    await t.pool.query(`UPDATE items SET name = '고친 이름' WHERE slug = 'moa'`);
    const count = async () => (await t.pool.query(`SELECT (SELECT count(*) FROM posts) AS p, (SELECT count(*) FROM items) AS i`)).rows[0];
    const before = await count();
    await seed(t.pool);
    assert.deepEqual(await count(), before);
    assert.equal((await t.pool.query(`SELECT name FROM items WHERE slug = 'moa'`)).rows[0].name, "고친 이름");
  });
});
