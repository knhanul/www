// 05단계: 회원 글, 댓글, 신고, 검토
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import sharp from "sharp";
import { sweepMemberImages } from "../src/content/community.ts";
import { startTestApp, type Browser } from "./support/harness.ts";

const t = await startTestApp();
const [admin, writer, member, member2, guest] = [t.browser(), t.browser(), t.browser(), t.browser(), t.browser()];
await admin.login("admin");
await writer.login("writer");
await member.login("member");
await member2.login("member2");

const png = await sharp({ create: { width: 400, height: 300, channels: 3, background: "#026ef8" } }).png().toBuffer();
async function image(b: Browser): Promise<string> {
  const r = await b.upload("/together/images?name=a.png", png, "image/png");
  assert.equal(r.status, 200);
  return ((await r.json()) as { id: string }).id;
}
const input = (title: string, more: Record<string, string> = {}) => ({ kind: "story", title, body: "회원이 쓴 본문입니다.", ...more });
async function send(b: Browser, form: Record<string, string>): Promise<string> {
  const r = await b.post("/together/new", form);
  assert.equal(r.status, 303, await r.text());
  return /together\/([0-9a-f-]{36})/.exec(r.headers.get("location")!)![1]!;
}
const row = async (id: string) => (await t.pool.query(`SELECT * FROM contributions WHERE id = $1`, [id])).rows[0];
const review = async (id: string, action: string, more: Record<string, string> = {}, b = admin) => b.post(`/admin/community/${id}/review`, { version: String((await row(id)).version), action, ...more });
async function published(title: string, b = member): Promise<string> {
  const id = await send(b, input(title));
  assert.equal((await review(id, "publish")).status, 303);
  return id;
}
async function story(slug: string, more: Record<string, string> = {}): Promise<string> {
  await admin.post("/admin/posts/new", { title: slug, slug, body: "본문", allow_comments: "1", ...more });
  const id = (await t.pool.query(`SELECT id FROM posts WHERE slug = $1`, [slug])).rows[0].id as string;
  await admin.post(`/admin/posts/${id}/publish`);
  return id;
}
/** 승인하지 않은 글이 외부에 보일 수 있는 모든 곳 */
async function hiddenEverywhere(id: string, b = guest) {
  await b.text(`/together/${id}`, 404);
  for (const p of ["/", "/together", "/together?kind=story", "/together?kind=bug", "/search?q=본문입니다", "/sitemap.xml", "/rss.xml", "/downloads/pdf-compare"]) assert.ok(!(await b.text(p)).includes(id), `${p} 에 노출됨`);
}

describe("회원 글 공개", () => {
  it("승인한 글만 공개되고, 고치면 다시 검토한다", async () => {
    const pic = await image(member);
    const id = await send(member, input("검토받을 글", { body: `회원이 쓴 본문입니다.\n\n![그림](/media/${pic})` }));
    await hiddenEverywhere(id);
    await hiddenEverywhere(id, member2);
    for (const b of [guest, member2, writer]) assert.equal((await b.req(`/media/${pic}`)).status, 404);
    for (const b of [member, admin]) assert.equal((await b.req(`/media/${pic}`)).status, 200);
    assert.match(await member.text(`/together/${id}`), /검토 중/);
    assert.match(await admin.text("/admin/community"), /검토받을 글/);
    assert.match(await admin.text("/admin"), /검토할 글/);

    assert.equal((await review(id, "publish", { answer: "고맙습니다." })).status, 303);
    for (const p of ["/", "/together", "/together?kind=story", "/search?q=본문입니다", "/sitemap.xml"]) assert.ok((await guest.text(p)).includes(id), p);
    const page = await guest.text(`/together/${id}`);
    assert.match(page, /누니 답변/);
    assert.doesNotMatch(page, /own-bar|name="csrf"/);
    assert.equal((await guest.req(`/media/${pic}`)).status, 200);

    const edit = await member.post(`/together/${id}/edit`, { version: String((await row(id)).version), ...input("몰래 바꾼 제목") });
    assert.equal(edit.status, 303);
    await hiddenEverywhere(id);
    assert.equal((await guest.req(`/media/${pic}`)).status, 404, "본문에서 뺀 이미지는 지운다");
    assert.equal((await t.pool.query(`SELECT count(*) AS n FROM assets WHERE id = $1`, [pic])).rows[0].n, 0);
  });

  it("검토하는 사이 글이 바뀌면 승인하지 않는다", async () => {
    const id = await send(member, input("처음 내용"));
    const seen = String((await row(id)).version);
    await member.post(`/together/${id}/edit`, { version: seen, ...input("바꿔치기한 내용") });
    const r = await admin.post(`/admin/community/${id}/review`, { version: seen, action: "publish", answer: "쓰던 답변" });
    assert.equal(r.status, 409);
    const text = await r.text();
    assert.match(text, /바꿔치기한 내용/);
    assert.match(text, /쓰던 답변/);
    assert.equal((await row(id)).state, "pending");
    await hiddenEverywhere(id);
  });

  it("돌려보낸 이유와 비공개 답변은 글쓴이만 본다", async () => {
    const id = await send(member, input("고칠 글"));
    assert.equal((await review(id, "return")).status, 422);
    await review(id, "return", { note: "조금 더 자세히 적어 주세요" });
    assert.match(await member.text(`/together/${id}`), /조금 더 자세히/);
    await hiddenEverywhere(id);

    const secret = await send(member, input("운영자만 볼 글", { kind: "bug", is_private: "1" }));
    assert.equal((await review(secret, "publish")).status, 409);
    await review(secret, "close", { answer: "고쳤습니다" });
    assert.match(await member.text(`/together/${secret}`), /고쳤습니다/);
    await hiddenEverywhere(secret);
    await assert.rejects(t.pool.query(`UPDATE contributions SET state = 'public', published_at = now() WHERE id = $1`, [secret]), /check/);
  });

  it("공개를 멈추면 다시 보이지 않는다", async () => {
    const id = await published("내릴 글");
    await guest.text(`/together/${id}`);
    await review(id, "hide", { note: "사정이 있어 내렸습니다" });
    await hiddenEverywhere(id);
    assert.match(await member.text(`/together/${id}`), /사정이 있어/);
  });
});

describe("회원 글 권한", () => {
  it("다른 회원과 운영자도 남의 글을 고치거나 지울 수 없다", async () => {
    const id = await published("내 글");
    const before = await row(id);
    for (const b of [member2, writer, admin]) {
      assert.equal((await b.req(`/together/${id}/edit`)).status, 404);
      assert.equal((await b.post(`/together/${id}/edit`, { version: String(before.version), ...input("뺏은 글") })).status, 404);
      assert.equal((await b.post(`/together/${id}/delete`)).status, 404);
    }
    assert.deepEqual(await row(id), before);
    assert.doesNotMatch(await member2.text(`/together/${id}`), /own-bar/);
    assert.equal((await member.post(`/together/${id}/delete`)).status, 303);
    await guest.text(`/together/${id}`, 404);
  });
  it("비회원은 쓸 수 없고 로그인으로 이어진다", async () => {
    assert.equal((await guest.req("/together/new?kind=bug")).headers.get("location"), "/auth/nuni/login?next=%2Ftogether%2Fnew%3Fkind%3Dbug");
    for (const p of ["/together/new", "/comments", "/report", `/together/${crypto.randomUUID()}/delete`]) assert.equal((await guest.req(p, { method: "POST", body: new URLSearchParams({ title: "x" }) })).status, 401, p);
    assert.equal((await guest.req("/together/images", { method: "POST", body: "x", headers: { "content-type": "image/png" } })).status, 401);
    const r = await guest.req("/comments", { method: "POST", body: new URLSearchParams({ body: "x" }), headers: { accept: "text/html" } });
    assert.match(await r.text(), /로그인이 끝났습니다/);
  });
  it("검토는 검토 권한이 있어야 하고, 다른 출처의 요청은 막는다", async () => {
    const id = await send(member, input("셀프 승인"));
    for (const b of [member, writer]) {
      assert.equal((await review(id, "publish", {}, b)).status, 403);
      for (const p of [`/admin/community/${id}`, "/admin/community"]) assert.equal((await b.req(p)).status, 403);
      for (const p of [`/admin/community/${id}/delete`, `/admin/community/comments/${id}`, "/admin/community/reports"]) assert.equal((await b.post(p, { id, to: "public", action: "hide" })).status, 403);
    }
    assert.equal((await member.post("/together/new", input("위조"), { origin: "https://evil.example" })).status, 403);
    assert.equal((await member.post("/together/new", input("위조"), { csrf: "wrong" })).status, 403);
    assert.equal((await row(id)).state, "pending");
  });
  it("회원은 운영자용 업로드를 쓸 수 없고, 이미지가 아닌 파일과 남의 이미지는 거부한다", async () => {
    assert.equal((await member.upload("/admin/images?name=a.png", png, "image/png")).status, 403);
    assert.equal((await member.upload("/together/images?name=a.exe", Buffer.from("MZ program"), "image/png")).status, 422);
    assert.equal((await member.upload("/together/images?name=a.exe", Buffer.from("MZ program"))).status, 415);
    const others = await image(member2);
    const r = await admin.upload("/admin/images?name=a.png", png, "image/png");
    const operator = ((await r.json()) as { id: string }).id;
    for (const src of [`/media/${others}`, `/media/${operator}`, `/media/${crypto.randomUUID()}`, "https://evil.example/a.png"]) {
      assert.equal((await member.post("/together/new", input("이미지 훔치기", { body: `![](${src})` }))).status, 422, src);
    }
  });
});

describe("입력 확인", () => {
  it("빈 값과 긴 글을 거부하고 쓰던 내용을 돌려준다", async () => {
    assert.equal((await member.post("/together/new", input(""))).status, 422);
    assert.equal((await member.post("/together/new", input("본문 없음", { body: " " }))).status, 422);
    const long = await member.post("/together/new", input("긴 글", { body: `살려야 할 글 ${"가".repeat(20_000)}` }));
    assert.equal(long.status, 422);
    assert.match(await long.text(), /살려야 할 글/);
  });
  it("HTML 과 위험한 링크는 실행되지 않고, 바깥 링크에 nofollow 가 붙는다", async () => {
    const id = await send(member, input(`<script>alert(1)</script>`, { body: "<img src=x onerror=alert(2)>\n\n[a](javascript:alert(3)) [b](https://ad.example)" }));
    for (const html of [await member.text(`/together/${id}`), await admin.text(`/admin/community/${id}`), await admin.text("/admin/community")]) assert.doesNotMatch(html, /<script>alert|<img src=x|href="javascript:/);
    await review(id, "publish");
    const page = await guest.text(`/together/${id}`);
    assert.doesNotMatch(page, /<script>alert|<img src=x|href="javascript:/);
    assert.match(page, /href="https:\/\/ad\.example" rel="ugc nofollow/);
  });
  it("검토 화면이 개인정보와 내부 주소를 알려 준다", async () => {
    const id = await send(member, input("연락처", { body: "010-1234-5678 로 연락 주세요. me@example.com, http://192.168.0.5/a" }));
    const html = await admin.text(`/admin/community/${id}`);
    for (const re of [/전화번호로 보이는 글: 010-1234-5678/, /이메일 주소로 보이는 글: me@example\.com/, /내부망 주소/]) assert.match(html, re);
  });
  it("같은 글을 두 번 보내도 하나만 만들고, 검토 대기 수를 제한한다", async () => {
    await t.pool.query(`UPDATE contributions SET state = 'hidden' WHERE state = 'pending'`);
    const [a, b] = await Promise.all([send(member2, input("두 번 누름")), send(member2, input("두 번 누름"))]);
    assert.equal(a, b);
    for (let i = 0; i < 9; i++) await send(member2, input(`많이 ${i}`));
    const r = await member2.post("/together/new", input("열한 번째"));
    assert.equal(r.status, 422);
    assert.match(await r.text(), /검토를 기다리는 글이 많습니다/);
  });
});

describe("댓글", () => {
  it("승인한 댓글만 공개되고, 글쓴이는 자기 댓글의 상태를 본다", async () => {
    const id = await story("comment-story");
    const r = await member.post("/comments", { kind: "post", id, body: "<b>첫 댓글</b>\n둘째 줄" });
    assert.match(r.headers.get("location")!, /^\/stories\/comment-story#comment-/);
    for (const b of [guest, member2]) assert.doesNotMatch(await b.text("/stories/comment-story"), /첫 댓글/);
    assert.match(await member.text("/stories/comment-story"), /&lt;b&gt;첫 댓글[\s\S]*검토 중|검토 중[\s\S]*&lt;b&gt;첫 댓글/);
    const c = (await t.pool.query(`SELECT id FROM comments WHERE post_id = $1`, [id])).rows[0].id;
    await admin.post(`/admin/community/comments/${c}`, { to: "public" });
    assert.match(await guest.text("/stories/comment-story"), /&lt;b&gt;첫 댓글/);
    await admin.post(`/admin/community/comments/${c}`, { to: "hidden" });
    assert.doesNotMatch(await guest.text("/stories/comment-story"), /첫 댓글/);
    assert.equal((await member2.post(`/comments/${c}/delete`)).status, 404);
    assert.equal((await member.post(`/comments/${c}/delete`)).status, 303);
  });
  it("검토 권한이 있는 운영자의 댓글은 바로 공개되고 표시가 붙는다", async () => {
    const id = await published("댓글 달 글");
    await admin.post("/comments", { kind: "contribution", id, body: "운영자 답글" });
    await writer.post("/comments", { kind: "contribution", id, body: "작성자 답글" });
    const page = await guest.text(`/together/${id}`);
    assert.match(page, /운영자 답글/);
    assert.match(page, /badge blue">운영자/);
    assert.doesNotMatch(page, /작성자 답글/);
  });
  it("비공개 글과 댓글을 끈 글에는 남길 수 없다", async () => {
    const off = await story("no-comments", { allow_comments: "" });
    const waiting = await send(member, input("아직 비공개인 글"));
    await admin.post("/admin/posts/new", { title: "초안", slug: "draft-c", body: "x", allow_comments: "1" });
    const draft = (await t.pool.query(`SELECT id FROM posts WHERE slug = 'draft-c'`)).rows[0].id;
    for (const [kind, id] of [["post", off], ["post", draft], ["contribution", waiting], ["post", crypto.randomUUID()]] as const) assert.equal((await member.post("/comments", { kind, id, body: "몰래" })).status, 404);
    assert.doesNotMatch(await guest.text("/stories/no-comments"), /id="comments"/);
  });
  it("비공개로 바뀐 글의 제목은 내 댓글 목록에도 나오지 않는다", async () => {
    const id = await story("secret-title");
    await member.post("/comments", { kind: "post", id, body: "남긴 말" });
    assert.match(await member.text("/me"), /secret-title/);
    await admin.post(`/admin/posts/${id}/unpublish`);
    const me = await member.text("/me");
    assert.match(me, /남긴 말/);
    assert.doesNotMatch(me, /secret-title/);
  });
});

describe("신고", () => {
  it("신고를 모아 보고, 내리면 외부에서 사라지고 신고가 닫힌다", async () => {
    const id = await published("신고받을 글", writer);
    assert.equal((await member2.req(`/report?kind=contribution&id=${id}`)).status, 200);
    for (const b of [member2, member2, member]) assert.equal((await b.post("/report", { kind: "contribution", id, reason: "privacy", detail: "제 이름이 있어요" })).status, 200);
    assert.equal((await t.pool.query(`SELECT count(*) AS n FROM reports WHERE contribution_id = $1`, [id])).rows[0].n, 2);
    const page = await admin.text("/admin/community");
    assert.match(page, /신고 2건/);
    assert.match(page, /개인정보 노출: 제 이름이 있어요/);
    assert.doesNotMatch(await writer.text(`/together/${id}`), /제 이름이 있어요/);
    await admin.post("/admin/community/reports", { kind: "contribution", id, action: "hide" });
    await hiddenEverywhere(id);
    assert.doesNotMatch(await admin.text("/admin/community"), /신고 2건/);
  });
  it("그대로 두면 계속 보이고, 외부에 보이지 않는 대상은 신고할 수 없다", async () => {
    const id = await published("괜찮은 글", writer);
    await member2.post("/comments", { kind: "contribution", id, body: "신고할 댓글" });
    const c = (await t.pool.query(`SELECT id FROM comments WHERE contribution_id = $1`, [id])).rows[0].id;
    assert.equal((await member.post("/report", { kind: "comment", id: c, reason: "spam" })).status, 404);
    await admin.post(`/admin/community/comments/${c}`, { to: "public" });
    assert.equal((await member.post("/report", { kind: "comment", id: c, reason: "spam" })).status, 200);
    await admin.post("/admin/community/reports", { kind: "comment", id: c, action: "dismiss" });
    assert.match(await guest.text(`/together/${id}`), /신고할 댓글/);
    const waiting = await send(writer, input("대기 글"));
    assert.equal((await member2.post("/report", { kind: "contribution", id: waiting, reason: "spam" })).status, 404);
  });
});

it("쓰지 않은 회원 이미지만 사흘 뒤에 지운다", async () => {
  const [old, fresh, used] = [await image(writer), await image(writer), await image(writer)];
  await send(writer, input("이미지 쓰는 글", { body: `![](/media/${used})` }));
  await t.pool.query(`UPDATE assets SET created_at = now() - interval '4 days' WHERE id = ANY($1::uuid[])`, [[old, used]]);
  await sweepMemberImages(t.pool, t.ctx.storage);
  const left = (await t.pool.query(`SELECT id FROM assets WHERE id = ANY($1::uuid[])`, [[old, fresh, used]])).rows.map((r) => r.id).sort();
  assert.deepEqual(left, [fresh, used].sort());
});

it("한 사람이 짧은 시간에 너무 많이 보내면 막고, 다른 사람은 막지 않는다", async () => {
  const id = await story("limit-story");
  let status = 0;
  for (let i = 0; i < 16; i++) status = (await member.post("/comments", { kind: "post", id, body: `도배 ${i}` })).status;
  assert.equal(status, 429);
  assert.equal((await member2.post("/comments", { kind: "post", id, body: "한 번" })).status, 303);
});
