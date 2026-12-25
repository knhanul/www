// 04단계: 누니 모아에서 보낸 글을 포탈이 독립된 초안으로 받는다
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import sharp from "sharp";
import { moaSender, type Memo, type MemoFile } from "../dev/moa-sender.ts";
import { sweepImages } from "../src/content/moa.ts";
import { memoToMarkdown } from "../src/lib/memo-html.ts";
import { publicRisks } from "../src/lib/privacy.ts";
import { startTestApp, type Browser } from "./support/harness.ts";

const t = await startTestApp();
const [admin, writer, writer2, member, guest] = [t.browser(), t.browser(), t.browser(), t.browser(), t.browser()];
await admin.login("admin");
await writer.login("writer");
await writer2.login("writer2");
await member.login("member");

async function connect(b: Browser): Promise<string> {
  const page = await (await b.post("/admin/moa/key")).text();
  return /value="(nuni_portal_[\w-]+)"/.exec(page)![1]!;
}
const key = await connect(writer);
const moa = moaSender(t.origin, key);

const photo = async (color: string) => sharp({ create: { width: 640, height: 400, channels: 3, background: color } }).withExif({ IFD3: { GPSLatitudeRef: "N", GPSLatitude: "37/1 33/1 0/1" } }).jpeg().toBuffer();
const image = async (color: string, filename: string): Promise<MemoFile> => ({ id: crypto.randomUUID(), filename, mime: "image/jpeg", data: await photo(color) });
const pdf = (filename = "일정표.pdf"): MemoFile => ({ id: crypto.randomUUID(), filename, mime: "application/pdf", data: Buffer.from("%PDF-1.4 test only") });
const img = (f: MemoFile, alt = "") => `<img data-attachment-id="${f.id}" alt="${alt}">`;
async function memo(title: string): Promise<Memo> {
  const files = [await image("#026ef8", "바다.jpg"), await image("#ff8800", "산.jpg"), pdf()];
  return { title, contentHtml: `<p>본문입니다.</p>${img(files[0]!, "바다")}<p>다음</p>${img(files[1]!, "산")}`, files };
}
const postId = (r: { editUrl: string }) => r.editUrl.split("/").pop()!;
const one = async (sql: string, v: unknown[]) => (await t.pool.query(sql, v)).rows[0];
const stored = (dir: string) => (fs.readdirSync(path.join(t.dataDir, dir), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).length);

describe("연결 키", () => {
  it("작성 권한이 있는 사람의 키만 통하고, 원문은 저장하지 않는다", async () => {
    assert.equal((await moa.call("GET", "/me")).status, 200);
    assert.equal((await moaSender(t.origin, "nuni_portal_wrong-wrong-wrong-wrong").call("GET", "/me")).status, 401);
    assert.equal((await fetch(`${t.origin}/api/moa/transfers`, { method: "POST" })).status, 401);
    // 로그인 쿠키로는 부를 수 없다
    assert.equal((await writer.req("/api/moa/me")).status, 401);
    assert.equal((await member.post("/admin/moa/key")).status, 403);
    assert.ok(!JSON.stringify((await t.pool.query(`SELECT * FROM moa_keys`)).rows).includes(key));
    assert.ok(!(await writer.text("/admin/moa")).includes("nuni_portal_"));
  });
  it("새로 만들거나 끊거나 권한이 없어지면 예전 키가 바로 막힌다", async () => {
    const first = moaSender(t.origin, await connect(writer2));
    const second = moaSender(t.origin, await connect(writer2));
    assert.equal((await first.call("GET", "/me")).status, 401);
    assert.equal((await second.call("GET", "/me")).status, 200);
    await t.pool.query(`UPDATE users SET brand_role = 'customer' WHERE nickname = '글쓴이2'`);
    assert.equal((await second.call("GET", "/me")).status, 403);
    await t.pool.query(`UPDATE users SET brand_role = 'staff' WHERE nickname = '글쓴이2'`);
    await writer2.post("/admin/moa/disconnect");
    assert.equal((await second.call("GET", "/me")).status, 401);
  });
});

describe("보내기", () => {
  it("비공개 초안과 파일 세 개를 만들고, 다시 보내도 늘어나지 않는다", async () => {
    const m = await memo("모아에서 온 글");
    const r = await moa.publish(m, "send-basic-1", { tags: ["여행", "생활/가족"], cover: m.files[0]!.id });
    assert.equal(r.ready, true);
    const again = await moa.publish(m, "send-basic-1", { tags: ["여행", "생활/가족"], cover: m.files[0]!.id });
    assert.equal(again.id, r.id);
    assert.equal((await one(`SELECT count(*) AS n FROM posts WHERE title = $1`, [m.title])).n, 1);
    const p = await one(`SELECT * FROM posts WHERE id = $1`, [postId(r)]);
    assert.equal(p.status, "draft");
    assert.equal(p.author_name, "글쓴이");
    assert.ok(p.cover_id);
    // 원본 ID 와 개인 폴더는 글에 남지 않는다
    for (const f of m.files) assert.ok(!JSON.stringify(p).includes(f.id));
    assert.deepEqual((await t.pool.query(`SELECT tag FROM post_tags WHERE post_id = $1`, [p.id])).rows, [{ tag: "여행" }]);
    assert.match(r.notes.join(), /폴더 태그 1개/);
    // 위치 정보가 지워진다
    const saved = fs.readFileSync(t.ctx.storage.imagePath(p.cover_id));
    assert.equal((await sharp(saved).metadata()).exif, undefined);
    // 초안의 글·이미지·첨부는 외부에 열리지 않고, 다른 작성자도 첨부를 받지 못한다
    const file = await one(`SELECT id FROM post_files WHERE post_id = $1`, [p.id]);
    for (const u of [`/stories/${encodeURIComponent(p.slug)}`, `/media/${p.cover_id}`, `/files/${file.id}`]) assert.equal((await guest.req(u)).status, 404);
    assert.equal((await writer2.req(`/files/${file.id}`)).status, 404);
    assert.equal((await writer.req(`/files/${file.id}`)).status, 200);
  });
  it("같은 키를 동시에 보내도 초안은 하나다", async () => {
    const m = await memo("동시에 온 글");
    const rs = await Promise.all(Array.from({ length: 5 }, () => moa.start(m, "send-race-1")));
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 200, 200, 200, 201]);
    assert.equal(new Set(rs.map((r) => r.body.id)).size, 1);
    const same = await Promise.all([1, 2, 3].map(() => moa.sendFile(rs[0]!.body.id, m.files[0]!)));
    assert.deepEqual(same.map((r) => r.status), [200, 200, 200]);
    assert.equal((await one(`SELECT count(*) AS n FROM posts WHERE title = $1`, [m.title])).n, 1);
  });
  it("같은 키에 다른 내용은 거부하고, 새 키는 독립된 초안을 만든다", async () => {
    const m = await memo("두 번 보낸 글");
    const a = await moa.publish(m, "send-twice-1");
    const changed = { ...m, contentHtml: "<p>고친 내용</p>" };
    assert.equal((await moa.start(changed, "send-twice-1")).body.error, "key_reused");
    const b = await moa.publish(changed, "send-twice-2");
    assert.notEqual(postId(a), postId(b));
    assert.match((await one(`SELECT body FROM posts WHERE id = $1`, [postId(a)])).body, /본문입니다/);
  });
  it("다른 사람의 전송은 볼 수도 고칠 수도 없다", async () => {
    const m = await memo("남의 글");
    const r = await moa.start(m, "send-other-1");
    const other = moaSender(t.origin, await connect(writer2));
    assert.equal((await other.status(r.body.id)).status, 404);
    assert.equal((await other.sendFile(r.body.id, m.files[0]!)).status, 404);
    assert.equal((await other.cancel(r.body.id)).status, 404);
  });
  it("잘못된 요청을 거부한다", async () => {
    const m = await memo("잘못된 글");
    assert.equal((await moa.start({ ...m, files: m.files.slice(1) }, "send-bad-1")).body.error, "files_missing");
    assert.equal((await moa.start({ ...m, title: " " }, "send-bad-2")).status, 400);
    assert.equal((await moa.call("POST", "/transfers", "{", "application/json")).status, 400);
    assert.equal((await moa.call("GET", "/transfers/none")).status, 404);
    assert.equal((await one(`SELECT count(*) AS n FROM posts WHERE title = '잘못된 글'`, [])).n, 0);
  });
});

describe("빠진 파일", () => {
  it("하나라도 못 받으면 공개를 막고, 다시 보내면 풀린다", async () => {
    const m = await memo("파일이 빠진 글");
    const { body } = await moa.start(m, "missing-1");
    const id = postId(body);
    await moa.sendFile(body.id, m.files[0]!);
    // 중간에 손상된 파일은 받지 않고 이유를 남긴다
    const broken = await moa.sendFile(body.id, m.files[1]!, Buffer.from("깨진 파일"));
    assert.equal(broken.body.error, "file_rejected");
    const preview = await admin.text(`/admin/posts/${id}/preview`);
    assert.match(preview, /받지 못한 파일 2개/);
    assert.match(preview, /산\.jpg: 보내는 중에 파일이 손상/);
    assert.doesNotMatch(preview, /지금 공개/);
    for (const form of [{}, { when: "later", at: "2099-01-01T09:00" }] as Record<string, string>[]) {
      assert.match((await admin.post(`/admin/posts/${id}/publish`, form)).headers.get("location")!, /error=pending/);
    }
    // 기다리는 동안에도 글은 고쳐 저장할 수 있다
    const v = await one(`SELECT version, body, slug FROM posts WHERE id = $1`, [id]);
    assert.equal((await writer.post(`/admin/posts/${id}`, { title: "고친 제목", slug: v.slug, body: v.body, version: String(v.version) })).status, 303);
    assert.equal((await moa.sendFile(body.id, m.files[1]!)).status, 200);
    assert.equal((await moa.sendFile(body.id, m.files[2]!)).body.ready, true);
    assert.equal((await admin.post(`/admin/posts/${id}/publish`)).headers.get("location"), "/admin/posts");
    for (const [, mid] of v.body.matchAll(/\/media\/([0-9a-f-]{36})/g)) assert.equal((await guest.req(`/media/${mid}`)).status, 200);
  });
  it("작성자가 빼기로 하면 본문에서도 빠지고 공개할 수 있다", async () => {
    const files = [await image("#333333", "하나.jpg"), { ...pdf("프로그램.exe"), data: Buffer.from("MZ") }];
    const m: Memo = { title: "빼고 올린 글", contentHtml: `<p>글</p>${img(files[0]!, "[괄호] 그림")}`, files };
    const r = await moa.publish({ ...m }, "exclude-1");
    assert.deepEqual(r.files.map((f) => f.state), ["received", "failed"]);
    const id = postId(r);
    const f = await one(`SELECT f.id FROM moa_files f JOIN moa_transfers t ON t.id = f.transfer_id WHERE t.post_id = $1 AND f.state = 'failed'`, [id]);
    assert.equal((await writer2.post(`/admin/posts/${id}/pending/${f.id}/exclude`)).status, 403);
    await writer.post(`/admin/posts/${id}/pending/${f.id}/exclude`);
    assert.equal((await admin.post(`/admin/posts/${id}/publish`)).headers.get("location"), "/admin/posts");

    const m2 = await memo("이미지를 뺀 글");
    const s = await moa.start(m2, "exclude-2");
    const id2 = postId(s.body);
    for (const x of (await t.pool.query(`SELECT f.id FROM moa_files f JOIN moa_transfers t ON t.id = f.transfer_id WHERE t.post_id = $1`, [id2])).rows) await writer.post(`/admin/posts/${id2}/pending/${x.id}/exclude`);
    assert.equal((await one(`SELECT body FROM posts WHERE id = $1`, [id2])).body, "본문입니다.\n\n다음");
    assert.equal((await moa.sendFile(s.body.id, m2.files[0]!)).body.error, "excluded");
  });
  it("보내다 만 전송을 거두면 초안과 임시 파일이 지워지고, 다 옮긴 글은 모아가 지우지 못한다", async () => {
    const before = [stored("assets"), stored("files")];
    const m = await memo("거둔 글");
    const { body } = await moa.start(m, "cancel-1");
    await moa.sendFile(body.id, m.files[0]!);
    await moa.sendFile(body.id, m.files[2]!);
    assert.equal((await moa.cancel(body.id)).status, 200);
    assert.deepEqual([stored("assets"), stored("files")], before);
    assert.equal((await moa.status(body.id)).status, 410);
    assert.equal((await moa.start(m, "cancel-1")).body.error, "deleted");
    const done = await moa.publish(m, "cancel-2");
    assert.equal((await moa.cancel(done.id)).body.error, "finished");
  });
  it("저장된 파일이 바뀌었거나 사라졌으면 공개하지 않는다", async () => {
    const r = await moa.publish(await memo("파일이 상한 글"), "broken-1");
    const f = await one(`SELECT id FROM post_files WHERE post_id = $1`, [postId(r)]);
    fs.writeFileSync(t.ctx.storage.documentPath(f.id), "바뀜");
    assert.match((await admin.post(`/admin/posts/${postId(r)}/publish`)).headers.get("location")!, /error=broken/);
  });
});

describe("모아와 떨어져 있기", () => {
  it("모아의 원본을 고치거나 지워도 글과 세 파일이 그대로이고, 공개를 취소하면 모두 닫힌다", async () => {
    const m = await memo("독립한 글");
    const r = await moa.publish(m, "independent-1");
    const id = postId(r);
    await admin.post(`/admin/posts/${id}/publish`);
    m.contentHtml = "<p>모아에서 바꾼 내용</p>";
    for (const f of m.files) f.data = Buffer.alloc(0);
    m.files.length = 0;
    await writer.post("/admin/moa/disconnect");
    const p = await one(`SELECT slug FROM posts WHERE id = $1`, [id]);
    const url = `/stories/${encodeURIComponent(p.slug)}`;
    const html = await guest.text(url);
    assert.match(html, /본문입니다/);
    assert.doesNotMatch(html, /moa\.nuni\.co\.kr/);
    const urls = [...new Set([...html.matchAll(/"(\/(?:media|files)\/[0-9a-f-]{36})"/g)].map((x) => x[1]!))];
    assert.equal(urls.length, 3);
    for (const u of urls) assert.equal((await guest.req(u)).status, 200);
    const file = await guest.req(urls.find((u) => u.startsWith("/files/"))!);
    assert.equal(await file.text(), "%PDF-1.4 test only");
    assert.match(file.headers.get("content-disposition")!, /^attachment; .*UTF-8''%EC%9D%BC/);

    await admin.post(`/admin/posts/${id}/unpublish`);
    for (const u of [url, ...urls]) assert.equal((await guest.req(u)).status, 404, u);
    for (const u of ["/", "/stories", "/sitemap.xml", "/rss.xml", `/search?q=${encodeURIComponent("독립한")}`]) assert.ok(!(await guest.text(u)).includes(encodeURIComponent(p.slug)), u);
  });
  it("포탈에서 고치거나 지워도 모아의 원본은 그대로다", async () => {
    const sender = moaSender(t.origin, await connect(writer));
    const m = await memo("포탈에서 지울 글");
    const copy = structuredClone({ html: m.contentHtml, files: m.files.map((f) => crypto.createHash("sha256").update(f.data).digest("hex")) });
    const before = [stored("assets"), stored("files")];
    const r = await sender.publish(m, "independent-2");
    await admin.post(`/admin/posts/${postId(r)}/delete`);
    assert.deepEqual([stored("assets"), stored("files")], before);
    assert.deepEqual({ html: m.contentHtml, files: m.files.map((f) => crypto.createHash("sha256").update(f.data).digest("hex")) }, copy);
    // 다른 글이 쓰는 이미지는 지우지 않는다
    const r2 = await sender.publish(m, "independent-3");
    const body = (await one(`SELECT body FROM posts WHERE id = $1`, [postId(r2)])).body as string;
    const shared = /\/media\/([0-9a-f-]{36})/.exec(body)![1]!;
    assert.equal((await admin.post("/admin/posts/new", { title: "이미지를 함께 쓰는 글", body: `![](/media/${shared})` })).status, 303);
    await admin.post(`/admin/posts/${postId(r2)}/delete`);
    assert.equal((await admin.req(`/media/${shared}`)).status, 200);
    assert.equal(await sweepImages(t.pool, t.ctx.storage), 0);
  });
});

describe("옮기는 내용", () => {
  it("메모의 구조를 마크다운으로 바꾸고 개인 정보가 될 것을 뺀다", () => {
    const { body, notes } = memoToMarkdown(
      `<p>제목 줄</p><p><span data-type="hashtag" data-tag-path="생활/집">#생활/집</span></p><h2>소제목</h2><p><strong>굵게</strong> <u>밑줄</u> &lt;script&gt;</p>
       <ul data-type="taskList"><li data-type="taskItem" data-checked="true"><label><input type="checkbox" checked><span></span></label><div><p>한 일</p></div></li></ul>
       <table><tbody><tr><th><p>이름</p></th><th><p>값</p></th></tr><tr><td colspan="2"><p>가|나</p></td></tr></tbody></table>
       <p><a href="https://moa.nuni.co.kr/x">https://moa.nuni.co.kr/x</a><a href="http://192.168.0.5/">집 서버</a> <a href="https://example.com/">밖</a> <a href="javascript:alert(1)">나쁜 링크</a></p>`,
      "제목 줄",
      () => undefined,
    );
    assert.equal(body, "## 소제목\n\n**굵게** 밑줄 <script>\n\n- ☑ 한 일\n\n| 이름 | 값 |\n| --- | --- |\n| 가\\|나 |  |\n\n집 서버 [밖](https://example.com/) 나쁜 링크");
    assert.equal(notes.length, 2);
  });
  it("공개 전에 위험한 주소와 폴더 이름을 알린다", () => {
    const risks = publicRisks({ title: "t", summary: "", tags: ["일/고객"], body: "https://moa.nuni.co.kr/a [파일](https://s3.example.com/a?X-Amz-Signature=1) http://10.0.0.2/ #생활/집 `#코드/안` https://example.com/a#b/c https://example.com/?page=2" });
    assert.equal(risks.length, 5, risks.join("\n"));
  });
  it("본문에 넣지 않은 사진은 글 끝에 보여 주고, 읽을 수 없는 이미지는 이유를 남긴다", async () => {
    const sender = moaSender(t.origin, await connect(writer));
    const files = [await image("#00aa55", "붙인 사진.jpg"), { ...(await image("#000000", "가짜.png")), data: Buffer.from("not an image") }];
    const r = await sender.publish({ title: "사진만 있는 메모", contentHtml: "", files }, "loose-send-1");
    assert.deepEqual(r.files.map((f) => f.state), ["received", "failed"]);
    assert.match((await one(`SELECT body FROM posts WHERE id = $1`, [postId(r)])).body, /^!\[\]\(\/media\/[^)]+\)\n\n!\[\]\(\/media\/[^)]+\)$/);
  });
});

describe("직접 쓴 글의 첨부파일", () => {
  it("문서를 올리고 지운다. 실행 파일과 내용이 다른 파일, 남의 글은 거부한다", async () => {
    const r = await writer.post("/admin/posts/new", { title: "첨부가 있는 글", body: "본문" });
    const id = /posts\/([0-9a-f-]{36})/.exec(r.headers.get("location")!)![1]!;
    const up = (b: Browser, name: string, data: string) => b.upload(`/admin/posts/${id}/files?name=${encodeURIComponent(name)}`, Buffer.from(data));
    assert.equal((await up(writer, "안내.pdf", "%PDF-1.7")).status, 200);
    for (const [name, data] of [["a.exe", "MZ"], ["a.zip", "PK\x03\x04"], ["a.pdf", "MZ"], ["a.txt", "a\0b"], ["../a.txt", "a"]] as const) assert.equal((await up(writer, name, data)).status, 422, name);
    assert.equal((await up(writer2, "b.pdf", "%PDF")).status, 404);
    const f = await one(`SELECT id FROM post_files WHERE post_id = $1`, [id]);
    assert.match(await writer.text(`/admin/posts/${id}/preview`), /첨부파일/);
    await writer.post(`/admin/posts/${id}/files/${f.id}/delete`);
    assert.equal(fs.existsSync(t.ctx.storage.documentPath(f.id)), false);
  });
});
