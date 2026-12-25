// 글쓰기 화면 공통: 이미지 올리기, 나가기·확인 묻기, 본문 편집기. 관리 화면과 회원 글쓰기가 함께 쓴다
const meta = document.querySelector('meta[name="csrf"]');
const csrf = meta.content;

async function uploadImage(file) {
  const res = await fetch(`${meta.dataset.images}?name=${encodeURIComponent(file.name)}`, {
    method: "POST",
    headers: { "content-type": file.type || "image/unknown", "x-csrf-token": csrf, accept: "application/json" },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(res.status === 413 ? "이미지는 15MB까지 올릴 수 있습니다." : data.error || "올리지 못했습니다.");
  return data;
}
/** 여러 장을 차례로 올리며 상태를 알린다 */
async function uploadAll(files, status, each) {
  for (const f of files) {
    status.textContent = `${f.name} 올리는 중…`;
    try {
      each(await uploadImage(f), f);
      status.textContent = "";
      changed = true;
    } catch (e) {
      status.textContent = `${f.name}: ${e.message}`;
      return;
    }
  }
}

// 저장하지 않고 나가면 묻는다
let changed = false;
for (const form of document.querySelectorAll("form[data-guard]")) {
  form.addEventListener("input", () => (changed = true));
  form.addEventListener("submit", () => (changed = false));
}
addEventListener("beforeunload", (e) => changed && e.preventDefault());

for (const form of document.querySelectorAll("form[data-confirm]")) {
  form.addEventListener("submit", (e) => confirm(form.dataset.confirm) || e.preventDefault());
}

// 본문 편집기
for (const box of document.querySelectorAll("[data-editor]")) {
  const ta = box.querySelector("textarea");
  const file = box.querySelector("input[type=file]");
  const status = box.querySelector("[data-status]");
  const insert = (text, selStart, selEnd) => {
    const at = ta.selectionStart;
    ta.setRangeText(text, at, ta.selectionEnd, "end");
    if (selStart !== undefined) ta.setSelectionRange(at + selStart, at + selEnd);
    ta.focus();
    changed = true;
  };
  const wrap = (before, after, sample) => {
    const text = ta.value.slice(ta.selectionStart, ta.selectionEnd) || sample;
    insert(before + text + after, before.length, before.length + text.length);
  };
  // 고른 줄마다 앞에 기호를 붙인다
  const prefix = (mark) => {
    const from = ta.value.lastIndexOf("\n", ta.selectionStart - 1) + 1;
    ta.setSelectionRange(from, ta.selectionEnd);
    insert(ta.value.slice(from, ta.selectionEnd).split("\n").map((l) => mark + l).join("\n"));
  };
  const addImages = (files) => uploadAll(files, status, (img, f) => insert(`\n![${f.name.replace(/\.[^.]+$/, "").replace(/[[\]\\]/g, "")}](${img.url})\n`));
  const tools = {
    h2: () => prefix("## "),
    bold: () => wrap("**", "**", "굵은 글"),
    list: () => prefix("- "),
    quote: () => prefix("> "),
    link: () => wrap("[", "](https://)", "링크 글"),
    image: () => file.click(),
  };
  box.addEventListener("click", (e) => tools[e.target.dataset?.tool]?.());
  file.addEventListener("change", () => addImages([...file.files]).finally(() => (file.value = "")));
  const images = (list) => [...(list ?? [])].filter((f) => f.type.startsWith("image/"));
  ta.addEventListener("paste", (e) => {
    const files = images(e.clipboardData.files);
    if (files.length) {
      e.preventDefault();
      addImages(files);
    }
  });
  ta.addEventListener("drop", (e) => {
    const files = images(e.dataTransfer.files);
    if (files.length) {
      e.preventDefault();
      addImages(files);
    }
  });
}

// 회원 글쓰기: 고른 종류에 맞는 안내
const kind = document.querySelector("select[name=kind]");
const hints = document.querySelectorAll("[data-kind-hint]");
if (hints.length) kind.addEventListener("change", () => hints.forEach((h) => (h.hidden = h.dataset.kindHint !== kind.value)));
