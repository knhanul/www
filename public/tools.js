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
  // 파일 대신 주소를 받는 도구는 주소 한 줄이 파일 하나를 대신한다
  const links = $("textarea");
  const word = links ? { doing: "추출하는", did: "추출했", not: "추출하지" } : { doing: "바꾸는", did: "바꿨", not: "바꾸지" };
  let rows = [];
  let busy = false;
  const extOf = (name) => /\.[^.]+$/.exec(name)?.[0].toLowerCase() ?? "";
  const options = () => Object.fromEntries(new FormData(form));
  const done = () => rows.flatMap((r) => r.outs);
  const ready = () => rows.some((r) => !r.outs.length && !r.bad) || Boolean(links?.value.trim());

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
    : async (file, o, report) => (await import(module)).convert(file, o, report);

  function show() {
    listing.replaceChildren(...rows.map((r) => r.el));
    listing.hidden = after.hidden = !rows.length;
    zipButton.hidden = done().length < 2;
    go.disabled = busy || !ready();
    (links ?? input).disabled = zipButton.disabled = clearButton.disabled = busy;
  }
  function reset(r) {
    for (const out of r.outs) URL.revokeObjectURL(out.url);
    r.outs = [];
    r.note.className = r.bad ? "warn" : "";
    r.note.textContent = r.bad || (links ? "" : size(r.file.size));
    r.thumb.replaceChildren();
    r.get.hidden = true;
    r.many.replaceChildren();
    r.many.hidden = true;
  }
  function add(files) {
    if (busy || !files.length) return;
    status.textContent = "";
    for (const file of files) {
      const r = { file, outs: [], bad: links ? "" : !kinds.includes(extOf(file.name)) ? `${kinds.join(", ")} 파일만 쓸 수 있습니다.` : !file.size ? "빈 파일입니다." : max && file.size > Number(max) ? `파일이 너무 큽니다. ${size(Number(max))}까지 쓸 수 있습니다.` : "" };
      r.note = make("p");
      r.name = make("b", { textContent: file.name });
      r.thumb = make("span", { className: "tool-thumb" });
      r.get = make("button", { type: "button", className: "btn", textContent: "받기" });
      r.get.onclick = () => save(r.outs[0].url, r.outs[0].name);
      r.many = make("ul", { className: "tool-many" });
      const remove = make("button", { type: "button", className: "tool-remove", textContent: "×" });
      remove.setAttribute("aria-label", `${file.name} 빼기`);
      remove.onclick = () => {
        if (busy) return;
        reset(r);
        rows = rows.filter((x) => x !== r);
        show();
      };
      r.el = make("li", {}, r.thumb, make("div", {}, r.name, r.note), r.get, remove, r.many);
      reset(r);
      rows.push(r);
    }
    show();
  }
  /** 이름이 같은 결과가 있으면 (2), (3) 을 붙인다 */
  function nameFor(base, ext) {
    const used = new Set(done().map((x) => x.name.toLowerCase()));
    let name = `${base}.${ext}`;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} (${n}).${ext}`;
    return name;
  }

  function keep(r, base, { blob, ext, info, warn }) {
    const out = { blob, name: nameFor(base, ext), url: URL.createObjectURL(blob) };
    out.text = [`${out.name} · ${info ? `${info} · ` : ""}${size(blob.size)}`, warn].filter(Boolean).join(" · ");
    r.outs.push(out);
    return out;
  }
  /** 파일 하나에서 여러 결과가 나오는 도구는 결과를 크게 늘어놓아 하나씩 확인하고 뺄 수 있게 한다 */
  function showMany(r, list, warn) {
    const base = r.file.name.replace(/\.[^.]+$/, "");
    for (const [i, o] of list.entries()) {
      const out = keep(r, list.length > 1 ? `${base}-${i + 1}` : base, o);
      const get = make("button", { type: "button", className: "btn", textContent: "받기" });
      get.setAttribute("aria-label", `${out.name} 받기`);
      get.onclick = () => save(out.url, out.name);
      const remove = make("button", { type: "button", className: "tool-remove", textContent: "×" });
      remove.setAttribute("aria-label", `${out.name} 빼기`);
      const view = make("a", { href: out.url, target: "_blank" }, make("img", { src: out.url, alt: "" }));
      view.setAttribute("aria-label", `${out.name} 크게 보기`);
      const el = make("li", {}, view, make("p", { className: o.warn ? "warn" : "", textContent: out.text }), make("div", {}, get, remove));
      remove.onclick = () => {
        if (busy) return;
        // 마지막 결과를 빼면 파일도 목록에서 뺀다. 남겨 두면 다시 변환할 파일로 보인다
        if (r.outs.length === 1) {
          reset(r);
          rows = rows.filter((x) => x !== r);
        } else {
          URL.revokeObjectURL(out.url);
          r.outs = r.outs.filter((x) => x !== out);
          el.remove();
          count(r, warn);
        }
        show();
      };
      r.many.append(el);
    }
    r.many.hidden = false;
    count(r, warn);
  }
  function count(r, warn) {
    r.note.className = warn ? "warn" : "";
    r.note.textContent = [`결과 ${r.outs.length}개`, warn].filter(Boolean).join(" · ");
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    if (links) {
      const list = [...new Set(links.value.split(/\s+/).filter(Boolean))].filter((s) => !rows.some((r) => r.file.name === s));
      if (list.length > 10) return void (status.textContent = "한 번에 10개까지 넣을 수 있습니다.");
      add(list.map((name) => ({ name })));
      links.value = "";
    }
    const o = options();
    const todo = rows.filter((r) => !r.outs.length && !r.bad);
    if (!todo.length) return show();
    busy = true;
    show();
    // 변환하는 동안 옵션이 바뀌어 결과가 섞이지 않게 한다
    const fields = [...form.querySelectorAll(".tool-options input:not(:disabled)")];
    for (const f of fields) f.disabled = true;
    let failed = 0;
    for (const [i, r] of todo.entries()) {
      const report = (detail) => (status.textContent = `${todo.length}개 중 ${i + 1}번째를 ${word.doing} 중${detail ? ` (${detail})` : ""}…`);
      report();
      try {
        const result = await convert(r.file, o, report);
        if (result.outs) {
          showMany(r, result.outs, result.warn);
          continue;
        }
        const out = keep(r, result.name ?? r.file.name.replace(/\.[^.]+$/, ""), result);
        if (result.name) r.name.textContent = result.name;
        r.note.className = result.warn ? "warn" : "";
        r.note.textContent = out.text;
        if (out.blob.type.startsWith("image/")) r.thumb.replaceChildren(make("img", { src: out.url, alt: "" }));
        r.get.hidden = false;
        r.get.setAttribute("aria-label", `${out.name} 받기`);
      } catch (err) {
        failed++;
        r.note.className = "warn";
        r.note.textContent = err.message;
      }
    }
    for (const f of fields) f.disabled = false;
    busy = false;
    const made = done().length;
    const extra = made > rows.filter((r) => r.outs.length).length ? ` 결과는 모두 ${made}개입니다.` : "";
    status.textContent = failed ? `${todo.length - failed}개를 ${word.did}고 ${failed}개는 ${word.not} 못했습니다. 이유를 확인해 주세요.${extra}` : `${todo.length}개를 ${word.did}습니다.${extra}`;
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
    if (done().length) status.textContent = `옵션을 바꿨습니다. ${go.textContent}를 누르면 새로 만듭니다.`;
    for (const r of rows) reset(r);
    show();
  });
  links?.addEventListener("input", show);
  input?.addEventListener("change", () => {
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
    const url = URL.createObjectURL(await zip(done()));
    save(url, "변환 결과.zip");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    zipButton.disabled = false;
  };
  // 끌어 놓기가 빗나가도 브라우저가 파일을 열어 화면이 바뀌지 않게 한다. 주소 칸에는 주소를 끌어다 놓을 수 있다
  if (drop) for (const type of ["dragover", "drop"]) document.addEventListener(type, (e) => e.preventDefault());
  for (const type of ["dragenter", "dragover"]) drop?.addEventListener(type, () => drop.classList.add("over"));
  for (const type of ["dragleave", "drop"]) drop?.addEventListener(type, () => drop.classList.remove("over"));
  drop?.addEventListener("drop", (e) => add([...e.dataTransfer.files]));
  visible();
  show();
}

const form = document.querySelector("form.tool");
if (form) start(form);
