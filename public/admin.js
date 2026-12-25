// 관리 화면. csrf, uploadAll, changed 는 먼저 읽는 editor.js 에 있다
// 작은 화면에서 옆으로 넘기는 관리 메뉴: 지금 메뉴가 보이게 한다
const here = document.querySelector(".admin-nav [aria-current]");
if (here) here.parentElement.scrollLeft = here.offsetLeft - here.parentElement.offsetLeft - 18;

// 대표 이미지·아이콘
for (const box of document.querySelectorAll("[data-picker]")) {
  const [hidden, file, img, clear] = ["input[type=hidden]", "input[type=file]", "img", "[data-clear]"].map((s) => box.querySelector(s));
  const set = (id) => {
    hidden.value = id;
    img.hidden = clear.hidden = !id;
    if (id) img.src = `/media/${id}`;
    changed = true;
  };
  box.querySelector("[data-pick]").addEventListener("click", () => file.click());
  clear.addEventListener("click", () => set(""));
  file.addEventListener("change", () => uploadAll([...file.files], box.querySelector("[data-status]"), (r) => set(r.id)).finally(() => (file.value = "")));
}

// 실제 화면 이미지
for (const box of document.querySelectorAll("[data-shots]")) {
  const file = box.querySelector("input[type=file]");
  box.querySelector("[data-pick]").addEventListener("click", () => file.click());
  box.addEventListener("click", (e) => {
    if ("remove" in (e.target.dataset ?? {})) {
      e.target.closest("li").remove();
      changed = true;
    }
  });
  file.addEventListener("change", () =>
    uploadAll([...file.files], box.querySelector("[data-status]"), (r) => {
      const li = box.querySelector("template").content.firstElementChild.cloneNode(true);
      li.querySelector("img").src = r.url;
      li.querySelector("[name=shot_id]").value = r.id;
      li.querySelector("[name=shot_alt]").required = true;
      box.querySelector("ul").append(li);
      li.querySelector("[name=shot_alt]").focus();
    }).finally(() => (file.value = "")),
  );
}

// 순서 바꾸기: 화면에 놓인 순서가 그대로 저장된다
for (const ul of document.querySelectorAll("[data-sortable]")) {
  ul.addEventListener("click", (e) => {
    const step = Number(e.target.dataset?.move);
    if (!step) return;
    const li = e.target.closest("li");
    if (step < 0) li.previousElementSibling?.before(li);
    else li.nextElementSibling?.after(li);
    e.target.focus();
    changed = true;
  });
}

/** 파일 하나를 그대로 보낸다. 실패하면 이유를 담아 던진다 */
const sendFile = (url, file, onprogress) =>
  new Promise((ok, fail) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("content-type", "application/octet-stream");
    xhr.setRequestHeader("x-csrf-token", csrf);
    xhr.setRequestHeader("accept", "application/json");
    xhr.upload.onprogress = (ev) => ev.lengthComputable && onprogress((ev.loaded / ev.total) * 100);
    xhr.onerror = () => fail(new Error("연결이 끊겼습니다. 다시 올려 주세요."));
    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status === 200) ok(data);
      else fail(new Error(xhr.status === 413 ? "파일이 너무 큽니다." : data.error || "올리지 못했습니다."));
    };
    xhr.send(file);
  });

// 설치 파일 여러 개를 끌어다 놓기: 이름에서 버전을 읽어 보여 주고, 확인하면 차례로 올린다
for (const box of document.querySelectorAll("[data-drop]")) {
  const input = box.querySelector("input[type=file]");
  const listing = box.querySelector(".drop-list");
  const go = box.querySelector("[data-go]");
  const status = box.querySelector("[data-status]");
  const send = box.querySelector("[data-send]");
  const buttons = [send, box.querySelector("[data-pick]"), box.querySelector("[data-cancel]")];
  let rows = [];
  let busy = false;
  const make = (tag, props = {}, ...kids) => {
    const el = Object.assign(document.createElement(tag), props);
    el.append(...kids);
    return el;
  };
  const show = () => {
    listing.replaceChildren(...rows.map((r) => r.el));
    listing.hidden = go.hidden = !rows.length;
    send.hidden = !rows.some((r) => !r.done && r.version);
    changed = rows.some((r) => !r.done);
  };
  async function add(files) {
    if (busy || !files.length) return;
    status.textContent = "";
    const res = await fetch(`${box.dataset.drop}/analyze`, { method: "POST", headers: { "content-type": "application/json", "x-csrf-token": csrf, accept: "application/json" }, body: JSON.stringify({ names: files.map((f) => f.name) }) }).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (!res?.ok || !data?.files) {
      status.textContent = data?.error || "파일을 확인하지 못했습니다. 다시 시도해 주세요.";
      return;
    }
    for (const [i, file] of files.entries()) {
      const info = data.files[i];
      if (rows.some((r) => r.name === info.name)) continue;
      const error = info.error || (file.size > Number(box.dataset.max) ? "파일이 너무 큽니다." : file.size ? "" : "빈 파일입니다.");
      const note = make("p", { className: error || info.warning ? "hint warn" : "hint", textContent: error || info.warning || (info.version ? info.kind : `${info.kind} · 이름에서 버전을 찾지 못했습니다. 버전을 적어 주세요.`) });
      const row = { name: info.name, file, note, done: false };
      const drop = make("button", { type: "button", className: "btn sm", textContent: "빼기" });
      drop.onclick = () => {
        if (busy) return;
        rows = rows.filter((r) => r !== row);
        show();
      };
      const kids = [make("div", {}, make("b", { textContent: info.name }), note)];
      if (!error) {
        row.version = make("input", { value: info.version, maxLength: 40, placeholder: "예: 1.2.0" });
        row.version.setAttribute("aria-label", `${info.name} 버전`);
        kids.push(row.version);
      }
      row.el = make("li", {}, ...kids, drop);
      rows.push(row);
    }
    show();
  }
  box.querySelector("[data-pick]").onclick = () => input.click();
  input.onchange = () => {
    void add([...input.files]);
    input.value = "";
  };
  box.querySelector("[data-cancel]").onclick = () => {
    rows = [];
    show();
    status.textContent = "";
  };
  for (const type of ["dragenter", "dragover"]) box.addEventListener(type, (e) => (e.preventDefault(), box.classList.add("over")));
  for (const type of ["dragleave", "drop"]) box.addEventListener(type, (e) => (e.preventDefault(), box.classList.remove("over")));
  box.addEventListener("drop", (e) => void add([...e.dataTransfer.files]));
  send.onclick = async () => {
    const todo = rows.filter((r) => !r.done && r.version);
    const empty = todo.find((r) => !r.version.value.trim());
    if (empty) {
      status.textContent = "버전을 적어 주세요.";
      return empty.version.focus();
    }
    busy = true;
    for (const b of buttons) b.disabled = true;
    const made = new Set();
    let failed = 0;
    for (const [i, r] of todo.entries()) {
      const at = `${todo.length}개 중 ${i + 1}번째`;
      status.textContent = `${at} 올리는 중… 이 화면을 닫지 마세요.`;
      r.version.disabled = true;
      try {
        const out = await sendFile(`${box.dataset.drop}/files?${new URLSearchParams({ name: r.name, version: r.version.value.trim() })}`, r.file, (n) => (r.note.textContent = n < 100 ? `${Math.floor(n)}%` : "검증하는 중…"));
        made.add(out.release);
        r.done = true;
        r.note.className = "hint";
        r.note.textContent = `${out.version} 초안에 넣었습니다.`;
      } catch (e) {
        failed++;
        r.version.disabled = false;
        r.note.className = "hint warn";
        r.note.textContent = e.message;
      }
    }
    busy = false;
    for (const b of buttons) b.disabled = false;
    if (!failed && !rows.some((r) => r.version && !r.done)) {
      changed = false;
      // 버전이 하나면 바로 검토할 수 있게 그 버전으로 간다
      if (made.size === 1) location.href = `/admin/releases/${[...made][0]}`;
      else location.reload();
      return;
    }
    status.textContent = `${failed}개를 올리지 못했습니다. 이유를 확인하고 다시 올려 주세요. 나머지는 초안에 들어갔습니다.`;
    show();
  };
}

// 설치 파일 올리기
for (const form of document.querySelectorAll("form[data-upload]")) {
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = form.elements.file.files[0];
    const status = form.querySelector("[data-status]");
    const bar = form.querySelector("progress");
    const button = form.querySelector("button");
    if (f.size > Number(form.dataset.max)) {
      status.textContent = "파일이 너무 큽니다.";
      return;
    }
    button.disabled = true;
    bar.hidden = false;
    status.textContent = "올리는 중… 이 화면을 닫지 마세요.";
    sendFile(`${form.dataset.upload}?${new URLSearchParams({ name: f.name, sha256: form.elements.sha256?.value.trim() ?? "" })}`, f, (n) => (bar.value = n)).then(
      () => location.reload(),
      (e) => {
        status.textContent = e.message;
        button.disabled = false;
        bar.hidden = true;
      },
    );
  });
}

for (const input of document.querySelectorAll("[data-select]")) input.addEventListener("focus", () => input.select());

// 디스크 정리: 고른 대상의 예상 확보량
for (const form of document.querySelectorAll("form[data-sum]")) {
  const total = form.querySelector("[data-total]");
  const button = form.querySelector("button.primary");
  const size = (n) => (n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`);
  const update = () => {
    const on = [...form.querySelectorAll("[name=item]:checked")];
    total.textContent = on.length ? `${on.length}개 선택 · 예상 확보 ${size(on.reduce((s, i) => s + Number(i.dataset.bytes), 0))}` : "고른 대상이 없습니다";
    button.disabled = !on.length;
    for (const all of form.querySelectorAll("[data-all]")) {
      const items = [...all.closest("section").querySelectorAll("[name=item]")];
      all.checked = items.every((i) => i.checked);
      all.indeterminate = !all.checked && items.some((i) => i.checked);
    }
  };
  form.addEventListener("change", (e) => {
    if (e.target.matches("[data-all]")) for (const i of e.target.closest("section").querySelectorAll("[name=item]")) i.checked = e.target.checked;
    update();
  });
  update();
}
// 실행 중이면 끝날 때까지 새로 읽는다
if (document.querySelector("[data-refresh]")) setTimeout(() => location.reload(), 3000);
