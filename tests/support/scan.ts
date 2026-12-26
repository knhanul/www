// 복합기로 스캔한 것 같은 A4 이미지를 만든다. 실제 사진은 저장소에 두지 않는다.
import sharp, { type OverlayOptions, type Sharp } from "sharp";

export interface Placed {
  image: Buffer;
  /** 가운데 좌표와 크기(px). 기울기는 시계 방향이 + */
  x: number;
  y: number;
  w: number;
  h: number;
  angle: number;
  /** 인화지의 흰 테두리 두께(px). 크기에 들어 있다 */
  frame?: number;
}
export interface ScanOptions {
  width?: number;
  height?: number;
  paper?: [number, number, number];
  noise?: number;
  /** 사진 오른쪽과 아래에 생기는 그림자의 진하기(0~1) */
  shadow?: number;
}

/** 값이 같으면 늘 같은 그림이 나오는 난수 */
export function random(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 2 ** 32;
  };
}

/** 하늘, 산, 물이 있는 풍경 그림. 하늘 색을 바꿔 바탕과 비슷한 사진도 만든다 */
export function landscape(w: number, h: number, sky: [string, string] = ["#5f9bd8", "#cfe3f2"], ground = "#3d5a3a") {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 200" width="${w}" height="${h}" preserveAspectRatio="none">
    <defs><linearGradient id="s" x2="0" y2="1"><stop stop-color="${sky[0]}"/><stop offset="1" stop-color="${sky[1]}"/></linearGradient><linearGradient id="w" x2="0" y2="1"><stop stop-color="#48718f"/><stop offset="1" stop-color="#1f3546"/></linearGradient></defs>
    <rect width="300" height="200" fill="url(#s)"/><circle cx="225" cy="45" r="16" fill="#f6d36b"/>
    <path d="M0 120L60 62L105 104L160 48L230 112L300 78V200H0Z" fill="#6d7f86"/><path d="M0 132Q80 104 160 128T300 118V200H0Z" fill="${ground}"/>
    <rect y="156" width="300" height="44" fill="url(#w)"/><path d="M40 176h60M150 184h80M210 168h50" stroke="#9fc0d3" stroke-width="2"/></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

export async function scan(photos: Placed[], o: ScanOptions = {}, seed = 7) {
  const { width = 1240, height = 1754, paper = [247, 247, 245], noise = 2, shadow = 0.25 } = o;
  const layers: OverlayOptions[] = [];
  const rotated = async (img: Sharp, p: Placed, dx = 0, dy = 0) => {
    const { data, info } = await sharp(await img.ensureAlpha().png().toBuffer()).rotate(p.angle, { background: "#0000" }).png().toBuffer({ resolveWithObject: true });
    // 스캔 밖으로 나간 부분은 잘린다
    const [l, t] = [Math.round(p.x + dx - info.width / 2), Math.round(p.y + dy - info.height / 2)];
    const [cl, ct] = [Math.max(0, -l), Math.max(0, -t)];
    const [cw, ch] = [Math.min(info.width - cl, width - Math.max(0, l)), Math.min(info.height - ct, height - Math.max(0, t))];
    return { input: await sharp(data).extract({ left: cl, top: ct, width: cw, height: ch }).png().toBuffer(), left: Math.max(0, l), top: Math.max(0, t) };
  };
  for (const p of photos) {
    if (shadow) layers.push(await rotated(sharp({ create: { width: p.w, height: p.h, channels: 4, background: { r: 90, g: 90, b: 95, alpha: shadow } } }), p, 4, 5));
    const f = p.frame ?? 0;
    const inner = await sharp(p.image).resize(p.w - f * 2, p.h - f * 2, { fit: "fill" }).png().toBuffer();
    layers.push(await rotated(sharp({ create: { width: p.w, height: p.h, channels: 3, background: { r: 236, g: 234, b: 228 } } }).composite([{ input: inner, left: f, top: f }]), p));
  }
  const { data } = await sharp({ create: { width, height, channels: 3, background: { r: paper[0], g: paper[1], b: paper[2] } } }).composite(layers).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const rnd = random(seed);
  if (noise) for (let i = 0; i < data.length; i++) data[i] = Math.min(255, Math.max(0, data[i]! + (rnd() + rnd() + rnd() - 1.5) * noise * 2));
  return sharp(data, { raw: { width, height, channels: 3 } }).withMetadata({ density: Math.round(width / 8.27) });
}

/** 복합기가 만드는 것처럼 쪽마다 JPEG 하나가 든 PDF. 쪽 크기는 A4 다 */
export function pdf(pages: { jpeg: Buffer; width: number; height: number }[]) {
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n")];
  const at: number[] = [];
  const add = (n: number, head: string, stream?: Buffer) => {
    at[n] = parts.reduce((s, b) => s + b.length, 0);
    parts.push(Buffer.from(`${n} 0 obj\n${head}\n`), ...(stream ? [Buffer.from("stream\n"), stream, Buffer.from("\nendstream\n")] : []), Buffer.from("endobj\n"));
  };
  add(1, "<</Type/Catalog/Pages 2 0 R>>");
  add(2, `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${3 + i * 3} 0 R`).join(" ")}]>>`);
  pages.forEach(({ jpeg, width, height }, i) => {
    const n = 3 + i * 3;
    const draw = Buffer.from("q 595.2 0 0 841.92 0 0 cm /Im0 Do Q");
    add(n, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 595.2 841.92]/Contents ${n + 1} 0 R/Resources<</XObject<</Im0 ${n + 2} 0 R>>>>>>`);
    add(n + 1, `<</Length ${draw.length}>>`, draw);
    add(n + 2, `<</Type/XObject/Subtype/Image/Width ${width}/Height ${height}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${jpeg.length}>>`, jpeg);
  });
  const start = parts.reduce((s, b) => s + b.length, 0);
  parts.push(Buffer.from(`xref\n0 ${at.length}\n0000000000 65535 f \n${at.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Size ${at.length}/Root 1 0 R>>\nstartxref\n${start}\n%%EOF`));
  return Buffer.concat(parts);
}
