// 03단계: 서비스·다운로드 등록, PWA 안내, 버전 공개·중지
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import sharp from "sharp";
import { startTestApp } from "./support/harness.ts";

const t = await startTestApp();
const [ops, writer, guest] = [t.browser(), t.browser(), t.browser()];
await ops.login("brand");
await writer.login("writer");

const exe = (text: string) => Buffer.concat([Buffer.from("MZ"), Buffer.from(text)]);
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
const idOf = async (slug: string) => (await t.pool.query(`SELECT id FROM items WHERE slug = $1`, [slug])).rows[0].id as string;
const lastPath = (r: Response) => /([0-9a-f-]{36})/.exec(r.headers.get("location") ?? "")?.[1] ?? "";

describe("서비스 카탈로그", () => {
  it("처음 자료: 서비스 5개, 다운로드 3개. 주소를 확인한 서비스만 공개한다", async () => {
    const { rows } = await t.pool.query(`SELECT kind, name, status FROM items ORDER BY kind DESC, sort`);
    assert.deepEqual(rows.map((r) => `${r.kind} ${r.name} ${r.status}`), [
      "service 이야기가 있는 날씨 published",
      "service 이야기가 있는 스톡 published",
      "service 길담 스튜디오 published",
      "service 누니 Pops published",
      "service 누니 모아 published",
      "download 누니 스튜디오 published",
      "download PDF 비교 published",
      "download nunu player published",
    ]);
    const list = await guest.text("/services");
    assert.match(list, /길담 스튜디오[\s\S]*누니 Pops/);
    assert.match(await guest.text("/services/pops"), /누니 ID 로그인이 필요합니다/);
  });

  it("운영자가 6번째 서비스를 코드 수정 없이 등록·미리보기·공개·정렬·중지한다", async () => {
    const icon = (await (await ops.upload("/admin/images?name=i.png", await sharp({ create: { width: 64, height: 64, channels: 4, background: "#fc6719" } }).png().toBuffer(), "image/png")).json()) as { id: string };
    const r = await ops.post("/admin/services/new", { name: "여섯째 서비스", slug: "sixth", tagline: "새로 만든 서비스", public_url: "https://sixth.example.com/", icon_id: icon.id });
    assert.equal(r.status, 303);
    const id = lastPath(r);
    await guest.text("/services/sixth", 404);
    assert.equal((await guest.req(`/media/${icon.id}`)).status, 404);
    assert.match(await ops.text(`/admin/items/${id}/preview`), /새로 만든 서비스/);
    await ops.post(`/admin/items/${id}/status`, { to: "published" });
    assert.match(await guest.text("/services/sixth"), /href="https:\/\/sixth\.example\.com\/">바로 열기/);
    assert.equal((await guest.req(`/media/${icon.id}`)).status, 200);
    assert.match(await guest.text("/"), /여섯째 서비스/);

    const ids = (await t.pool.query(`SELECT id FROM items WHERE kind = 'service' ORDER BY sort`)).rows.map((x) => x.id as string);
    await ops.post("/admin/services/order", { id: [id, ...ids.filter((x) => x !== id)] });
    const list = await guest.text("/services");
    assert.ok(list.indexOf("여섯째 서비스") < list.indexOf("이야기가 있는 날씨"));

    await ops.post(`/admin/items/${id}/status`, { to: "hidden" });
    await guest.text("/services/sixth", 404);
    assert.equal((await guest.req(`/media/${icon.id}`)).status, 404);
  });

  it("https 가 아닌 주소와 빈 주소로는 공개하지 못한다", async () => {
    for (const public_url of ["http://a.example", "javascript:alert(1)", "https://user:pw@a.example"]) {
      assert.equal((await ops.post("/admin/services/new", { name: "x", public_url })).status, 422, public_url);
    }
    const id = lastPath(await ops.post("/admin/services/new", { name: "주소 없음", slug: "no-address" }));
    assert.equal((await ops.post(`/admin/items/${id}/status`, { to: "published" })).status, 409);
    await guest.text("/services/no-address", 404);
  });

  it("앱 설치 안내는 지원을 확인한 서비스에만 나온다", async () => {
    const yes = await guest.text("/services/weather");
    assert.match(yes, /앱처럼 설치하기/);
    assert.match(yes, /웹 앱으로 열기/);
    assert.doesNotMatch(await guest.text("/services/stock"), /앱처럼 설치하기/);
    // 포탈 자체는 설치 앱이 아니다
    assert.doesNotMatch(yes, /rel="manifest"|serviceWorker|<iframe/);
  });

  it("배포 권한이 없으면 등록·공개·파일 올리기를 모두 못 한다", async () => {
    const id = await idOf("pops");
    assert.equal((await writer.post("/admin/services/new", { name: "x" })).status, 403);
    assert.equal((await writer.post(`/admin/items/${id}/status`, { to: "published" })).status, 403);
    assert.equal((await writer.post(`/admin/items/${id}`, { name: "x" })).status, 403);
    assert.equal((await writer.upload(`/admin/releases/${crypto.randomUUID()}/files?name=a.exe`, exe("x"))).status, 403);
  });
});

describe("배포 버전", () => {
  async function draft(slug: string, version: string): Promise<string> {
    const r = await ops.post(`/admin/items/${await idOf(slug)}/releases`, { version, released_on: "2026-12-25", changelog: `${version} 변경 내용` });
    assert.equal(r.status, 303);
    return lastPath(r);
  }
  const act = (id: string, action: string) => ops.post(`/admin/releases/${id}/status`, { action });
  const status = async (id: string) => (await t.pool.query(`SELECT status FROM releases WHERE id = $1`, [id])).rows[0].status;
  async function addFile(id: string, name: string, body: Buffer, sum = "") {
    const r = await ops.upload(`/admin/releases/${id}/files?name=${encodeURIComponent(name)}&sha256=${sum}`, body);
    return { status: r.status, ...((await r.json()) as { id: string; error?: string }) };
  }

  it("초안 → 검토 → 공개 → 배포 중지, 이전 버전 복귀는 직접 고른다", async () => {
    assert.match(await guest.text("/downloads/nunu-player"), /받을 수 있는 설치 파일이 없습니다/);
    const v1 = await draft("nunu-player", "1.0.0");
    assert.match((await act(v1, "review")).headers.get("location")!, /error=nofile/);
    assert.match((await act(v1, "publish")).headers.get("location")!, /error=state/);
    const body = exe("version one");
    const f1 = await addFile(v1, "nunu player 1.0.0.exe", body, sha(body));
    assert.equal(f1.status, 200);
    assert.equal((await guest.req(`/downloads/file/${f1.id}`)).status, 404);
    await act(v1, "review");
    assert.equal((await addFile(v1, "late.exe", exe("x"))).status, 409, "검토 중에는 파일을 바꿀 수 없다");
    assert.equal((await guest.req(`/downloads/file/${f1.id}`)).status, 404);
    await act(v1, "publish");

    const page = await guest.text("/downloads/nunu-player");
    assert.match(page, /1\.0\.0 변경 내용/);
    assert.ok(page.includes(sha(body)));
    const dl = await guest.req(`/downloads/file/${f1.id}`);
    assert.equal(dl.status, 200);
    assert.match(dl.headers.get("content-disposition")!, /attachment; filename="nunu player 1\.0\.0\.exe"/);
    assert.ok(Buffer.from(await dl.arrayBuffer()).equals(body));

    const v2 = await draft("nunu-player", "1.1.0");
    const f2 = await addFile(v2, "nunu-player-1.1.0.exe", exe("version two"));
    await act(v2, "review");
    await act(v2, "publish");
    assert.match(await guest.text("/downloads"), /버전 1\.1\.0/);

    await act(v2, "withdraw");
    assert.equal((await guest.req(`/downloads/file/${f2.id}`)).status, 410, "중지한 버전은 직접 주소로도 막힌다");
    const after = await guest.text("/downloads/nunu-player");
    assert.match(after, /받을 수 있는 설치 파일이 없습니다/, "이전 버전으로 저절로 돌아가지 않는다");
    assert.ok(!after.includes(f2.id));
    await act(v1, "current");
    assert.match(await guest.text("/downloads"), /버전 1\.0\.0/);

    assert.equal((await ops.post(`/admin/releases/${v2}/delete`)).status, 409, "공개했던 버전은 지우지 않는다");
    // 프로그램 소개를 내리면 파일도 닫힌다
    const item = await idOf("nunu-player");
    await ops.post(`/admin/items/${item}/status`, { to: "hidden" });
    assert.notEqual((await guest.req(`/downloads/file/${f1.id}`)).status, 200);
    await ops.post(`/admin/items/${item}/status`, { to: "published" });
    assert.equal((await guest.req(`/downloads/file/${f1.id}`)).status, 200);
  });

  it("저장된 파일이 바뀌었으면 공개하지 않는다", async () => {
    const v = await draft("pdf-compare", "1.2.0");
    const f = await addFile(v, "pdf-compare.exe", exe("original"));
    await act(v, "review");
    fs.writeFileSync(path.join(t.dataDir, "releases", f.id), exe("tampered"));
    assert.match((await act(v, "publish")).headers.get("location")!, /error=verify/);
    assert.equal(await status(v), "review");
    assert.equal((await guest.req(`/downloads/file/${f.id}`)).status, 404);
  });

  it("형식·검증값·크기·이름이 맞지 않는 파일을 거부하고 찌꺼기를 남기지 않는다", async () => {
    const v = await draft("nuni-studio", "0.1.0");
    const dir = path.join(t.dataDir, "releases");
    const before = fs.readdirSync(dir).length;
    assert.equal((await addFile(v, "a.sh", exe("x"))).status, 422);
    assert.equal((await addFile(v, "a.exe", Buffer.from("PK not exe"))).status, 422);
    assert.equal((await addFile(v, "a.exe", exe("x"), "0".repeat(64))).status, 422);
    assert.equal((await addFile(v, "../a.exe", exe("x"))).status, 422);
    // 서버가 받기를 멈추고 연결을 끊으므로, 413 을 읽거나 연결이 끊긴다
    const t0 = Date.now();
    const big = await addFile(v, "big.exe", exe("x".repeat(3 * 1024 * 1024))).catch(() => ({ status: 413 }));
    assert.equal(big.status, 413);
    assert.ok(Date.now() - t0 < 5000);
    assert.equal((await t.pool.query(`SELECT count(*) AS n FROM release_files WHERE filename = 'big.exe'`)).rows[0].n, 0);
    assert.equal(fs.readdirSync(dir).length, before);
    assert.equal(fs.readdirSync(path.join(t.dataDir, "tmp")).length, 0);
    assert.equal((await addFile(v, "a.exe", exe("x"))).status, 200);
    assert.equal((await addFile(v, "a.exe", exe("y"))).status, 409);
    assert.equal((await ops.post(`/admin/items/${await idOf("nuni-studio")}/releases`, { version: "0.1.0", released_on: "2026-12-25" })).status, 409);
    assert.equal((await ops.post(`/admin/releases/${v}/delete`)).status, 303);
    assert.equal(fs.readdirSync(dir).length, before);
  });

  it("다른 프로그램의 버전은 기본 버전이 될 수 없다", async () => {
    const other = (await t.pool.query(`SELECT r.id FROM releases r JOIN items i ON i.id = r.item_id WHERE i.slug = 'nunu-player' LIMIT 1`)).rows[0].id;
    await assert.rejects(t.pool.query(`UPDATE items SET current_release_id = $1 WHERE slug = 'pdf-compare'`, [other]), /items_current_release/);
  });
});

describe("로그인 설정이 없을 때", () => {
  it("공개 화면은 그대로 열리고 로그인만 안내 화면을 보인다", async () => {
    const off = await startTestApp({ login: false });
    const b = off.browser();
    await b.text("/");
    await b.text("/services/weather");
    await b.text("/auth/nuni/login", 503);
    await b.text("/auth/nuni/callback?code=a&state=b", 400);
  });
});
