import { can } from "../auth/permissions.ts";
import type { Session } from "../auth/sessions.ts";
import { itemPath, KIND, type Kind, type Release } from "../content/catalog.ts";
import { BLOCKS, MAX_FEATURED, type HomeConfig } from "../content/home.ts";
import type { Row } from "../db.ts";
import { html, raw, type Html } from "../lib/html.ts";
import type { DiskStatus } from "../ops/disk.ts";
import { STATIONS } from "../content/weather.ts";
import { DOCUMENT_EXTENSIONS, MAX_DOCUMENT_BYTES, RELEASE_EXTENSIONS } from "../lib/storage.ts";
import { fileKind, isPrerelease } from "../lib/release-name.ts";
import { fileSize, kst, kstDate, toKstInput } from "../lib/text.ts";
import { csrf, type View } from "./layout.ts";
import { postPath } from "./public.ts";

export const attr = (on: unknown, name: string) => raw(on ? ` ${name}` : "");
export const flash = (text: string, kind = "ok") => html`<p class="flash ${kind}" role="${kind === "err" ? "alert" : "status"}">${text}</p>`;
export const errorList = (errors: string[] = []) => errors.length > 0 && html`<div class="flash err" role="alert">${errors.map((e) => html`<p>${e}</p>`)}</div>`;
export const badge = (text: string, tone = "") => html`<span class="badge ${tone}">${text}</span>`;
/** 버튼 하나짜리 POST 폼 */
export const postButton = (s: Session, action: string, label: string, o: { cls?: string; confirm?: string; name?: string; value?: string } = {}) =>
  html`<form method="post" action="${action}"${o.confirm && html` data-confirm="${o.confirm}"`}>${csrf(s)}${o.name && html`<input type="hidden" name="${o.name}" value="${o.value}">`}<button class="btn ${o.cls ?? ""}">${label}</button></form>`;

export function postState(p: Row): Html {
  if (p.status === "draft") return badge("초안");
  if (p.status === "hidden") return badge("비공개", "gray");
  return new Date(p.published_at).getTime() > Date.now() ? badge(`예약 ${kst(p.published_at)}`, "amber") : badge("공개", "green");
}
const itemState = (i: Row): Html => ({ draft: badge("초안"), hidden: badge("비공개", "gray"), published: badge("공개", "green") })[i.status as "draft"];
const RELEASE_STATE: Record<string, [string, string]> = { draft: ["초안", ""], review: ["검토 중", "amber"], published: ["공개", "green"], withdrawn: ["배포 중지", "red"] };
const pre = (version: string) => isPrerelease(version) && badge("시험판", "amber");
const releaseState = (r: Row) => badge(...RELEASE_STATE[r.status]!);

// ---------- 할 일 ----------
const diskRow = (d: DiskStatus | null) => html`<li><a href="/admin/disk">서버 디스크</a>${d ? badge(`${d.disk.percent}% 사용${d.disk.percent >= d.threshold ? ", 정리 필요" : ""}`, d.disk.percent >= d.threshold ? "red" : "green") : badge("조회 안 됨", "gray")}</li>`;
function aiRow(a: Row): Html {
  const bad = [a.failed > 0 && `실패 ${a.failed}건`, a.blocked > 0 && `차단 ${a.blocked}건`].filter(Boolean).join(", ");
  return html`<li><div><a href="/admin/ai${bad && "#runs"}">AI 작업</a><p class="hint">${a.seen_at ? `${kst(a.seen_at)}에 마지막으로 연결` : "OpenClaw 를 아직 연결하지 않음"}</p></div>${bad ? badge(`오늘 ${bad}`, a.failed ? "red" : "amber") : a.connections ? badge("오늘 실패 없음", "green") : badge("연결 필요", "gray")}</li>`;
}
export function dashboard(o: { session: Session; posts: Row[]; releases: Row[]; items: Row[]; noFile: Row[]; disk: DiskStatus | null; alerts: Row[]; checkedAt: Date | null; waiting: { contributions: number; comments: number; reports: number } | null; ai: Row | null }): View {
  const w = o.waiting;
  const members = w ? ([["신고", w.reports, "reports", "red"], ["검토할 글", w.contributions, "contributions", "amber"], ["검토할 댓글", w.comments, "comments", "amber"]] as const).filter(([, n]) => n > 0) : [];
  const todo = o.alerts.length + members.length + o.releases.length + o.items.length + o.noFile.length + o.posts.length;
  return {
    title: "할 일",
    admin: "/admin",
    body: html`<div class="admin-head"><h1>할 일</h1><a class="btn primary" href="/admin/posts/new">새 글 쓰기</a></div>
      ${!todo && html`<p class="empty">지금 처리할 일이 없습니다.</p>`}
      ${o.alerts.length > 0 && html`<section class="panel"><h2>운영 알림</h2><ul class="rows">${o.alerts.map((a) => html`<li><div><a href="/admin/server#alerts">${a.title}</a><p class="hint">${a.detail}</p></div>${badge("확인 필요", "red")}</li>`)}</ul></section>`}
      ${members.length > 0 && html`<section class="panel"><h2>회원이 보낸 것</h2><ul class="rows">${members.map(([label, n, at, tone]) => html`<li><a href="/admin/community#${at}">${label}</a>${badge(`${n}건`, tone)}</li>`)}</ul></section>`}
      ${o.releases.length > 0 && html`<section class="panel"><h2>공개를 기다리는 버전</h2><ul class="rows">${o.releases.map((r) => html`<li><a href="/admin/releases/${r.id}">${r.name} ${r.version}</a>${badge("검토 중", "amber")}</li>`)}</ul></section>`}
      ${o.posts.length > 0 && html`<section class="panel"><h2>쓰는 중이거나 예약한 글</h2><ul class="rows">${o.posts.map((p) => html`<li><a href="/admin/posts/${p.id}">${p.title}</a>${postState(p)}</li>`)}</ul></section>`}
      ${o.items.length > 0 && html`<section class="panel"><h2>확인이 필요한 서비스와 프로그램</h2><ul class="rows">${o.items.map((i) => html`<li><div><a href="/admin/items/${i.id}">${i.name}</a>${i.admin_note && html`<p class="hint">${i.admin_note}</p>`}</div>${badge("초안")}</li>`)}</ul></section>`}
      ${o.noFile.length > 0 && html`<section class="panel"><h2>설치 파일이 없는 프로그램</h2><ul class="rows">${o.noFile.map((i) => html`<li><a href="/admin/items/${i.id}#releases">${i.name}</a>${badge("파일 없음", "amber")}</li>`)}</ul></section>`}
      ${can(o.session, "system") && html`<section class="panel"><h2>운영 상태</h2><ul class="rows">${diskRow(o.disk)}<li><div><a href="/admin/server">서비스와 백업</a><p class="hint">${o.checkedAt ? `${kst(o.checkedAt)}에 마지막으로 확인` : "아직 확인하지 못함"}</p></div>${o.checkedAt ? badge(o.alerts.length ? `알림 ${o.alerts.length}건` : "새 알림 없음", o.alerts.length ? "red" : "green") : badge("조회 안 됨", "gray")}</li>${aiRow(o.ai!)}</ul></section>`}
      <p class="hint">${kst(new Date())} 기준</p>`,
  };
}

// ---------- 글 ----------
export function postList(o: { posts: Row[]; q: string; status: string }): View {
  const tabs = [["", "전체"], ["draft", "초안"], ["scheduled", "예약"], ["public", "공개"], ["hidden", "비공개"]];
  return {
    title: "글",
    admin: "/admin/posts",
    body: html`<div class="admin-head"><h1>글</h1><a class="btn primary" href="/admin/posts/new">새 글 쓰기</a></div>
      <nav class="chips" aria-label="상태">${tabs.map(([k, label]) => html`<a href="/admin/posts${k && `?status=${k}`}"${attr(o.status === k, `aria-current="page"`)}>${label}</a>`)}</nav>
      <form class="search small"><input type="search" name="q" value="${o.q}" placeholder="제목" aria-label="제목으로 찾기"><button class="btn">찾기</button></form>
      ${o.posts.length ? html`<ul class="rows panel">${o.posts.map((p) => html`<li><div><a href="/admin/posts/${p.id}">${p.title}</a><p class="hint">${p.category ?? "분류 없음"} · ${p.author_name} · ${kst(p.updated_at)} 수정</p></div>${postState(p)}</li>`)}</ul>` : html`<p class="empty">글이 없습니다.</p>`}`,
  };
}

const TOOLS = [
  ["h2", "제목"],
  ["bold", "굵게"],
  ["list", "목록"],
  ["quote", "인용"],
  ["link", "링크"],
  ["image", "이미지"],
];
export const editor = (name: string, value: string, rows: number, label: string) => html`<div class="editor" data-editor>
  <div class="toolbar" role="toolbar" aria-label="${label} 서식">${TOOLS.map(([k, l]) => html`<button type="button" data-tool="${k}">${l}</button>`)}<input type="file" accept="image/*" multiple hidden></div>
  <textarea name="${name}" rows="${rows}" aria-label="${label}">${value}</textarea><p class="hint" data-status role="status"></p></div>`;
const imagePicker = (name: string, id: string | null, label: string) => html`<div class="picker" data-picker><span class="label">${label}</span>
  <input type="hidden" name="${name}" value="${id ?? ""}"><img src="${id ? `/media/${id}` : ""}" alt=""${attr(!id, "hidden")}>
  <div><button type="button" class="btn sm" data-pick>이미지 고르기</button> <button type="button" class="btn sm" data-clear${attr(!id, "hidden")}>빼기</button></div><input type="file" accept="image/*" hidden><p class="hint" data-status role="status"></p></div>`;

interface Origin {
  notes: string[];
  pending: Row[];
}
const pendingPanel = (s: Session, postId: string, pending: Row[]) => html`<section class="panel" id="pending"><h2>모아에서 아직 받지 못한 파일</h2>
  <p class="hint">이 파일을 모두 받거나 빼야 글을 공개할 수 있습니다. 모아에서 다시 보내면 이어서 받습니다.</p>
  <ul class="rows">${pending.map((f) => html`<li><div>${f.filename}<p class="hint">${f.error || "아직 오지 않았습니다."}</p></div>${postButton(s, `/admin/posts/${postId}/pending/${f.id}/exclude`, "빼고 진행", { cls: "sm", confirm: "이 파일 없이 글을 마무리합니다. 저장하지 않은 내용은 사라집니다. 계속할까요?" })}</li>`)}</ul></section>`;
const filesPanel = (s: Session, postId: string, files: Row[]) => html`<section class="panel" id="files"><h2>첨부파일</h2>
  ${files.length > 0 && html`<ul class="rows">${files.map((f) => html`<li><div><a href="/files/${f.id}">${f.filename}</a><p class="hint">${fileSize(f.size)}</p></div>${postButton(s, `/admin/posts/${postId}/files/${f.id}/delete`, "지우기", { cls: "sm danger", confirm: "이 파일을 지울까요? 저장하지 않은 글 내용도 사라집니다." })}</li>`)}</ul>`}
  <form class="upload" data-upload="/admin/posts/${postId}/files" data-max="${MAX_DOCUMENT_BYTES}"><label class="field"><span class="label">문서 추가 (최대 ${fileSize(MAX_DOCUMENT_BYTES)})</span><input type="file" name="file" accept="${DOCUMENT_EXTENSIONS.join(",")}" required></label>
    <button class="btn">올리기</button><progress max="100" value="0" hidden></progress><p class="hint" data-status role="status"></p></form>
  <p class="hint">고치던 글을 먼저 저장한 뒤 올려 주세요. PDF·한글·오피스 문서를 받습니다. 설치 파일과 압축 파일은 다운로드 메뉴에서 올립니다.</p></section>`;

export function postForm(o: { session: Session; post: Row; categories: Row[]; series: Row[]; items: Row[]; files?: Row[]; origin?: Origin | null; errors?: string[]; saved?: boolean }): View {
  const p = o.post;
  const isNew = !p.id;
  const s = o.session;
  const isPublished = p.status === "published";
  return {
    title: isNew ? "새 글" : p.title,
    admin: "/admin/posts",
    body: html`<div class="admin-head"><h1>${isNew ? "새 글" : "글 고치기"}</h1>${!isNew && postState(p)}</div>
      ${o.saved && flash("저장했습니다.")}${errorList(o.errors)}
      ${(o.origin?.notes.length ?? 0) > 0 && html`<div class="panel"><h2>모아에서 옮기면서 뺀 것</h2>${o.origin!.notes.map((n) => html`<p class="hint">${n}</p>`)}</div>`}
      ${(o.origin?.pending.length ?? 0) > 0 && pendingPanel(s, p.id, o.origin!.pending)}
      <form method="post" action="${isNew ? "/admin/posts/new" : `/admin/posts/${p.id}`}" class="post-form" data-guard>${csrf(s)}<input type="hidden" name="version" value="${p.version}">
        <div class="post-main">
          <label class="field"><span class="label">제목</span><input name="title" value="${p.title}" maxlength="150" required class="title-input"></label>
          ${editor("body", p.body ?? "", 22, "본문")}
          <label class="field"><span class="label">요약</span><textarea name="summary" rows="2" maxlength="300">${p.summary}</textarea><span class="hint">목록과 공유 미리보기에 나옵니다. 비우면 본문 앞부분을 씁니다.</span></label>
        </div>
        <div class="post-side">
          ${imagePicker("cover_id", p.cover_id, "대표 이미지")}
          <label class="field"><span class="label">분류</span><select name="category_id"><option value="">없음</option>${o.categories.map((c) => html`<option value="${c.id}"${attr(c.id === p.category_id, "selected")}>${c.name}</option>`)}</select></label>
          <label class="field"><span class="label">태그</span><input name="tags" value="${(p.tags ?? []).join(", ")}"><span class="hint">쉼표로 나눕니다.</span></label>
          <div class="two"><label class="field"><span class="label">시리즈</span><select name="series_id"><option value="">없음</option>${o.series.map((x) => html`<option value="${x.id}"${attr(x.id === p.series_id, "selected")}>${x.title}</option>`)}</select></label>
          <label class="field"><span class="label">몇 편</span><input name="series_no" type="number" min="1" max="999" value="${p.series_no}"></label></div>
          <label class="field"><span class="label">글쓴이 표시</span><input name="author_name" value="${p.author_name}" maxlength="40"></label>
          <label class="field"><span class="label">주소</span><input name="slug" value="${p.slug}" maxlength="80"><span class="hint">비우면 제목으로 만듭니다. 공개한 뒤 바꾸면 예전 주소가 새 주소로 이어집니다.</span></label>
          <fieldset class="field"><legend class="label">글에 나온 서비스와 프로그램</legend>${o.items.map((i) => html`<label class="check"><input type="checkbox" name="item_ids" value="${i.id}"${attr((p.item_ids ?? []).includes(i.id), "checked")}>${i.name}${i.status !== "published" && html` <span class="hint">비공개</span>`}</label>`)}</fieldset>
          <label class="check"><input type="checkbox" name="allow_comments" value="1"${attr(p.allow_comments, "checked")}>댓글 허용</label>
        </div>
        <div class="form-actions"><button class="btn primary" name="then" value="preview">저장하고 미리보기</button><button class="btn">저장</button>
          ${isPublished && html`<span class="hint">공개 중인 글은 저장하면 바로 바뀝니다.</span>`}</div>
      </form>
      ${!isNew && filesPanel(s, p.id, o.files ?? [])}
      ${
        !isNew &&
        html`<div class="more-actions">${isPublished && new Date(p.published_at) <= new Date() && html`<a class="btn" href="${postPath(p)}">공개된 글 보기</a>`}
        ${isPublished && can(s, "review") && postButton(s, `/admin/posts/${p.id}/unpublish`, new Date(p.published_at) > new Date() ? "예약 취소" : "공개 취소", { confirm: "외부에서 이 글과 이미지를 볼 수 없게 됩니다. 계속할까요?" })}
        ${!isPublished && postButton(s, `/admin/posts/${p.id}/delete`, "글 지우기", { cls: "danger", confirm: "지운 글은 되돌릴 수 없습니다. 지울까요?" })}</div>`
      }`,
  };
}

export function postPreviewBar(s: Session, p: Row, o: { error: string; pending: Row[]; risks: string[]; hasFiles: boolean }): Html {
  const isPublic = p.status === "published" && new Date(p.published_at) <= new Date();
  const err = { empty: "본문이 비어 있어 공개할 수 없습니다.", time: "예약 시각은 지금보다 뒤여야 합니다.", pending: "아직 받지 못한 파일이 있어 공개할 수 없습니다.", broken: "저장된 파일 일부가 사라졌거나 바뀌어 공개하지 않았습니다. 글에서 해당 파일을 다시 올려 주세요." }[o.error];
  return html`<div class="preview-bar"><div><b>미리보기</b> ${postState(p)} <a href="/admin/posts/${p.id}">고치기</a></div>
    ${err && flash(err, "err")}
    ${o.pending.length > 0 && html`<div class="checks"><b>받지 못한 파일 ${o.pending.length}개</b><ul>${o.pending.map((f) => html`<li>${f.filename}: ${f.error || "아직 오지 않았습니다."}</li>`)}</ul><a href="/admin/posts/${p.id}#pending">처리하기</a></div>`}
    ${(o.risks.length > 0 || (o.hasFiles && !isPublic)) && html`<div class="checks"><b>공개하기 전에 확인하세요</b><ul>${o.risks.map((r) => html`<li>${r}</li>`)}${o.hasFiles && html`<li>첨부 문서에는 작성자 이름 같은 정보가 남아 있을 수 있습니다.</li>`}</ul></div>`}
    ${
      isPublic
        ? html`<a class="btn" href="${postPath(p)}">공개된 글 보기</a>`
        : can(s, "review")
          ? o.pending.length === 0 && html`<div class="publish">${postButton(s, `/admin/posts/${p.id}/publish`, "지금 공개", { cls: "primary", confirm: "누구나 볼 수 있게 공개합니다. 계속할까요?" })}
        <form method="post" action="/admin/posts/${p.id}/publish">${csrf(s)}<input type="hidden" name="when" value="later"><label><span class="sr">예약 시각(한국 시간)</span><input type="datetime-local" name="at" required value="${p.status === "published" ? toKstInput(p.published_at) : ""}"></label><button class="btn">예약 공개</button></form>
        <span class="hint">예약 시각은 한국 시간입니다.</span></div>`
          : html`<p class="hint">검토 권한이 있는 운영자가 공개합니다.</p>`
    }</div>`;
}

// ---------- 시리즈·분류 ----------
export function taxonomy(o: { session: Session; series: Row[]; categories: Row[]; error: string }): View {
  const s = o.session;
  const err = { title: "이름을 입력해 주세요.", dup: "같은 이름이나 주소가 이미 있습니다." }[o.error];
  const seriesForm = (x: Row) => html`<form method="post" action="/admin/series" class="line-form">${csrf(s)}<input type="hidden" name="id" value="${x.id}">
    <label class="field grow"><span class="label">제목</span><input name="title" value="${x.title}" maxlength="100" required></label>
    <label class="field"><span class="label">주소</span><input name="slug" value="${x.slug}" maxlength="80"></label>
    <label class="field num"><span class="label">순서</span><input type="number" name="sort" min="0" value="${x.sort ?? 0}"></label>
    <label class="field full"><span class="label">소개</span><input name="description" value="${x.description}" maxlength="500"></label>
    <label class="check"><input type="checkbox" name="is_public" value="1"${attr(x.is_public ?? true, "checked")}>공개</label><button class="btn sm">저장</button></form>`;
  const categoryForm = (x: Row) => html`<form method="post" action="/admin/categories" class="line-form">${csrf(s)}<input type="hidden" name="id" value="${x.id}">
    <label class="field grow"><span class="label">이름</span><input name="name" value="${x.name}" maxlength="40" required></label>
    <label class="field"><span class="label">주소</span><input name="slug" value="${x.slug}" maxlength="40"></label>
    <label class="field num"><span class="label">순서</span><input type="number" name="sort" min="0" value="${x.sort ?? 0}"></label><button class="btn sm">저장</button></form>`;
  const entry = (x: Row, kind: string, label: string, form: Html) => html`<details class="entry"><summary>${label} <span class="hint">글 ${x.n}</span></summary>${form}
    ${postButton(s, `/admin/${kind}/${x.id}/delete`, "지우기", { cls: "sm danger", confirm: "글은 그대로 남고 연결만 풀립니다. 지울까요?" })}</details>`;
  return {
    title: "시리즈·분류",
    admin: "/admin/series",
    body: html`<div class="admin-head"><h1>시리즈·분류</h1></div>${err && flash(err, "err")}
      <section class="panel"><h2>시리즈</h2><p class="hint">공개한 글이 한 편 이상 있어야 방문자에게 보입니다.</p>${o.series.map((x) => entry(x, "series", x.title, seriesForm(x)))}
        <details class="entry"${attr(!o.series.length, "open")}><summary>새 시리즈</summary>${seriesForm({})}</details></section>
      <section class="panel"><h2>분류</h2>${o.categories.map((x) => entry(x, "categories", x.name, categoryForm(x)))}
        <details class="entry"><summary>새 분류</summary>${categoryForm({ sort: o.categories.length })}</details></section>`,
  };
}

// ---------- 홈 ----------
const mover = html`<span class="mover"><button type="button" class="btn sm" data-move="-1" aria-label="위로">↑</button><button type="button" class="btn sm" data-move="1" aria-label="아래로">↓</button></span>`;
export function homeForm(o: { session: Session; config: HomeConfig; posts: Row[]; saved: boolean }): View {
  return {
    title: "홈 화면",
    admin: "/admin/home",
    body: html`<div class="admin-head"><h1>홈 화면</h1><a class="btn" href="/">홈 보기</a></div>${o.saved && flash("저장했습니다.")}
      <form method="post" action="/admin/home" data-guard>${csrf(o.session)}
        <section class="panel"><h2>추천 글</h2><p class="hint">첫 번째가 대표 글입니다. 고르지 않으면 최근 글이 자동으로 올라갑니다.</p>
          ${Array.from({ length: MAX_FEATURED }, (_, i) => html`<label class="field"><span class="label">${i ? `보조 글 ${i}` : "대표 글"}</span><select name="featured"><option value="">자동 또는 없음</option>${o.posts.map((p) => html`<option value="${p.id}"${attr(o.config.featured[i] === p.id, "selected")}>${p.title}</option>`)}</select></label>`)}</section>
        <section class="panel"><h2>화면 순서</h2><p class="hint">보여 줄 내용이 없는 칸은 켜 두어도 나타나지 않습니다.</p>
          <ul class="rows" data-sortable>${o.config.blocks.map((b) => html`<li><label class="check"><input type="hidden" name="block" value="${b.key}"><input type="checkbox" name="on" value="${b.key}"${attr(b.on, "checked")}>${BLOCKS[b.key]}${b.key === "community" && html` <span class="hint">승인한 ‘써 본 이야기’</span>`}</label>${mover}</li>`)}</ul></section>
        <section class="panel"><h2>날씨 요약</h2><label class="field"><span class="label">지점</span><select name="station">${Object.entries(STATIONS).map(([id, name]) => html`<option value="${id}"${attr(o.config.station === id, "selected")}>${name}</option>`)}</select><span class="hint">날씨를 불러오지 못하거나 관측이 두 시간 넘게 늦으면 바로가기만 보여 줍니다.</span></label></section>
        <div class="form-actions"><button class="btn primary">저장</button></div></form>`,
  };
}

// ---------- 모아 연결 ----------
export function moaPage(o: { session: Session; key: Row | null; newKey?: string; transfers: Row[]; origin: string }): View {
  const s = o.session;
  const make = (label: string, cls: string, confirm?: string) => postButton(s, "/admin/moa/key", label, { cls, confirm });
  return {
    title: "모아 연결",
    admin: "/admin/moa",
    body: html`<div class="admin-head"><h1>모아 연결</h1>${o.key && badge("연결됨", "green")}</div>
      <p class="hint">누니 모아에서 고른 메모를 포탈의 비공개 초안으로 복사합니다. 옮긴 뒤에는 모아의 메모를 고치거나 지워도 포탈 글이 바뀌지 않습니다.</p>
      ${o.newKey && html`<section class="panel"><h2>새 연결 키</h2><label class="field"><span class="label">키는 지금 한 번만 보입니다. 모아 설정에 붙여 넣으세요.</span><input value="${o.newKey}" readonly data-select></label><p class="hint">포탈 주소: ${o.origin}</p></section>`}
      <section class="panel"><h2>연결 키</h2>
        ${
          o.key
            ? html`<p class="hint">${kst(o.key.created_at)}에 만듦 · ${o.key.last_used_at ? `${kst(o.key.last_used_at)}에 마지막으로 씀` : "아직 쓰지 않음"}</p>
          <div class="more-actions">${make("키 새로 만들기", "", "지금 쓰는 키는 바로 못 쓰게 됩니다. 계속할까요?")}${postButton(s, "/admin/moa/disconnect", "연결 끊기", { cls: "danger", confirm: "모아에서 더는 글을 보낼 수 없습니다. 이미 옮긴 글은 그대로 남습니다. 끊을까요?" })}</div>`
            : html`<p class="hint">모아 설정에 ‘누니 포탈에 게시’ 항목이 있을 때 이 키로 연결합니다.</p><div class="more-actions">${make("연결 키 만들기", "primary")}</div>`
        }</section>
      <section class="panel"><h2>모아에서 받은 글</h2>${o.transfers.length ? html`<ul class="rows">${o.transfers.map((t) => html`<li><div>${t.post_id ? html`<a href="/admin/posts/${t.post_id}">${t.title}</a>` : t.title}<p class="hint">${kst(t.created_at)} 받음${t.post_id && t.pending > 0 && ` · 받지 못한 파일 ${t.pending}개`}</p></div>${t.post_id ? postState(t) : badge("지움", "gray")}</li>`)}</ul>` : html`<p class="hint">아직 받은 글이 없습니다.</p>`}</section>`,
  };
}

// ---------- 서비스·다운로드 ----------
export function itemList(o: { session: Session; kind: Kind; items: Row[] }): View {
  const base = `/admin${KIND[o.kind].path}`;
  return {
    title: KIND[o.kind].label,
    admin: base,
    body: html`<div class="admin-head"><h1>${KIND[o.kind].label}</h1><a class="btn primary" href="${base}/new">${o.kind === "service" ? "서비스 추가" : "프로그램 추가"}</a></div>
      <form method="post" action="${base}/order" data-guard>${csrf(o.session)}<ul class="rows panel" data-sortable>${o.items.map(
        (i) => html`<li><input type="hidden" name="id" value="${i.id}"><div><a href="/admin/items/${i.id}">${i.name}</a><p class="hint">${o.kind === "service" ? i.public_url || "주소 없음" : i.release_version ? `기본 버전 ${i.release_version}` : "설치 파일 없음"}</p></div>${itemState(i)}${mover}</li>`,
      )}</ul>${o.items.length > 1 && html`<button class="btn">순서 저장</button>`}</form>`,
  };
}

const tri = (name: string, label: string, value: string, hint = "") => html`<label class="field"><span class="label">${label}</span><select name="${name}">${[["unknown", "확인 전"], ["yes", "지원"], ["no", "지원 안 함"]].map(([k, l]) => html`<option value="${k}"${attr((value ?? "unknown") === k, "selected")}>${l}</option>`)}</select>${hint && html`<span class="hint">${hint}</span>`}</label>`;
export const area = (name: string, label: string, value: string, rows = 4) => html`<label class="field"><span class="label">${label}</span><textarea name="${name}" rows="${rows}">${value}</textarea></label>`;
export const input = (name: string, label: string, value: string, o: { hint?: string; type?: string; required?: boolean; max?: number } = {}) =>
  html`<label class="field"><span class="label">${label}</span><input name="${name}" type="${o.type ?? "text"}" value="${value}" maxlength="${o.max ?? 200}"${attr(o.required, "required")}>${o.hint && html`<span class="hint">${o.hint}</span>`}</label>`;
const shotRow = (s: { id: string; alt: string }) => html`<li><img src="${s.id ? `/media/${s.id}` : ""}" alt=""><input type="hidden" name="shot_id" value="${s.id}"><input name="shot_alt" value="${s.alt}" placeholder="무엇이 보이는 화면인지" aria-label="화면 설명" maxlength="200"${attr(s.id, "required")}><button type="button" class="btn sm" data-remove>빼기</button></li>`;

export function itemForm(o: { session: Session; kind: Kind; item: Row; shots: Row[]; releases: Release[]; maxBytes?: number; errors?: string[]; saved?: boolean }): View {
  const i = o.item;
  const s = o.session;
  const base = `/admin${KIND[o.kind].path}`;
  const service = o.kind === "service";
  return {
    title: i.name || "추가",
    admin: base,
    body: html`<div class="admin-head"><h1>${i.id ? i.name : service ? "서비스 추가" : "프로그램 추가"}</h1>${i.id && itemState(i)}</div>
      ${o.saved && flash("저장했습니다.")}${errorList(o.errors)}
      <form method="post" action="${i.id ? `/admin/items/${i.id}` : `${base}/new`}" class="panel" data-guard>${csrf(s)}<input type="hidden" name="version" value="${i.version}">
        <div class="two">${input("name", "이름", i.name, { required: true, max: 60 })}${input("slug", "주소", i.slug, { hint: "비우면 이름으로 만듭니다.", max: 60 })}</div>
        ${input("tagline", "한 줄 소개", i.tagline, { max: 120 })}
        ${
          service
            ? html`${input("public_url", "서비스 주소", i.public_url, { type: "url", hint: "https:// 로 시작하는, 실제로 열리는 주소", max: 500 })}
              <div class="two">${tri("mobile_support", "모바일 지원", i.mobile_support)}${tri("pwa_support", "앱 설치(PWA) 지원", i.pwa_support, "‘지원’일 때만 설치 안내가 나옵니다.")}</div>
              ${input("install_url", "설치 진입 주소", i.install_url, { type: "url", hint: "비우면 서비스 주소를 씁니다.", max: 500 })}`
            : input("os", "운영체제", i.os, { hint: "예: Windows 10/11 (x64)", max: 100 })
        }
        ${editor("description", i.description ?? "", 8, "소개")}
        ${service && html`${area("highlights", "대표 콘텐츠", i.highlights, 5)}<p class="hint">홈과 이야기 목록에 나옵니다. 한 줄에 하나씩 ‘제목 | 설명 | 주소 | 덧붙임’으로 적습니다. 주소를 비우면 서비스 주소가 열리고, 덧붙임은 작은 글씨로 나옵니다.${i.seed_key === "service:weather" && " 날씨 이야기는 여기에 적지 않아도 날씨 서비스에서 자동으로 받아 옵니다."}</p>`}
        ${!service && html`${area("install_guide", "설치 방법", i.install_guide)}${area("terms", "사용 조건", i.terms)}`}
        <div class="two">${input("access_note", "이용 안내", i.access_note, { hint: "예: 로그인이 필요합니다" })}${input("contact_url", "문의 주소", i.contact_url, { type: "url", max: 500 })}</div>
        ${imagePicker("icon_id", i.icon_id, "아이콘")}${i.icon_path && !i.icon_id && html`<p class="hint">지금은 공식 로고를 쓰고 있습니다. 이미지를 고르면 바뀝니다.</p>`}
        <div class="field shots-edit" data-shots><span class="label">실제 화면</span><ul>${o.shots.map((x) => shotRow(x as { id: string; alt: string }))}</ul><template>${shotRow({ id: "", alt: "" })}</template>
          <button type="button" class="btn sm" data-pick>화면 이미지 추가</button><input type="file" accept="image/*" multiple hidden><p class="hint" data-status role="status"></p></div>
        ${area("admin_note", "운영 메모 (관리자만 봄)", i.admin_note, 2)}
        <div class="form-actions"><button class="btn primary">저장</button>${i.id && html`<a class="btn" href="/admin/items/${i.id}/preview">저장된 내용 미리보기</a>`}</div></form>
      ${i.id && !service && releasesPanel(s, i, o.releases, o.maxBytes ?? 0)}
      ${
        i.id &&
        html`<div class="more-actions">${i.status === "published" ? html`<a class="btn" href="${itemPath(i)}">공개 화면 보기</a>${postButton(s, `/admin/items/${i.id}/status`, "공개 중지", { name: "to", value: "hidden", confirm: "외부에서 볼 수 없게 됩니다. 계속할까요?" })}` : html`${postButton(s, `/admin/items/${i.id}/status`, "공개", { cls: "primary", name: "to", value: "published", confirm: "누구나 볼 수 있게 공개합니다. 계속할까요?" })}${postButton(s, `/admin/items/${i.id}/delete`, "지우기", { cls: "danger", confirm: "되돌릴 수 없습니다. 지울까요?" })}`}</div>`
      }`,
  };
}

const releasesPanel = (s: Session, i: Row, releases: Release[], maxBytes: number) => html`<section class="panel" id="releases"><h2>버전</h2>
  ${releases.length ? html`<ul class="rows">${releases.map((r) => html`<li><div><a href="/admin/releases/${r.id}">${r.version}</a><p class="hint">${kstDate(`${r.released_on}T00:00:00+09:00`)}${r.files.length ? ` · ${r.files[0]!.filename}${r.files.length > 1 ? ` 외 ${r.files.length - 1}개` : ""}` : " · 파일 없음"}</p></div>${pre(r.version)}${r.id === i.current_release_id && badge("기본", "blue")}${releaseState(r)}</li>`)}</ul>` : html`<p class="hint">등록한 버전이 없습니다.</p>`}
  <div class="drop" data-drop="/admin/items/${i.id}" data-max="${maxBytes}"><p><b>설치 파일을 여기에 끌어다 놓으세요</b></p><p class="hint">파일 이름에서 버전과 종류를 읽어 버전별 초안으로 묶습니다. 파일마다 최대 ${fileSize(maxBytes)}.</p><button type="button" class="btn" data-pick>파일 고르기</button><input type="file" accept="${RELEASE_EXTENSIONS.join(",")}" multiple hidden>
    <ul class="drop-list" hidden></ul><div class="more-actions" data-go hidden><button type="button" class="btn primary" data-send>초안으로 올리기</button><button type="button" class="btn" data-cancel>취소</button></div><p class="hint" data-status role="status"></p></div>
  <details class="entry"><summary>파일 없이 버전만 만들기</summary><form method="post" action="/admin/items/${i.id}/releases">${csrf(s)}
    <div class="two">${input("version", "버전", "", { required: true, hint: "예: 1.2.0", max: 40 })}${input("released_on", "배포일", kst(new Date()).slice(0, 10), { type: "date", required: true })}</div>${area("changelog", "달라진 점", "")}<button class="btn">초안 만들기</button></form></details></section>`;

export const itemPreviewBar = (s: Session, i: Row): Html => html`<div class="preview-bar"><div><b>미리보기</b> ${itemState(i)} <a href="/admin/items/${i.id}">고치기</a></div>
  ${i.status !== "published" && postButton(s, `/admin/items/${i.id}/status`, "공개", { cls: "primary", name: "to", value: "published", confirm: "누구나 볼 수 있게 공개합니다. 계속할까요?" })}</div>`;

export function releasePage(o: { session: Session; release: Row; files: Row[]; error: string; maxBytes: number }): View {
  const r = o.release;
  const s = o.session;
  const act = (action: string, label: string, cls = "", confirm = "") => postButton(s, `/admin/releases/${r.id}/status`, label, { cls, confirm: confirm || undefined, name: "action", value: action });
  const isCurrent = r.current_release_id === r.id;
  const err = {
    nofile: "설치 파일을 먼저 올려 주세요.",
    verify: "저장된 파일이 등록할 때와 다릅니다. 공개하지 않았습니다. 초안으로 되돌려 파일을 다시 올려 주세요.",
    archive: "NAS 의 원본을 확인하지 못해 공개하지 않았습니다. NAS 연결을 확인한 뒤 다시 시도해 주세요.",
    state: "그사이 상태가 바뀌었습니다. 지금 상태를 확인해 주세요.",
  }[o.error];
  return {
    title: `${r.name} ${r.version}`,
    admin: "/admin/downloads",
    body: html`<p class="crumb"><a href="/admin/items/${r.item_id}#releases">${r.name}</a></p>
      <div class="admin-head"><h1>${r.version}</h1>${pre(r.version)}${isCurrent && badge("기본", "blue")}${releaseState(r)}</div>${err && flash(err, "err")}
      <section class="panel"><h2>파일</h2>${o.files.length > 0 && html`<ul class="rows">${o.files.map((f, n) => html`<li><div><a href="/downloads/file/${f.id}">${f.filename}</a> ${n === 0 && o.files.length > 1 && badge("대표", "blue")}<p class="hint">${fileKind(f.filename).label} · ${fileSize(f.size)}${f.verified_at && ` · ${kst(f.verified_at)} 검증`}</p><code class="hash">${f.sha256}</code></div>${n > 0 && postButton(s, `/admin/releases/${r.id}/files/${f.id}/primary`, "대표로", { cls: "sm" })}${r.status === "draft" && postButton(s, `/admin/releases/${r.id}/files/${f.id}/delete`, "지우기", { cls: "sm danger", confirm: "이 파일을 지울까요?" })}</li>`)}</ul>`}
        ${r.status === "draft" ? html`<form class="upload" data-upload="/admin/releases/${r.id}/files" data-max="${o.maxBytes}"><label class="field"><span class="label">설치 파일 (최대 ${fileSize(o.maxBytes)})</span><input type="file" name="file" accept="${RELEASE_EXTENSIONS.join(",")}" required></label>
          <label class="field"><span class="label">SHA-256 검증값 (선택)</span><input name="sha256" maxlength="64" pattern="[0-9a-fA-F]{64}" placeholder="빌드할 때 받은 값을 넣으면 대조합니다"></label><button class="btn">올리기</button><progress max="100" value="0" hidden></progress><p class="hint" data-status role="status"></p></form>` : !o.files.length && html`<p class="hint">파일이 없습니다.</p>`}</section>
      <form method="post" action="/admin/releases/${r.id}" class="panel" data-guard>${csrf(s)}${input("released_on", "배포일", r.released_on, { type: "date", required: true })}${area("changelog", "달라진 점", r.changelog, 6)}<button class="btn">저장</button></form>
      <div class="more-actions">
        ${r.status === "draft" && html`${act("review", "검토 요청", "primary")}${!r.published_at && postButton(s, `/admin/releases/${r.id}/delete`, "버전 지우기", { cls: "danger", confirm: "버전과 파일을 지웁니다. 계속할까요?" })}`}
        ${r.status === "review" && html`${act("publish", "검증하고 공개", "primary", "파일을 다시 검증한 뒤 공개합니다. 지금 기본 버전보다 낮거나 시험판이면 ‘다른 버전’에 보입니다. 계속할까요?")}${act("back", "초안으로")}`}
        ${r.status === "published" && html`${!isCurrent && act("current", "기본 버전으로 바꾸기", "primary", `방문자가 받는 기본 버전을 ${r.version}(으)로 바꿉니다. 계속할까요?`)}${act("withdraw", "배포 중지", "danger", "이 버전은 직접 주소로도 받을 수 없게 됩니다. 계속할까요?")}`}
        ${r.status === "withdrawn" && act("review", "다시 검토")}
      </div>`,
  };
}

// ---------- 사용자 ----------
const ACTIONS: Record<string, string> = {
  "login.staff": "운영자 로그인", "home.save": "홈 화면 저장", "category.save": "분류 저장", "categories.delete": "분류 삭제", "series.save": "시리즈 저장", "series.delete": "시리즈 삭제",
  "post.create": "글 작성", "post.update": "글 수정", "post.publish": "글 공개", "post.schedule": "글 예약", "post.unpublish": "글 공개 취소", "post.delete": "글 삭제",
  "post.file_add": "첨부파일 추가", "post.file_delete": "첨부파일 삭제",
  "moa.key": "모아 연결 키 발급", "moa.disconnect": "모아 연결 끊기", "moa.receive": "모아에서 초안 받음", "moa.cancel": "모아 전송 취소", "moa.exclude": "받지 못한 파일 제외",
  "item.create": "서비스·프로그램 추가", "item.update": "서비스·프로그램 수정", "item.publish": "서비스·프로그램 공개", "item.hide": "서비스·프로그램 공개 중지", "item.delete": "서비스·프로그램 삭제", "item.order": "순서 변경",
  "release.create": "버전 추가", "release.primary": "대표 파일 변경", "release.update": "버전 수정", "release.delete": "버전 삭제", "release.file_add": "파일 추가", "release.file_delete": "파일 삭제", "release.verify_failed": "파일 검증 실패",
  "community.publish": "회원 글 승인", "community.close": "회원 글에 답변", "community.return": "회원 글 돌려보냄", "community.hide": "회원 글 내림", "community.delete": "회원 글 삭제",
  "comment.public": "댓글 승인", "comment.hidden": "댓글 숨김", "report.dismiss": "신고 확인, 그대로 둠", "report.hide": "신고받은 글·댓글 내림",
  "disk.run": "디스크 정리 실행",
  "link.save": "관리 링크 저장", "link.import": "관리 링크 여러 개 추가", "link.delete": "관리 링크 삭제", "link.order": "관리 링크 순서 변경",
  "project.save": "프로젝트 저장", "project.delete": "프로젝트 삭제", "project.deploy": "배포 기록 추가", "project.deploy_delete": "배포 기록 삭제", "alert.ack": "운영 알림 확인",
  "release.review": "버전 검토 요청", "release.back": "버전 초안으로 되돌림", "release.publish": "버전 공개", "release.current": "기본 버전 변경", "release.withdraw": "버전 배포 중지",
};

export function usersPage(o: { users: Row[]; logs: Row[]; issuer: string }): View {
  return {
    title: "사용자",
    admin: "/admin/users",
    body: html`<div class="admin-head"><h1>사용자</h1><a class="btn primary" href="${o.issuer}/admin/users">누니 ID에서 회원 관리</a></div>
      <p class="hint">회원 정지, 역할 변경, 탈퇴는 누니 ID에서 합니다. 바뀐 역할은 다시 로그인할 때 적용되고, 운영자 로그인은 8시간마다 끝납니다.</p>
      <section class="panel"><h2>포탈에 로그인한 사람</h2><ul class="rows">${o.users.map((u) => html`<li><span>${u.nickname || "닉네임 없음"} <span class="hint">${kst(u.last_login_at)}</span></span>${badge(u.platform_admin ? "전체 관리자" : ({ brand_admin: "브랜드 관리자", staff: "작성자" }[u.brand_role as string] ?? "회원"), u.platform_admin || u.brand_role !== "customer" ? "blue" : "")}</li>`)}</ul></section>
      <section class="panel"><h2>최근 작업 기록</h2><ul class="rows">${o.logs.map((l) => html`<li><span>${ACTIONS[l.action] ?? l.action} <span class="hint">${l.detail.title ?? l.detail.name ?? ""} ${l.detail.version ?? ""}</span></span><span class="hint">${l.nickname ?? ""} ${kst(l.at)}</span></li>`)}</ul></section>`,
  };
}
