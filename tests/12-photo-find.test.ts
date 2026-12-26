// 스캔에서 사진 찾기: 자리와 기울기를 아는 가짜 스캔을 만들어 찾은 값과 비교한다
import assert from "node:assert/strict";
import { it } from "node:test";
import sharp from "sharp";
// @ts-expect-error 브라우저용 파일이라 타입이 없다
import { FIND_SIDE, findPhotos } from "../public/tools/photo-find.js";
import { landscape, scan, type Placed, type ScanOptions } from "./support/scan.ts";

interface Found { x: number; y: number; w: number; h: number; angle: number; doubt: boolean }
const photo = await landscape(900, 600);
const tall = await landscape(500, 700, ["#c96f4a", "#f0c38e"], "#5b4632");

async function find(photos: Placed[], o: ScanOptions = {}, options = {}): Promise<Found[]> {
  const width = o.width ?? 1240;
  const jpeg = await (await scan(photos, o)).jpeg({ quality: 85 }).toBuffer();
  const { data, info } = await sharp(jpeg).resize({ width: FIND_SIDE, height: FIND_SIDE, fit: "inside" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const k = width / info.width;
  return findPhotos({ data, width: info.width, height: info.height }, options).map((p: Found) => ({ ...p, x: p.x * k, y: p.y * k, w: p.w * k, h: p.h * k }));
}
function same(found: Found[], photos: Placed[], cutFrame = true, tol = 5) {
  assert.equal(found.length, photos.length);
  photos.forEach((p, i) => {
    const f = found[i]!;
    const edge = cutFrame ? (p.frame ?? 0) * 2 : 0;
    const say = `${JSON.stringify(f)} != ${JSON.stringify({ ...p, image: undefined })}`;
    assert.ok(Math.abs(f.angle - p.angle) < 0.15, say);
    assert.ok(Math.abs(f.w - (p.w - edge)) <= tol && Math.abs(f.h - (p.h - edge)) <= tol, say);
    assert.ok(Math.abs(f.x - p.x) <= tol && Math.abs(f.y - p.y) <= tol, say);
    assert.equal(f.doubt, false, say);
  });
}

it("비뚤어진 사진 한 장의 자리와 기울기를 찾는다", async () => {
  for (const angle of [0, 0.4, -2.3, 7, -18]) {
    const p = { image: photo, x: 600, y: 700, w: 720, h: 480, angle };
    same(await find([p]), [p]);
  }
});
it("바탕이 회색이거나 누렇거나 어두워도 찾는다", async () => {
  const p = { image: photo, x: 600, y: 700, w: 720, h: 480, angle: 3.2 };
  for (const paper of [[255, 255, 255], [226, 227, 224], [250, 245, 228], [28, 28, 30]] as [number, number, number][]) same(await find([p], { paper, noise: 4 }), [p]);
});
it("여러 장을 위에서부터 왼쪽, 오른쪽 순서로 나눈다", async () => {
  const photos = [
    { image: photo, x: 320, y: 330, w: 460, h: 307, angle: -3 },
    { image: tall, x: 900, y: 380, w: 380, h: 532, angle: 2 },
    { image: tall, x: 320, y: 1150, w: 380, h: 532, angle: 0 },
    { image: photo, x: 880, y: 1200, w: 520, h: 347, angle: 11 },
  ];
  same(await find(photos), photos);
});
it("모서리가 맞닿은 사진도 나눈다", async () => {
  const photos = [
    { image: photo, x: 380, y: 400, w: 600, h: 400, angle: 4 },
    { image: tall, x: 868, y: 893, w: 420, h: 588, angle: -5 },
  ];
  const got = await find(photos, { shadow: 0 });
  assert.equal(got.length, 2);
  got.forEach((g, i) => assert.ok(Math.abs(g.angle - photos[i]!.angle) < 0.3 && Math.abs(g.w - photos[i]!.w) < 10));
});
it("스캔 모서리에 붙인 사진을 찾는다", async () => {
  const p = { image: photo, x: 360, y: 240, w: 720, h: 480, angle: 0 };
  same(await find([p]), [p]);
});
it("흰 테두리는 고른 대로 없애거나 남긴다", async () => {
  const p = { image: photo, x: 600, y: 700, w: 760, h: 520, angle: 2.5, frame: 26 };
  same(await find([p]), [p]);
  const kept = (await find([p], {}, { frame: false }))[0]!;
  assert.ok(kept.w > 735 && kept.h > 495, JSON.stringify(kept));
});
it("흰 배경의 증명사진은 테두리로 잘못 알고 자르지 않는다", async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 70 90" width="350" height="450"><rect width="70" height="90" fill="#dfe3e8"/><path d="M8 90Q10 62 35 60T62 90Z" fill="#26324a"/><circle cx="35" cy="38" r="17" fill="#e0b493"/><path d="M17 38Q16 16 35 17T53 38Q48 26 35 27T17 38Z" fill="#2b211d"/></svg>`;
  const p = { image: await sharp(Buffer.from(svg)).png().toBuffer(), x: 500, y: 500, w: 350, h: 450, angle: 1.5 };
  same(await find([p]), [p]);
});
it("사진 한가운데가 바탕과 같은 흰색이어도 한 장으로 본다", async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="700" height="500"><rect width="700" height="500" fill="#f7f7f5"/><rect width="700" height="150" fill="#35557a"/><rect y="330" width="700" height="170" fill="#54422f"/></svg>`;
  const p = { image: await sharp(Buffer.from(svg)).png().toBuffer(), x: 600, y: 700, w: 700, h: 500, angle: 2 };
  const got = await find([p], { shadow: 0 });
  assert.equal(got.length, 1);
  assert.ok(Math.abs(got[0]!.h - 500) < 6, JSON.stringify(got));
  assert.equal((await find([{ ...p, angle: 0 }], { shadow: 0 }, { single: true })).length, 1);
});
it("빈 용지, 먼지와 가는 줄, 여백이 없는 스캔에서는 찾지 않는다", async () => {
  assert.deepEqual(await find([]), []);
  const checks = `<svg xmlns="http://www.w3.org/2000/svg" width="620" height="877"><rect width="620" height="877" fill="#7a5a3a"/>${[...Array(150).keys()].map((i) => `<rect x="${(i % 10) * 62}" y="${Math.floor(i / 10) * 59}" width="62" height="59" fill="hsl(${i * 47} 50% ${20 + ((i * 7) % 60)}%)"/>`).join("")}</svg>`;
  const dust = [...Array(12).keys()].map((i) => ({ image: tall, x: 100 + i * 90, y: 200 + i * 110, w: 14, h: 14, angle: 0 }));
  assert.deepEqual(await find([...dust, { image: tall, x: 600, y: 900, w: 1000, h: 5, angle: 0 }]), []);
  assert.deepEqual(await find([{ image: await sharp(Buffer.from(checks)).png().toBuffer(), x: 620, y: 877, w: 1240, h: 1754, angle: 0 }]), []);
});
