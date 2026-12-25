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
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${form.dataset.upload}?${new URLSearchParams({ name: f.name, sha256: form.elements.sha256?.value.trim() ?? "" })}`);
    xhr.setRequestHeader("content-type", "application/octet-stream");
    xhr.setRequestHeader("x-csrf-token", csrf);
    xhr.setRequestHeader("accept", "application/json");
    xhr.upload.onprogress = (ev) => ev.lengthComputable && (bar.value = (ev.loaded / ev.total) * 100);
    const done = (message) => {
      status.textContent = message;
      button.disabled = false;
      bar.hidden = true;
    };
    xhr.onerror = () => done("연결이 끊겼습니다. 다시 올려 주세요.");
    xhr.onload = () => {
      if (xhr.status === 200) return location.reload();
      let message = "올리지 못했습니다.";
      try {
        message = JSON.parse(xhr.responseText).error || message;
      } catch {}
      done(xhr.status === 413 ? "파일이 너무 큽니다." : message);
    };
    button.disabled = true;
    bar.hidden = false;
    status.textContent = "올리는 중… 이 화면을 닫지 마세요.";
    xhr.send(f);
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
