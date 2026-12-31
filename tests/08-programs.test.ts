// 여러 설치 파일 올리기: 이름에서 버전 읽기, 초안으로 묶기, 대표 파일, 기본 버전
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { compareVersions, fileKind, isPrerelease, primaryFirst, shouldReplace, versionInName } from "../src/lib/release-name.ts";
import { startTestApp } from "./support/harness.ts";

const t = await startTestApp();
const [ops, writer, guest] = [t.browser(), t.browser(), t.browser()];
await ops.login("brand");
await writer.login("writer");
const itemId = async (slug: string) => (await t.pool.query(`SELECT id FROM items WHERE slug = $1`, [slug])).rows[0].id as string;
const player = await itemId("nunu-player");
const exe = (s: string) => Buffer.from(`MZ ${s}`);
const zip = (s: string) => Buffer.from(`PK\x03\x04${s}`, "latin1");
const send = (name: string, version: string, body: Buffer, who = ops, item = player) => who.upload(`/admin/items/${item}/files?${new URLSearchParams({ name, version })}`, body);
const stored = () => ["releases", "tmp"].flatMap((d) => fs.readdirSync(path.join(t.dataDir, d))).length;
const publish = async (id: string) => {
  for (const action of ["review", "publish"]) await ops.post(`/admin/releases/${id}/status`, { action });
};
const current = async () => (await t.pool.query(`SELECT r.version FROM items i LEFT JOIN releases r ON r.id = i.current_release_id WHERE i.id = $1`, [player])).rows[0].version;

describe("파일 이름 읽기", () => {
  it("버전", () => {
    for (const [name, want] of Object.entries({
      "POSID-1.5.0.exe": "1.5.0", "POSID-v1.5.0.exe": "1.5.0", "POSID_1.5.0.zip": "1.5.0", "POSID Setup 1.5.0.exe": "1.5.0", "NuniTrack-v0.9.1.apk": "0.9.1", "tool-1.2.7z": "1.2",
      "누니 스튜디오 2.0.0-beta.2.exe": "2.0.0-beta2", "a_1.0_rc1.zip": "1.0-rc1", "app-win10-3.1.4.1.msi": "3.1.4.1", "POSID-final.exe": null, "app-x64.exe": null,
    })) assert.equal(versionInName(name), want, name);
  });
  it("앞뒤와 시험판, 기본 버전 규칙", () => {
    const sorted = ["1.10.0", "1.9.0", "1.10.0-beta2", "1.10.0-rc1", "1.10"].sort((a, b) => compareVersions(a, b)!);
    assert.deepEqual(sorted, ["1.9.0", "1.10.0-beta2", "1.10.0-rc1", "1.10.0", "1.10"]);
    assert.equal(compareVersions("1.0", "봄"), null);
    assert.ok(isPrerelease("v2.0-beta") && !isPrerelease("2.0"));
    for (const [now, next, want] of [[null, "1.0-beta", true], ["1.0", "1.1", true], ["1.1", "1.0", false], ["1.0", "2.0-rc1", false], ["2.0-rc1", "1.0", true], ["봄", "여름", true]] as [string | null, string, boolean][]) assert.equal(shouldReplace(now, next), want, `${now} ${next}`);
  });
  it("종류와 대표 파일", () => {
    const f = (filename: string, is_primary = false) => ({ filename, is_primary });
    assert.deepEqual(primaryFirst(["a-source-1.0.zip", "a-1.0.pdf", "a-portable-1.0.zip", "a-1.0.exe", "a-setup-1.0.exe"].map((x) => f(x))).map((x) => fileKind(x.filename).label), ["Windows 설치 파일", "Windows 실행 파일", "무설치판", "소스 코드", "설명서"]);
    assert.equal(primaryFirst([f("a-setup.exe"), f("a-portable.zip", true)])[0]!.filename, "a-portable.zip");
    assert.equal(fileKind("codec-pack.zip").label, "압축 파일");
  });
});

describe("여러 파일 올리기", () => {
  const analyze = async (names: unknown, who = ops) => who.req(`/admin/items/${player}/analyze`, { method: "POST", body: JSON.stringify({ names }), headers: { origin: t.origin, "content-type": "application/json", "x-csrf-token": await who.csrf(), accept: "application/json" } });
  const release = async (version: string) => (await t.pool.query(`SELECT id, status FROM releases WHERE item_id = $1 AND version = $2`, [player, version])).rows[0];

  it("배포 권한이 없으면 확인도 올리기도 할 수 없다", async () => {
    assert.equal((await analyze(["a.exe"], writer)).status, 403);
    assert.equal((await send("a-1.0.0.exe", "1.0.0", exe("x"), writer)).status, 403);
    assert.equal(stored(), 0);
  });
  it("이름을 확인해 버전, 종류, 막힌 이유를 알려 준다", async () => {
    const { files } = (await (await analyze(["player-setup-1.4.0.exe", "player.exe", "notes.txt", "a<b>-1.0.exe"])).json()) as { files: any[] };
    assert.deepEqual(files.map((f) => [f.version, f.kind, Boolean(f.error)]), [["1.4.0", "Windows 설치 파일", false], ["", "Windows 실행 파일", false], ["", "", true], ["1.0", "Windows 실행 파일", true]]);
    assert.equal((await analyze("x")).status, 422);
    assert.equal((await analyze(Array(31).fill("a.exe"))).status, 422);
  });
  it("같은 버전끼리 초안 하나로 묶고 방문자에게는 보이지 않는다", async () => {
    for (const [n, v, b] of [["player-1.4.0-source.zip", "1.4.0", zip("s")], ["player-setup-1.4.0.exe", "v1.4.0", exe("setup")], ["player-1.3.0.exe", "1.3.0", exe("old")]] as [string, string, Buffer][]) assert.equal((await send(n, v, b)).status, 200, n);
    const { rows } = await t.pool.query(`SELECT r.version, r.status, count(f.id)::int AS files FROM releases r JOIN release_files f ON f.release_id = r.id WHERE r.item_id = $1 GROUP BY r.id ORDER BY r.version`, [player]);
    assert.deepEqual(rows, [{ version: "1.3.0", status: "draft", files: 1 }, { version: "1.4.0", status: "draft", files: 2 }]);
    assert.doesNotMatch(await guest.text("/downloads/nunu-player"), /player-setup/);
  });
  it("동시에 올려도 버전이 둘로 나뉘지 않는다", async () => {
    const got = await Promise.all(["a", "b", "c"].map((x) => send(`player-${x}-0.1.0.exe`, "0.1.0", exe(x))));
    assert.deepEqual(got.map((r) => r.status), [200, 200, 200]);
    assert.equal(new Set(await Promise.all(got.map(async (r) => ((await r.json()) as any).release))).size, 1);
  });
  it("거절한 파일은 남기지 않는다", async () => {
    const before = stored();
    for (const [n, v, b, status] of [["player-setup-1.4.0.exe", "1.4.0", exe("again"), 409], ["player-9.0.0.exe", "9.0.0", Buffer.from("not exe"), 422], ["player-9.0.0.txt", "9.0.0", exe("x"), 422], ["player.exe", "", exe("x"), 422]] as [string, string, Buffer, number][]) {
      assert.equal((await send(n, v, b)).status, status, n);
    }
    assert.equal((await send("x-1.0.0.exe", "1.0.0", exe("x"), ops, await itemId("weather"))).status, 404);
    assert.equal(stored(), before);
    assert.equal(await release("9.0.0"), undefined);
  });
  it("크기 제한은 없고, 서버에 둘 곳이 없을 때만 이유와 함께 거절한다", async () => {
    const big = Buffer.concat([exe(""), Buffer.alloc(5 * 1024 * 1024)]);
    const free = t.ctx.storage.freeBytes;
    const before = stored();
    t.ctx.storage.freeBytes = async () => 2 * 1024 ** 3 + 1024;
    const r = await send("big-9.0.0.exe", "9.0.0", big);
    assert.equal(r.status, 409);
    assert.match(((await r.json()) as any).error, /서버 디스크가 부족합니다\. 파일은 5\.0 MB인데 지금 받을 수 있는 크기는 1\.0 KB/);
    assert.equal(stored(), before);
    t.ctx.storage.freeBytes = free;
    assert.equal((await send("big-9.1.0.exe", "9.1.0", big)).status, 200);
    assert.doesNotMatch(await ops.text(`/admin/items/${player}`), /최대/);
  });
  it("공개하면 대표 파일이 버튼으로 나오고, 대표를 바꿀 수 있다", async () => {
    const r = await release("1.4.0");
    await publish(r.id);
    const button = /class="btn primary" href="([^"]+)" rel="nofollow">([^<]+) 받기/;
    let m = button.exec(await guest.text("/downloads/nunu-player"))!;
    assert.equal(m[2], "player-setup-1.4.0.exe");
    assert.equal(await (await guest.req(m[1]!)).text(), "MZ setup");
    const src = (await t.pool.query(`SELECT id FROM release_files WHERE filename = 'player-1.4.0-source.zip'`)).rows[0].id;
    assert.equal((await writer.post(`/admin/releases/${r.id}/files/${src}/primary`)).status, 403);
    assert.equal((await ops.post(`/admin/releases/${(await release("1.3.0")).id}/files/${src}/primary`)).status, 404);
    assert.equal((await ops.post(`/admin/releases/${r.id}/files/${src}/primary`)).status, 303);
    m = button.exec(await guest.text("/downloads/nunu-player"))!;
    assert.equal(m[2], "player-1.4.0-source.zip");
    assert.equal((await send("extra-1.4.0.exe", "1.4.0", exe("x"))).status, 409);
  });
  it("낮은 버전이나 시험판을 공개해도 기본 버전은 그대로다", async () => {
    await publish((await release("1.3.0")).id);
    await send("player-setup-2.0.0-beta1.exe", "2.0.0-beta1", exe("beta"));
    await publish((await release("2.0.0-beta1")).id);
    assert.equal(await current(), "1.4.0");
    const html = await guest.text("/downloads/nunu-player");
    assert.ok(html.indexOf("2.0.0-beta1 (시험판)") > 0 && html.indexOf("2.0.0-beta1 (시험판)") < html.indexOf("<summary>1.3.0"));
    await send("player-setup-1.5.0.exe", "1.5.0", exe("new"));
    await publish((await release("1.5.0")).id);
    assert.equal(await current(), "1.5.0");
  });
});
