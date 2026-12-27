// MusicXML·MXL 은 오선 악보로, PDF 는 쪽 이미지로. 파일은 이 기기 밖으로 나가지 않는다
const OSMD_SRC = "/assets/vendor/osmd/opensheetmusicdisplay-3.0.0.min.js";
const SCORE_CSS = "/assets/tools/score-view.css";
const PDFJS = "/assets/pdfjs";
const ZOOM = { small: 0.8, normal: 1, large: 1.35 };
// 아이폰과 아이패드는 이보다 큰 캔버스를 만들지 못한다
const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const MAX_AREA = ios ? 12_000_000 : 32_000_000;
const TOO_BIG = "이 기기에서 그리기에는 결과가 너무 큽니다. 악보 크기를 작게로 바꿔 보세요.";

let osmdLoading;
let cssLoading;
function loadCss() {
  if (document.querySelector("link[data-score-view]")) return Promise.resolve();
  cssLoading ??= new Promise((ok, fail) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = SCORE_CSS;
    link.dataset.scoreView = "1";
    link.onload = () => ok();
    link.onerror = () => {
      cssLoading = undefined;
      link.remove();
      fail(new Error("악보 화면 모양을 불러오지 못했습니다. 화면을 새로 고친 뒤 다시 시도해 주세요."));
    };
    document.head.appendChild(link);
  });
  return cssLoading;
}
function loadOsmd() {
  const ready = globalThis.opensheetmusicdisplay?.OpenSheetMusicDisplay;
  if (ready) return Promise.resolve(globalThis.opensheetmusicdisplay);
  osmdLoading ??= new Promise((ok, fail) => {
    const s = document.createElement("script");
    s.src = OSMD_SRC;
    s.onload = () => (globalThis.opensheetmusicdisplay?.OpenSheetMusicDisplay ? ok(globalThis.opensheetmusicdisplay) : fail(new Error("악보를 그리는 기능을 불러오지 못했습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.")));
    s.onerror = () => {
      osmdLoading = undefined;
      s.remove();
      fail(new Error("악보를 그리는 기능을 불러오지 못했습니다. 화면을 새로 고친 뒤 다시 시도해 주세요."));
    };
    document.head.appendChild(s);
  });
  return osmdLoading;
}

const extOf = (name) => /\.[^.]+$/.exec(name)?.[0].toLowerCase() ?? "";

function pageWidth() {
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const ratio = 297 / 210;
  let w = 1040;
  while (w > 640 && w * w * ratio * dpr * dpr > MAX_AREA) w -= 20;
  return w;
}

/** 주소로 오해하지 않게, '<' 로 시작하는 악보 글만 넘긴다 */
async function musicXml(file) {
  let text = await file.text();
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const doc = new DOMParser().parseFromString(text, "application/xml");
  const root = doc.documentElement;
  if (!root || doc.querySelector("parsererror")) throw new Error("악보로 읽을 수 없는 파일입니다. 내용이 깨졌는지 확인해 주세요.");
  if (root.localName !== "score-partwise" && root.localName !== "score-timewise") throw new Error("이 XML은 악보 파일이 아닙니다. MusicXML 파일인지 확인해 주세요.");
  if (!/^\s*</.test(text)) throw new Error("악보로 읽을 수 없는 파일입니다. 내용이 깨졌는지 확인해 주세요.");
  return text;
}

async function mxlBlob(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error("압축된 악보로 읽을 수 없는 파일입니다. 내용이 깨졌는지 확인해 주세요.");
  return new Blob([bytes], { type: "application/vnd.recordare.musicxml" });
}

function failScore(e) {
  if (e instanceof Error && /[가-힣]/.test(e.message)) throw e;
  throw new Error("악보로 읽을 수 없는 파일입니다. 내용이 깨졌는지 확인해 주세요.");
}

async function pngOf(canvas) {
  const w = canvas.width;
  const h = canvas.height;
  const blob = await new Promise((ok) => canvas.toBlob(ok, "image/png"));
  canvas.width = canvas.height = 0;
  if (!blob || !w || !h) throw new Error(TOO_BIG);
  return { blob, w, h };
}

async function pagesOfScore(file, zoom, report) {
  const { OpenSheetMusicDisplay } = await loadOsmd();
  await loadCss();
  const width = pageWidth();
  const host = document.createElement("div");
  host.className = `score-host w${width}`;
  host.setAttribute("aria-hidden", "true");
  document.body.append(host);
  const osmd = new OpenSheetMusicDisplay(host, {
    autoResize: false,
    backend: "canvas",
    pageFormat: "A4_P",
    pageBackgroundColor: "#FFFFFF",
    drawTitle: true,
    keepWarm: false,
  });
  osmd.Zoom = zoom;
  if (osmd.drawingParameters) osmd.drawingParameters.drawCursors = false;
  try {
    const content = extOf(file.name) === ".mxl" ? await mxlBlob(file) : await musicXml(file);
    report?.("그리는 중");
    await osmd.load(content).catch(failScore);
    osmd.render();
    const canvases = [...host.querySelectorAll("canvas")].filter((c) => c.width > 20 && c.height > 20);
    if (!canvases.length) throw new Error("그릴 악보가 없습니다. 음표가 있는 파일인지 확인해 주세요.");
    const outs = [];
    for (let i = 0; i < canvases.length; i++) {
      if (canvases.length > 1) report?.(`${canvases.length}쪽 중 ${i + 1}쪽`);
      const { blob, w, h } = await pngOf(canvases[i]);
      outs.push({ blob, ext: "png", info: `${i + 1}쪽 · ${w}×${h}px`, warn: "" });
    }
    return { outs, warn: "" };
  } finally {
    try { osmd.clear(); } catch { /* 이미 지워진 경우 */ }
    host.remove();
  }
}

async function pagesOfPdf(file, report) {
  const { getDocument, GlobalWorkerOptions } = await import(`${PDFJS}/legacy/build/pdf.min.mjs`).catch(() => {
    throw new Error("PDF를 읽는 기능을 불러오지 못했습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.");
  });
  GlobalWorkerOptions.workerSrc = `${PDFJS}/legacy/build/pdf.worker.min.mjs`;
  const task = getDocument({ data: await file.arrayBuffer(), wasmUrl: `${PDFJS}/wasm/` });
  const outs = [];
  let shrunk = false;
  try {
    const pdf = await task.promise.catch((e) => {
      throw new Error(e?.name === "PasswordException" ? "암호가 걸린 PDF입니다. 암호를 푼 뒤 다시 올려 주세요." : "PDF로 읽을 수 없는 파일입니다. 내용이 깨졌는지 확인해 주세요.");
    });
    for (let n = 1; n <= pdf.numPages; n++) {
      if (pdf.numPages > 1) report?.(`${pdf.numPages}쪽 중 ${n}쪽`);
      const page = await pdf.getPage(n);
      const base = page.getViewport({ scale: 1 });
      let scale = 2;
      if (base.width * scale * base.height * scale > MAX_AREA) {
        scale = Math.sqrt(MAX_AREA / (base.width * base.height));
        shrunk = true;
      }
      const viewport = page.getViewport({ scale });
      const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(viewport.width), height: Math.round(viewport.height) });
      try {
        if (!canvas.getContext("2d")) throw new Error(TOO_BIG);
        await page.render({ canvas, viewport }).promise;
        const { blob, w, h } = await pngOf(canvas);
        outs.push({ blob, ext: "png", info: `${n}쪽 · ${w}×${h}px`, warn: "" });
      } finally {
        canvas.width = canvas.height = 0;
        page.cleanup();
      }
    }
  } finally {
    await task.destroy();
  }
  if (!outs.length) throw new Error("PDF에서 쪽을 찾지 못했습니다. 내용이 깨졌는지 확인해 주세요.");
  return { outs, warn: shrunk ? "이 기기에서 다 담을 수 없어 쪽을 작게 그렸습니다." : "" };
}

export async function convert(file, options, report) {
  if (extOf(file.name) === ".pdf") return pagesOfPdf(file, report);
  const zoom = ZOOM[options.size] ?? ZOOM.normal;
  return pagesOfScore(file, zoom, report);
}
