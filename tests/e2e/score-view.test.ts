// 실제 브라우저에서 직접 만든 짧은 멜로디와 PDF, 악보가 아닌 XML 을 확인한다
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { after, it } from "node:test";
import { chromium, type Page } from "playwright";
import sharp from "sharp";
import { startTestApp } from "../support/harness.ts";

const t = await startTestApp();
const browser = await chromium.launch({ env: { ...process.env, LC_ALL: "C.UTF-8" } as Record<string, string>, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
after(() => browser.close());

const STEPS = ["C", "D", "E", "F", "G", "A", "B", "C"];
function melodyXml() {
  const measures = [];
  for (let m = 0; m < 8; m++) {
    const notes = [0, 1, 2, 3].map((i) => {
      const at = (m + i) % 8;
      const step = STEPS[at];
      const octave = at === 7 ? 5 : 4;
      return `<note><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>1</duration><type>quarter</type></note>`;
    }).join("");
    const attr = m === 0 ? "<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>" : "";
    measures.push(`<measure number="${m + 1}">${attr}${notes}</measure>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0"><work><work-title>짧은 멜로디</work-title></work><part-list><score-part id="P1"><part-name>멜로디</part-name></score-part></part-list><part id="P1">${measures.join("")}</part></score-partwise>`;
}

function crc32(buf: Buffer) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return ~c >>> 0;
}
function mxl(xml: string) {
  const files = [
    { name: "META-INF/container.xml", data: Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><container><rootfiles><rootfile full-path="score.xml" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>`) },
    { name: "score.xml", data: Buffer.from(xml) },
  ];
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name);
    const comp = zlib.deflateRawSync(f.data);
    const crc = crc32(f.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, comp);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(comp.length, 20);
    cen.writeUInt32LE(f.data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += local.length + name.length + comp.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

function pdf() {
  const stream = "1 0 0 RG 3 w 40 80 160 90 re S\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 240] /Contents 4 0 R /Resources << >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ];
  let body = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(body));
    body += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const start = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n`;
  body += "0000000000 65535 f \n";
  for (let i = 1; i < offsets.length; i++) body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(body);
}

const xml = melodyXml();
const musicxml = { name: "짧은 멜로디.musicxml", mimeType: "application/vnd.recordare.musicxml+xml", buffer: Buffer.from(xml) };
const packed = { name: "연습곡.mxl", mimeType: "application/vnd.recordare.musicxml", buffer: mxl(xml) };
const sheet = { name: "빈 칸.pdf", mimeType: "application/pdf", buffer: pdf() };
const notScore = { name: "메모.xml", mimeType: "application/xml", buffer: Buffer.from(`<?xml version="1.0"?><memo><p>악보가 아닙니다</p></memo>`) };
const broken = { name: "깨진 악보.xml", mimeType: "application/xml", buffer: Buffer.from("<score-partwise><note></score-partwise>") };

async function ink(file: string) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let dark = 0;
  let red = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b, a] = [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!];
    if (a > 200 && r < 80 && g < 80 && b < 80) dark++;
    if (a > 200 && r > 180 && g < 80 && b < 80) red++;
  }
  return { width: info.width, height: info.height, dark, red };
}

async function open(width: number) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 700, acceptDownloads: true });
  const page = await ctx.newPage();
  const problems: string[] = [];
  const posts: string[] = [];
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    // 악보 라이브러리가 캔버스에 인라인 스타일을 넣으려다 막힌 기록이다. 이미지 자체는 그려진다
    if (m.text().includes("Applying inline style violates")) return;
    problems.push(m.text());
  });
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("request", (r) => r.method() !== "GET" && posts.push(r.url()));
  await page.goto(`${t.origin}/tools/score-view`);
  return { ctx, page, problems, posts };
}
async function get(page: Page, name: string) {
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name }).click()]);
  return { name: dl.suggestedFilename(), path: await dl.path() };
}
const go = (page: Page) => page.getByRole("button", { name: "변환하기" }).click();

it("MusicXML 을 오선 악보 이미지로 만들고, 파일을 서버로 보내지 않는다", { timeout: 120_000 }, async () => {
  for (const width of [1280, 390]) {
    const { ctx, page, problems, posts } = await open(width);
    await page.locator("#tool-file").setInputFiles(musicxml);
    await go(page);
    await page.locator(".tool-status", { hasText: "1개를 바꿨습니다" }).waitFor();
    const png = await get(page, "짧은 멜로디.png 받기");
    assert.equal(png.name, "짧은 멜로디.png");
    const drawn = await ink(png.path);
    assert.equal(drawn.height > drawn.width, true);
    assert.ok(drawn.dark > 400, `음표가 그려지지 않았습니다 (${drawn.dark})`);
    assert.equal(await page.evaluate(() => (globalThis as any).document.documentElement.scrollWidth <= (globalThis as any).innerWidth), true);
    assert.deepEqual([problems, posts], [[], []]);
    await ctx.close();
  }
});

it("MXL 과 PDF 를 쪽 이미지로 만들고, 악보가 아닌 XML 은 이유를 알려 준다", { timeout: 120_000 }, async () => {
  const { ctx, page, problems, posts } = await open(1280);
  await page.locator("#tool-file").setInputFiles([packed, sheet, notScore, broken]);
  await page.getByRole("radio", { name: "크게" }).check();
  await go(page);
  await page.locator(".tool-status", { hasText: "2개를 바꿨고 2개는 바꾸지 못했습니다" }).waitFor();
  const text = await page.locator(".tool-list").innerText();
  assert.match(text, /이 XML은 악보 파일이 아닙니다/);
  assert.match(text, /악보로 읽을 수 없는 파일/);
  const melody = await get(page, "연습곡.png 받기");
  const pagePng = await get(page, "빈 칸.png 받기");
  assert.ok((await ink(melody.path)).dark > 400);
  assert.ok((await ink(pagePng.path)).red > 20);
  assert.deepEqual([problems, posts], [[], []]);
  await ctx.close();
});
