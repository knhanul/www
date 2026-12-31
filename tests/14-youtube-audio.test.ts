// 유튜브 음원 추출: 관리자만, 유튜브 주소만, 결과는 한 번 보내고 지우기
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { startFakeMetube, tone } from "../dev/fake-metube.ts";
import { loadConfig } from "../src/config.ts";
import { createMetube, reasonOf, youtubeId } from "../src/ops/metube.ts";
import { startTestApp, type Browser } from "./support/harness.ts";

const mt = await startFakeMetube();
after(() => mt.close());
const t = await startTestApp({ env: { METUBE_URL: `${mt.origin}/` } });
const PAGE = "/tools/youtube-audio";
const link = (id: string) => `https://youtu.be/${id}?si=x`;
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await sleep(10);
  assert.ok(ok());
};
const start = async (b: Browser, body: object, csrf?: string, origin = t.origin) =>
  b.req(`${PAGE}/jobs`, { method: "POST", body: JSON.stringify(body), headers: { origin, "content-type": "application/json", accept: "application/json", "x-csrf-token": csrf ?? (await b.csrf()) } });
const idOf = async (r: Response) => ((await r.json()) as { id: string }).id;
async function end(b: Browser, id: string) {
  for (let i = 0; i < 200; i++) {
    const r = await b.req(`${PAGE}/jobs/${id}`);
    const v = (await r.json()) as { state?: string; title?: string; error?: string };
    if (r.status !== 200 || v.state === "done") return { status: r.status, ...v };
    await sleep(10);
  }
  throw new Error("끝나지 않음");
}
const brand = t.browser();
await brand.login("brand");

describe("주소와 오류 풀이", () => {
  it("유튜브 영상 주소에서 번호만 꺼낸다", () => {
    for (const s of ["https://www.youtube.com/watch?v=jNQXAC9IVRw&list=PL1&t=3s", "https://youtu.be/jNQXAC9IVRw?si=a", "m.youtube.com/watch?v=jNQXAC9IVRw", "https://music.youtube.com/watch?v=jNQXAC9IVRw", "https://youtube.com/shorts/jNQXAC9IVRw", " https://www.youtube.com/live/jNQXAC9IVRw?x=1 "]) assert.equal(youtubeId(s), "jNQXAC9IVRw", s);
    for (const s of ["", "jNQXAC9IVRw", "https://www.youtube.com/playlist?list=PL1", "https://www.youtube.com/@channel", "https://evil.example/watch?v=jNQXAC9IVRw", "https://youtube.com.evil.example/watch?v=jNQXAC9IVRw", "http://127.0.0.1/watch?v=jNQXAC9IVRw", "file:///etc/passwd", "https://www.youtube.com/watch?v=jNQXAC9IVRw%0a--exec"]) assert.equal(youtubeId(s), null, s);
  });
  it("yt-dlp 의 오류를 알아볼 말로 바꾼다", () => {
    assert.match(reasonOf("ERROR: [youtube] x: Sign in to confirm you’re not a bot. Use --cookies"), /서버의 요청을 막았/);
    assert.match(reasonOf("ERROR: [youtube] x: Sign in to confirm your age."), /나이 확인/);
    assert.match(reasonOf("ERROR: [youtube] x: Private video. Sign in if"), /비공개/);
    assert.match(reasonOf("warn\nERROR: [youtube] x: No video formats found!"), /볼 수 없는/);
    assert.match(reasonOf("Traceback /srv/secret"), /^음원을 추출하지 못했습니다/);
  });
  it("설정 주소가 이상하면 켜지지 않는다", () => assert.throws(() => loadConfig({ DATABASE_URL: "x", METUBE_URL: "metube:8081" }), /METUBE_URL/));
});

describe("누가 쓸 수 있나", () => {
  it("관리자에게만 보이고 열린다", async () => {
    const guest = t.browser();
    assert.doesNotMatch(await guest.text("/tools"), /youtube-audio/);
    assert.doesNotMatch(await guest.text("/sitemap.xml"), /youtube-audio/);
    assert.match((await guest.req(PAGE)).headers.get("location")!, /login\?next=%2Ftools%2Fyoutube-audio/);
    assert.equal((await start(guest, { link: link("jNQXAC9IVRw") }, "x")).status, 401);
    for (const who of ["member", "writer"] as const) {
      const b = t.browser();
      await b.login(who);
      assert.doesNotMatch(await b.text("/tools"), /youtube-audio/);
      await b.text(PAGE, 404);
      assert.equal((await start(b, { link: link("jNQXAC9IVRw") })).status, 403);
    }
    assert.match(await brand.text("/tools"), /youtube-audio[\s\S]*관리자만/);
    assert.match(await brand.text(PAGE), /음원 추출하기/);
    assert.equal(mt.adds.length, 0);
  });
  it("토큰이나 출처가 틀리면 맡기지 않는다", async () => {
    assert.equal((await start(brand, { link: link("jNQXAC9IVRw") }, "wrong")).status, 403);
    assert.equal((await start(brand, { link: link("jNQXAC9IVRw") }, undefined, "https://evil.example")).status, 403);
    assert.equal(mt.adds.length, 0);
  });
  it("관리 화면에서 끄면 관리자에게도 닫힌다", async () => {
    await brand.post("/admin/tools", { tool: ["youtube-audio", "svg-image"], on: ["svg-image"] });
    await brand.text(PAGE, 404);
    assert.equal((await start(brand, { link: link("jNQXAC9IVRw") })).status, 404);
    await brand.post("/admin/tools", { tool: ["youtube-audio", "svg-image"], on: ["svg-image", "youtube-audio"] });
  });
  it("연결하지 않았으면 이유를 보여 준다", async () => {
    const m = createMetube(null);
    after(() => m.close());
    await assert.rejects(m.start("u", "x", { format: "mp3", quality: "192" }), /연결되지 않았/);
  });
});

describe("추출", () => {
  it("음원을 한 번 보내고 서버에서 지운다", async () => {
    const id = await idOf(await start(brand, { link: "https://www.youtube.com/watch?v=jNQXAC9IVRw&list=PL1", format: "mp3", quality: "320" }));
    assert.deepEqual(await end(brand, id), { status: 200, state: "done", percent: 100, title: "봄날의 산책 / 피아노 연주" });
    const { custom_name_prefix, ...sent } = mt.adds.at(-1)!;
    assert.equal(custom_name_prefix, id);
    assert.deepEqual(sent, { url: "https://www.youtube.com/watch?v=jNQXAC9IVRw", download_type: "audio", format: "mp3", quality: "320", audio_tags: "with_cover", auto_start: true });
    // 다른 관리자는 번호를 알아도 볼 수 없다
    const admin = t.browser();
    await admin.login("admin");
    assert.equal((await admin.req(`${PAGE}/jobs/${id}/file`)).status, 404);
    assert.equal(mt.files.size, 1);
    const f = await brand.req(`${PAGE}/jobs/${id}/file`);
    assert.deepEqual([f.status, f.headers.get("content-type"), f.headers.get("x-tool-ext"), f.headers.get("cache-control")], [200, "audio/mpeg", "mp3", "private, no-store"]);
    assert.deepEqual(Buffer.from(await f.arrayBuffer()), tone());
    await until(() => mt.files.size === 0 && mt.done.size === 0);
    assert.equal((await brand.req(`${PAGE}/jobs/${id}/file`)).status, 404);
  });
  it("M4A 는 다시 압축하지 않게 맡기고, 틀린 주소와 옵션은 거절한다", async () => {
    const n = mt.adds.length;
    assert.equal((await start(brand, { link: "https://example.com/a.mp4" })).status, 422);
    assert.equal((await start(brand, { link: ["x"] })).status, 422);
    assert.equal((await start(brand, { link: link("jNQXAC9IVRw"), format: "wav" })).status, 422);
    assert.equal(mt.adds.length, n);
    const id = await idOf(await start(brand, { link: link("m4aaaaaaaaa"), format: "m4a", quality: "128" }));
    await end(brand, id);
    assert.deepEqual([mt.adds.at(-1)!.format, mt.adds.at(-1)!.quality], ["m4a", "best"]);
    assert.equal((await brand.req(`${PAGE}/jobs/${id}/file`)).headers.get("content-type"), "audio/mp4");
  });
  it("안 되는 영상은 이유를 알리고 흔적을 지운다", async () => {
    mt.videos = { privateeeee: { addError: "ERROR: [youtube] x: Private video. Sign in" }, botbotbotbo: { msg: "warn\nERROR: Sign in to confirm you're not a bot" }, longlonglon: { duration: 7201 }, livelivelive: {}, livelivelil: { live_status: "is_live" } };
    for (const [v, why] of [["privateeeee", /비공개/], ["botbotbotbo", /서버의 요청을 막았/], ["longlonglon", /2시간이 넘는/], ["livelivelil", /생방송/]] as const) {
      const r = await end(brand, await idOf(await start(brand, { link: link(v) })));
      assert.equal(r.status, 422);
      assert.match(r.error!, why);
    }
    await until(() => mt.queue.size === 0 && mt.done.size === 0 && mt.files.size === 0);
  });
  it("같은 영상과 네 번째 작업은 기다리게 하고, 화면을 닫으면 멈춘다", async () => {
    mt.hold = true;
    const ids: string[] = [];
    for (const v of ["aaaaaaaaaa1", "aaaaaaaaaa2", "aaaaaaaaaa3"]) ids.push(await idOf(await start(brand, { link: link(v) })));
    assert.equal((await start(brand, { link: link("aaaaaaaaaa1") })).status, 409);
    assert.equal((await start(brand, { link: link("aaaaaaaaaa4") })).status, 503);
    await until(() => mt.queue.size === 3);
    for (const id of ids) assert.equal((await brand.req(`${PAGE}/jobs/${id}`, { method: "DELETE", headers: { origin: t.origin, "x-csrf-token": await brand.csrf() } })).status, 204);
    assert.equal(mt.queue.size, 0);
    mt.hold = false;
  });
  it("아무도 찾지 않는 작업과 포탈이 꺼지기 전의 작업을 지운다", async () => {
    const m = createMetube(mt.origin, () => {}, { idle: 80, total: 60_000, sweep: 20 });
    await m.start("u", "https://www.youtube.com/watch?v=idleidleidl", { format: "mp3", quality: "192" });
    await until(() => mt.files.size === 1);
    await until(() => mt.files.size === 0 && mt.done.size === 0);
    m.close();
    const old = createMetube(mt.origin);
    await old.start("u", "https://www.youtube.com/watch?v=oldoldoldol", { format: "mp3", quality: "192" });
    old.close();
    await until(() => mt.files.size === 1);
    const id = await idOf(await start(brand, { link: link("newnewnewne") }));
    assert.equal(mt.done.has("https://www.youtube.com/watch?v=oldoldoldol"), false);
    await end(brand, id);
    await (await brand.req(`${PAGE}/jobs/${id}/file`)).arrayBuffer();
  });
});
