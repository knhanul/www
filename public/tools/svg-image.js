// SVG → PNG, JPG. 브라우저가 SVG 를 그린 결과를 이미지로 저장한다
const SVG = "http://www.w3.org/2000/svg";
const MAX_SIDE = 8192;
const UNIT = { "": 1, px: 1, pt: 4 / 3, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, em: 16, rem: 16 };

/** "120", "10mm" 같은 길이를 px 로. 퍼센트처럼 알 수 없으면 null */
function px(v) {
  const m = /^\s*([\d.]+(?:e[+-]?\d+)?)\s*([a-z]*)\s*$/i.exec(v ?? "");
  const n = m && Number(m[1]) * (UNIT[m[2].toLowerCase()] ?? Number.NaN);
  return n > 0 && Number.isFinite(n) ? n : null;
}

function parse(text) {
  // 웹 문서에서 복사한 SVG 에는 이름공간이 빠져 있곤 한다
  let s = text.replace(/^\uFEFF/, "").trimStart();
  const open = /<svg\b[^>]*>/i.exec(s)?.[0] ?? "";
  let add = "";
  if (open && !/\sxmlns\s*=/.test(open)) add += ` xmlns="${SVG}"`;
  if (open && s.includes("xlink:") && !/\sxmlns:xlink\s*=/.test(s)) add += ` xmlns:xlink="http://www.w3.org/1999/xlink"`;
  if (add) s = s.replace(open, () => `<svg${add}${open.slice(4)}`);
  const doc = new DOMParser().parseFromString(s, "image/svg+xml");
  const root = doc.documentElement;
  if (doc.querySelector("parsererror") || root.localName !== "svg" || root.namespaceURI !== SVG) throw new Error("SVG로 읽을 수 없는 파일입니다. 내용이 깨졌는지 확인해 주세요.");
  return root;
}

function sizeOf(root) {
  const box = (root.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  const vb = box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0 ? box : null;
  const w = px(root.getAttribute("width")) ?? px(root.style.width);
  const h = px(root.getAttribute("height")) ?? px(root.style.height);
  if (w && h) return { w, h, vb };
  if (vb) return w ? { w, h: (w * vb[3]) / vb[2], vb } : h ? { w: (h * vb[2]) / vb[3], h, vb } : { w: vb[2], h: vb[3], vb };
  return { w: w ?? 300, h: h ?? 150, vb, guessed: true };
}

const outside = (root) =>
  [...root.querySelectorAll("image, use, feImage")].some((e) => /^(https?:)?\/\//i.test(e.getAttribute("href") ?? e.getAttributeNS("http://www.w3.org/1999/xlink", "href") ?? "")) ||
  [...root.querySelectorAll("style")].some((e) => /@import|url\(\s*["']?(https?:)?\/\//i.test(e.textContent));

const load = (url) =>
  new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = () => fail(new Error("SVG를 그리지 못했습니다. 내용이 깨졌는지 확인해 주세요."));
    img.src = url;
  });

export async function convert(file, o) {
  const root = parse(await file.text());
  const { w, h, vb, guessed } = sizeOf(root);
  const k = o.size === "width" ? Number(o.width) / w : Number(o.size);
  const W = Math.max(1, Math.round(w * k));
  const H = Math.max(1, Math.round(h * k));
  if (W > MAX_SIDE || H > MAX_SIDE) throw new Error(`결과가 ${W}×${H}px로 너무 큽니다. 한 변이 ${MAX_SIDE}px를 넘지 않게 크기를 줄여 주세요.`);
  // 작은 이미지를 늘리지 않고 처음부터 결과 크기로 그려 선이 또렷하다
  if (!vb) root.setAttribute("viewBox", `0 0 ${w} ${h}`);
  root.setAttribute("width", W);
  root.setAttribute("height", H);
  if (root.style.width) root.style.width = `${W}px`;
  if (root.style.height) root.style.height = `${H}px`;

  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(root)], { type: "image/svg+xml" }));
  const canvas = Object.assign(document.createElement("canvas"), { width: W, height: H });
  try {
    const img = await load(url);
    const g = canvas.getContext("2d");
    if (!g) throw new Error("이 기기에서 만들기에는 결과가 너무 큽니다. 크기를 줄여 주세요.");
    const fill = o.background === "color" ? o.color : o.background === "white" || o.format === "jpg" ? "#ffffff" : "";
    if (fill) {
      g.fillStyle = fill;
      g.fillRect(0, 0, W, H);
    }
    g.drawImage(img, 0, 0, W, H);
  } finally {
    URL.revokeObjectURL(url);
  }
  const blob = await new Promise((ok) => canvas.toBlob(ok, o.format === "jpg" ? "image/jpeg" : "image/png", 0.92));
  // 사파리는 다 쓴 캔버스를 비워야 메모리를 바로 돌려준다
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error("이 기기에서 만들기에는 결과가 너무 큽니다. 크기를 줄여 주세요.");
  const warn = guessed ? `SVG에 크기 정보가 없어 ${Math.round(w)}×${Math.round(h)}를 기준으로 그렸습니다.` : outside(root) ? "인터넷 주소로 연결된 그림이나 글꼴은 빠졌을 수 있습니다." : "";
  return { blob, ext: o.format, info: `${W}×${H}px`, warn };
}
