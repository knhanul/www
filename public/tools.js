// 도구 화면의 공통 동작: 파일 고르기, 옵션, 차례로 변환, 받기. 변환은 public/tools/<도구>.js 나 서버가 한다
const size = (n) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`);
const make = (tag, props = {}, ...kids) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
};
function save(url, name) {
  const a = make("a", { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
}

/** 압축하지 않는 ZIP. 이미지는 이미 압축돼 있어 묶기만 하면 된다 */
async function zip(files) {
  const table = Uint32Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n;
  });
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const body = [];
  const index = [];
  let at = 0;
  let indexSize = 0;
  for (const { name, blob } of files) {
    const data = new Uint8Array(await blob.arrayBuffer());
    let crc = -1;
    for (const b of data) crc = table[(crc ^ b) & 255] ^ (crc >>> 8);
    crc = ~crc >>> 0;
    const label = new TextEncoder().encode(name);
    // 두 머리말이 함께 쓰는 칸. 0x0800 은 이름이 UTF-8 이라는 표시다
    const common = new DataView(new ArrayBuffer(26));
    [20, 0x0800, 0, time, date].forEach((v, i) => common.setUint16(i * 2, v, true));
    [crc, data.length, data.length].forEach((v, i) => common.setUint32(10 + i * 4, v, true));
    common.setUint16(22, label.length, true);
    const tail = new DataView(new ArrayBuffer(14));
    tail.setUint32(10, at, true);
    body.push(new Uint8Array([0x50, 0x4b, 3, 4]), common, label, blob);
    index.push(new Uint8Array([0x50, 0x4b, 1, 2, 20, 0]), common, tail, label);
    at += 30 + label.length + data.length;
    indexSize += 46 + label.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, indexSize, true);
  end.setUint32(16, at, true);
  return new Blob([...body, ...index, end], { type: "application/zip" });
}

function start(form) {
  const { accept, module, run, max } = form.dataset;
  const kinds = accept.split(",");
  const $ = (s) => form.querySelector(s);
  const [input, drop, listing, status, after, zipButton, clearButton, go] = ["input[type=file]", ".tool-drop", ".tool-list", ".tool-status", ".tool-after", "[data-zip]", "[data-clear]", ".tool-options > button"].map($);
  let rows = [];
  let busy = false;
  const extOf = (name) => /\.[^.]+$/.exec(name)?.[0].toLowerCase() ?? "";
  const options = () => Object.fromEntries(new FormData(form));
  const done = () => rows.filter((r) => r.out);

  const convert = run
    ? async (file, o) => {
        for (let tries = 0; ; tries++) {
          const res = await fetch(`${run}?${new URLSearchParams({ ...o, ext: extOf(file.name) })}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: file }).catch(() => null);
          if (!res) throw new Error("연결이 끊겼습니다. 다시 시도해 주세요.");
          if (res.ok) return { blob: await res.blob(), ext: res.headers.get("x-tool-ext"), info: "", warn: "" };
          // 다른 사람의 작업이 끝나기를 잠시 기다린다
          if (res.status === 503 && tries < 5) {
            await new Promise((ok) => setTimeout(ok, 2000));
            continue;
          }
          throw new Error((await res.json().catch(() => null))?.error ?? "파일을 처리하지 못했습니다.");
        }
      }
    : async (file, o) => (await import(module)).convert(file, o);

  function show() {
    listing.replaceChildren(...rows.map((r) => r.el));
    listing.hidden = after.hidden = !rows.length;
    zipButton.hidden = done().length < 2;
    go.disabled = busy || !rows.some((r) => !r.out && !r.bad);
    input.disabled = zipButton.disabled = clearButton.disabled = busy;
  }
  function reset(r) {
    if (r.url) URL.revokeObjectURL(r.url);
    r.url = r.out = null;
    r.note.className = r.bad ? "warn" : "";
    r.note.textContent = r.bad || size(r.file.size);
    r.thumb.replaceChildren();
    r.get.hidden = true;
  }
  function add(files) {
    if (busy || !files.length) return;
    status.textContent = "";
    for (const file of files) {
      const r = { file, bad: !kinds.includes(extOf(file.name)) ? `${kinds.join(", ")} 파일만 쓸 수 있습니다.` : !file.size ? "빈 파일입니다." : max && file.size > Number(max) ? `파일이 너무 큽니다. ${size(Number(max))}까지 쓸 수 있습니다.` : "" };
      r.note = make("p");
      r.name = make("b", { textContent: file.name });
      r.thumb = make("span", { className: "tool-thumb" });
      r.get = make("button", { type: "button", className: "btn", textContent: "받기" });
      r.get.onclick = () => save(r.url, r.out.name);
      const remove = make("button", { type: "button", className: "tool-remove", textContent: "×" });
      remove.setAttribute("aria-label", `${file.name} 빼기`);
      remove.onclick = () => {
        if (busy) return;
        reset(r);
        rows = rows.filter((x) => x !== r);
        show();
      };
      r.el = make("li", {}, r.thumb, make("div", {}, r.name, r.note), r.get, remove);
      reset(r);
      rows.push(r);
    }
    show();
  }
  /** 이름이 같은 결과가 있으면 (2), (3) 을 붙인다 */
  function nameFor(r, ext) {
    const base = r.file.name.replace(/\.[^.]+$/, "");
    const used = new Set(done().map((x) => x.out.name.toLowerCase()));
    let name = `${base}.${ext}`;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} (${n}).${ext}`;
    return name;
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    const o = options();
    const todo = rows.filter((r) => !r.out && !r.bad);
    busy = true;
    show();
    // 변환하는 동안 옵션이 바뀌어 결과가 섞이지 않게 한다
    const fields = [...form.querySelectorAll(".tool-options input:not(:disabled)")];
    for (const f of fields) f.disabled = true;
    let failed = 0;
    for (const [i, r] of todo.entries()) {
      status.textContent = `${todo.length}개 중 ${i + 1}번째를 바꾸는 중…`;
      try {
        const { blob, ext, info, warn } = await convert(r.file, o);
        r.out = { blob, name: nameFor(r, ext) };
        r.url = URL.createObjectURL(blob);
        r.note.className = warn ? "warn" : "";
        r.note.textContent = [`${r.out.name} · ${info ? `${info} · ` : ""}${size(blob.size)}`, warn].filter(Boolean).join(" · ");
        if (blob.type.startsWith("image/")) r.thumb.replaceChildren(make("img", { src: r.url, alt: "" }));
        r.get.hidden = false;
        r.get.setAttribute("aria-label", `${r.out.name} 받기`);
      } catch (err) {
        failed++;
        r.note.className = "warn";
        r.note.textContent = err.message;
      }
    }
    for (const f of fields) f.disabled = false;
    busy = false;
    status.textContent = failed ? `${todo.length - failed}개를 바꿨고 ${failed}개는 바꾸지 못했습니다. 이유를 확인해 주세요.` : `${todo.length}개를 바꿨습니다.`;
    show();
    // 휴대폰에서는 결과가 버튼보다 위에 있어 화면 밖일 수 있다
    const { top, bottom } = status.getBoundingClientRect();
    if (top < 80 || bottom > innerHeight - 80) scrollTo({ top: scrollY + top - 96 });
  });

  // 옵션이 바뀌면 앞서 만든 결과는 맞지 않으므로 다시 변환할 수 있게 한다
  const visible = () => {
    const o = options();
    for (const el of form.querySelectorAll("[data-when]")) {
      el.hidden = o[el.dataset.when] !== el.dataset.value;
      for (const f of el.querySelectorAll("input")) if (f.type === "number") f.required = !el.hidden;
    }
  };
  $(".tool-options").addEventListener("change", () => {
    visible();
    if (done().length) status.textContent = "옵션을 바꿨습니다. 변환하기를 누르면 새로 만듭니다.";
    for (const r of rows) reset(r);
    show();
  });
  input.addEventListener("change", () => {
    add([...input.files]);
    input.value = "";
  });
  clearButton.onclick = () => {
    for (const r of rows) reset(r);
    rows = [];
    status.textContent = "";
    show();
  };
  zipButton.onclick = async () => {
    zipButton.disabled = true;
    const url = URL.createObjectURL(await zip(done().map((r) => r.out)));
    save(url, "변환 결과.zip");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    zipButton.disabled = false;
  };
  // 끌어 놓기가 빗나가도 브라우저가 파일을 열어 화면이 바뀌지 않게 한다
  for (const type of ["dragover", "drop"]) document.addEventListener(type, (e) => e.preventDefault());
  for (const type of ["dragenter", "dragover"]) drop.addEventListener(type, () => drop.classList.add("over"));
  for (const type of ["dragleave", "drop"]) drop.addEventListener(type, () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => add([...e.dataTransfer.files]));
  visible();
  show();
}

const form = document.querySelector("form.tool");
if (form) start(form);
