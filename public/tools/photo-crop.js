// 스캔에서 사진만 잘라내기. 자리는 photo-find.js 가 줄인 그림에서 찾고, 여기서는 원본 해상도로 자르고 바로 세운다
import { FIND_SIDE, findPhotos } from "./photo-find.js";

const PDFJS = "/assets/pdfjs";
const MAX_DPI = 600;
// 아이폰과 아이패드는 이보다 큰 캔버스를 만들지 못한다
const MAX_AREA = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1) ? 16_000_000 : 100_000_000;
const TOO_BIG = "이 기기에서 처리하기에는 스캔이 너무 큽니다. 해상도를 낮추거나 PC에서 다시 해 보세요.";

const canvasOf = (width, height, o) => {
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const g = canvas.getContext("2d", o);
  if (!g) throw new Error(TOO_BIG);
  g.imageSmoothingQuality = "high";
  g.fillStyle = "#fff";
  g.fillRect(0, 0, width, height);
  return { canvas, g };
};
// 사파리는 다 쓴 캔버스를 비워야 메모리를 바로 돌려준다
const drop = (canvas) => (canvas.width = canvas.height = 0);

/** PDF 쪽에 든 그림의 해상도(1pt 에 몇 px). 이 크기로 그리면 스캔한 픽셀이 그대로 나온다 */
async function density(page, OPS) {
  const { fnArray, argsArray } = await page.getOperatorList();
  const saved = [];
  let m = [1, 0, 0, 1, 0, 0];
  let best = 0;
  fnArray.forEach((fn, i) => {
    const a = argsArray[i];
    if (fn === OPS.save) saved.push(m);
    else if (fn === OPS.restore) m = saved.pop() ?? m;
    else if (fn === OPS.transform) m = [m[0] * a[0] + m[2] * a[1], m[1] * a[0] + m[3] * a[1], m[0] * a[2] + m[2] * a[3], m[1] * a[2] + m[3] * a[3], 0, 0];
    else if (fn === OPS.paintImageXObject) best = Math.max(best, a[1] / Math.hypot(m[0], m[1]), a[2] / Math.hypot(m[2], m[3]));
  });
  return Math.min(best || 300 / 72, MAX_DPI / 72);
}

async function* pagesOfPdf(file) {
  const { getDocument, GlobalWorkerOptions, OPS } = await import(`${PDFJS}/legacy/build/pdf.min.mjs`).catch(() => {
    throw new Error("PDF를 읽는 기능을 불러오지 못했습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.");
  });
  GlobalWorkerOptions.workerSrc = `${PDFJS}/legacy/build/pdf.worker.min.mjs`;
  const task = getDocument({ data: await file.arrayBuffer(), wasmUrl: `${PDFJS}/wasm/` });
  try {
    const pdf = await task.promise.catch((e) => {
      throw new Error(e.name === "PasswordException" ? "암호가 걸린 PDF입니다. 암호를 푼 뒤 다시 올려 주세요." : "PDF로 읽을 수 없는 파일입니다. 내용이 깨졌는지 확인해 주세요.");
    });
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const full = page.getViewport({ scale: 1 });
      const scale = Math.min(await density(page, OPS), Math.sqrt(MAX_AREA / (full.width * full.height)));
      const viewport = page.getViewport({ scale });
      const { canvas } = canvasOf(Math.round(viewport.width), Math.round(viewport.height));
      try {
        await page.render({ canvas, viewport }).promise;
        yield { image: canvas, count: pdf.numPages };
      } finally {
        drop(canvas);
        page.cleanup();
      }
    }
  } finally {
    await task.destroy();
  }
}

async function* pagesOfImage(file) {
  const image = await createImageBitmap(file).catch(() => {
    throw new Error("이미지로 읽을 수 없는 파일입니다. 내용이 깨졌거나 너무 큰지 확인해 주세요.");
  });
  try {
    yield { image, count: 1 };
  } finally {
    image.close();
  }
}

function find(image, o) {
  const k = Math.min(1, FIND_SIDE / Math.max(image.width, image.height));
  const [w, h] = [Math.round(image.width * k), Math.round(image.height * k)];
  const { canvas, g } = canvasOf(w, h, { willReadFrequently: true });
  g.drawImage(image, 0, 0, w, h);
  const found = findPhotos(g.getImageData(0, 0, w, h), { single: o.count === "one", frame: o.frame === "cut" });
  drop(canvas);
  const [kx, ky] = [image.width / w, image.height / h];
  return found.map((p) => ({ ...p, x: p.x * kx, y: p.y * ky, w: p.w * kx, h: p.h * ky }));
}

async function cut(image, p, format) {
  const [W, H] = [Math.max(1, Math.round(p.w)), Math.max(1, Math.round(p.h))];
  const { canvas, g } = canvasOf(W, H);
  // 이미 반듯하면 픽셀을 그대로 옮겨 흐려지지 않게 한다
  if (Math.abs(p.angle) < 0.03) g.drawImage(image, -Math.round(p.x - W / 2), -Math.round(p.y - H / 2));
  else {
    g.translate(W / 2, H / 2);
    g.rotate((-p.angle * Math.PI) / 180);
    g.drawImage(image, -p.x, -p.y);
  }
  const blob = await new Promise((ok) => canvas.toBlob(ok, format === "png" ? "image/png" : "image/jpeg", 0.95));
  drop(canvas);
  if (!blob) throw new Error(TOO_BIG);
  const tilt = Math.abs(p.angle) < 0.05 ? "" : ` · ${Math.abs(p.angle).toFixed(1)}° 바로잡음`;
  return { blob, ext: format, info: `${W}×${H}px${tilt}`, warn: p.doubt ? "잘린 곳이 없는지 확인해 주세요" : "" };
}

export async function convert(file, o, report) {
  const outs = [];
  const missed = [];
  let n = 0;
  for await (const { image, count } of /\.pdf$/i.test(file.name) ? pagesOfPdf(file) : pagesOfImage(file)) {
    n++;
    if (count > 1) report(`${count}쪽 중 ${n}쪽`);
    const found = find(image, o);
    if (!found.length) missed.push(n);
    for (const p of found) outs.push(await cut(image, p, o.format));
  }
  if (!outs.length) throw new Error("사진을 찾지 못했습니다. 여백 없이 사진만 있거나, 사진이 바탕과 거의 같은 색일 수 있습니다.");
  return { outs, warn: missed.length ? `${missed.join(", ")}쪽에서는 사진을 찾지 못했습니다.` : "" };
}
