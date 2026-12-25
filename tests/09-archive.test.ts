// 설치 파일의 원본 보관소(NAS): 저장, 끊김, 공개 유지, 배포 중지와 복원
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { startTestApp } from "./support/harness.ts";

const base = fs.mkdtempSync(path.join(os.tmpdir(), "nuni-nas-"));
const nas = path.join(base, "programs");
fs.mkdirSync(nas);
after(() => fs.rmSync(base, { recursive: true, force: true }));
const t = await startTestApp({ env: { RELEASE_ARCHIVE_DIR: nas } });
const [ops, guest] = [t.browser(), t.browser()];
await ops.login("brand");
const player = (await t.pool.query(`SELECT id FROM items WHERE slug = 'nunu-player'`)).rows[0].id as string;
const exe = (s: string) => Buffer.from(`MZ ${s}`);
const send = (name: string, version: string, body: Buffer) => ops.upload(`/admin/items/${player}/files?${new URLSearchParams({ name, version })}`, body);
const act = (id: string, action: string) => ops.post(`/admin/releases/${id}/status`, { action });
const local = () => ["releases", "tmp"].flatMap((d) => fs.readdirSync(path.join(t.dataDir, d)));
const tree = () => (fs.existsSync(nas) ? fs.readdirSync(nas, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(nas, path.join(e.parentPath, e.name))).sort() : []);
const status = async (id: string) => (await t.pool.query(`SELECT status FROM releases WHERE id = $1`, [id])).rows[0].status;
const unplug = () => fs.renameSync(nas, `${nas}-off`);
const plug = () => fs.renameSync(`${nas}-off`, nas);

describe("원본 보관소", () => {
  let id = "";
  let link = "";
  const original = "nunu-player/1.0.0/player-setup-1.0.0.exe";
  it("올리면 NAS 에 알아보기 쉬운 이름으로, 서버에 사본으로 둔다", async () => {
    const r = await send("player-setup-1.0.0.exe", "1.0.0", exe("one"));
    assert.equal(r.status, 200);
    id = ((await r.json()) as any).release;
    assert.deepEqual(tree(), [original]);
    assert.equal(fs.readFileSync(path.join(nas, original), "utf8"), "MZ one");
    assert.equal(local().length, 1);
  });
  it("NAS 가 끊기면 올리기는 이유와 함께 실패하고, 서버에도 폴더에도 남기지 않는다", async () => {
    unplug();
    const r = await send("player-setup-1.1.0.exe", "1.1.0", exe("two"));
    assert.equal(r.status, 409);
    assert.match(((await r.json()) as any).error, /NAS 에 저장하지 못했습니다/);
    assert.equal(local().length, 1);
    assert.equal(fs.existsSync(nas), false);
    assert.equal((await t.pool.query(`SELECT 1 FROM releases WHERE version = '1.1.0'`)).rowCount, 0);
    plug();
  });
  it("공개한 파일은 NAS 가 끊겨도 받을 수 있다", async () => {
    await act(id, "review");
    await act(id, "publish");
    link = /href="(\/downloads\/file\/[^"]+)"/.exec(await guest.text("/downloads/nunu-player"))![1]!;
    unplug();
    assert.equal(await guest.text(link), "MZ one");
    plug();
  });
  it("배포를 멈추면 서버의 사본만 지우고, 다시 공개할 때 원본에서 가져온다", async () => {
    await act(id, "withdraw");
    for (let i = 0; i < 50 && local().length; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual([local().length, tree()], [0, [original]]);
    assert.equal((await guest.req(link)).status, 410);
    assert.equal(await ops.text(link), "MZ one");
    await act(id, "review");
    unplug();
    assert.match((await act(id, "publish")).headers.get("location")!, /error=archive/);
    assert.equal(await status(id), "review");
    plug();
    fs.writeFileSync(path.join(nas, original), "MZ bad");
    assert.match((await act(id, "publish")).headers.get("location")!, /error=archive/);
    fs.writeFileSync(path.join(nas, original), "MZ one");
    await act(id, "publish");
    assert.equal(await status(id), "published");
    assert.equal(await guest.text(link), "MZ one");
  });
  it("원본이 상했으면 배포를 멈춰도 서버의 사본을 지우지 않는다", async () => {
    fs.writeFileSync(path.join(nas, original), "MZ bad");
    await act(id, "withdraw");
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(local().length, 1);
    fs.writeFileSync(path.join(nas, original), "MZ one");
  });
  it("초안의 파일을 지우면 원본과 빈 폴더도 지운다", async () => {
    const draft = ((await (await send("player-2.0.0.exe", "2.0.0", exe("x"))).json()) as any).release;
    assert.equal(tree().length, 2);
    await ops.post(`/admin/releases/${draft}/delete`);
    assert.deepEqual(tree(), [original]);
    assert.equal(fs.existsSync(path.join(nas, "nunu-player/2.0.0")), false);
  });
  it("보관소에 이미 있는 다른 파일을 덮어쓰지 않는다", async () => {
    fs.mkdirSync(path.join(nas, "nunu-player/3.0.0"), { recursive: true });
    fs.writeFileSync(path.join(nas, "nunu-player/3.0.0/player-3.0.0.exe"), "someone else");
    assert.equal((await send("player-3.0.0.exe", "3.0.0", exe("mine"))).status, 200);
    assert.equal(fs.readFileSync(path.join(nas, "nunu-player/3.0.0/player-3.0.0.exe"), "utf8"), "someone else");
    assert.equal(tree().filter((x) => /3\.0\.0\/player-3\.0\.0~[0-9a-f]{8}\.exe$/.test(x)).length, 1);
  });
});
