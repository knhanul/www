// 함께하기, 회원 글쓰기, 댓글, 신고, 내 계정. 회원이 쓴 값은 모두 html`` 로 이스케이프하고 본문만 마크다운으로 그린다.
import { can, PERM_LABEL } from "../auth/permissions.ts";
import type { Session } from "../auth/sessions.ts";
import { itemPath } from "../content/catalog.ts";
import { KINDS, MAX_BODY, MAX_COMMENT, MAX_MEMBER_IMAGES, MAX_TITLE, REASONS, type ContributionKind, type ReportKind, type TargetKind } from "../content/community.ts";
import type { Row } from "../db.ts";
import { html, type Html } from "../lib/html.ts";
import { excerpt, renderMarkdown } from "../lib/markdown.ts";
import { kst } from "../lib/text.ts";
import { attr, badge, editor, errorList, postButton } from "./admin.ts";
import { csrf, type View } from "./layout.ts";
import { contributionList, contributionPath, empty, head, pager, postPath, time, wrap } from "./public.ts";

const kindOf = (c: Row) => KINDS[c.kind as ContributionKind];
export const login = (next: string) => `/auth/nuni/login?next=${encodeURIComponent(next)}`;

const STATE: Record<string, [string, string]> = { pending: ["검토 중", "amber"], public: ["공개", "green"], returned: ["수정 요청", "red"], closed: ["답변 완료", "blue"], hidden: ["비공개", "gray"] };
export const contributionState = (c: Row): Html => badge(...STATE[c.state]!);
export const commentState = (m: Row): Html => (m.state === "pending" ? badge("검토 중", "amber") : m.state === "hidden" ? badge("비공개", "gray") : badge("공개", "green"));

// ---------- 목록 ----------
export function togetherPage(o: { loginOn: boolean; kind: ContributionKind | null; list: Row[]; total: number; page: number }): View {
  const qs = new URLSearchParams({ ...(o.kind ? { kind: o.kind } : {}), ...(o.page > 1 ? { page: String(o.page) } : {}) }).toString();
  const tab = (k: ContributionKind | null, label: string) => html`<a href="/together${k && `?kind=${k}`}"${attr(o.kind === k, `aria-current="page"`)}>${label}</a>`;
  return {
    title: o.kind ? KINDS[o.kind].label : "함께하기",
    canonical: `/together${qs && `?${qs}`}`,
    body: wrap(html`<header class="page-head with-action"><div><h1>함께하기</h1><p>써 본 이야기, 궁금한 점, 고칠 점을 나누는 곳입니다.</p></div>
      ${o.loginOn && html`<a class="btn primary" href="/together/new${o.kind && `?kind=${o.kind}`}" rel="nofollow">글쓰기</a>`}</header>
      <nav class="chips" aria-label="종류">${tab(null, "전체")}${(Object.keys(KINDS) as ContributionKind[]).map((k) => tab(k, KINDS[k].label))}</nav>
      ${o.list.length ? contributionList(o.list) : empty("아직 올라온 글이 없습니다. 보내 주신 글은 운영자가 확인한 뒤 여기에 올라옵니다.")}
      ${pager("/together", o.kind ? { kind: o.kind } : {}, o.page, o.total)}`),
  };
}

// ---------- 글 ----------
/** 글쓴이에게만 보이는 상태 안내 */
function ownBar(s: Session, c: Row): Html {
  const text = {
    pending: c.is_private ? "운영자에게 보냈습니다. 답변이 오면 이 화면에 나옵니다." : "운영자가 확인하고 있습니다. 승인되면 다른 사람에게도 보입니다.",
    public: "공개된 글입니다. 고치면 다시 승인될 때까지 다른 사람에게 보이지 않습니다.",
    returned: "고친 뒤 저장하면 다시 검토합니다.",
    closed: "공개하지 않고 답변을 드린 글입니다.",
    hidden: "운영자가 공개를 멈춘 글입니다. 고친 뒤 저장하면 다시 검토합니다.",
  }[c.state as "pending"];
  return html`<div class="own-bar">${contributionState(c)}${c.is_private && html` ${badge("운영자만 보기", "gray")}`}<p>${text}</p>
    ${(c.state === "returned" || c.state === "hidden") && c.return_note && html`<p class="plain"><b>운영자 안내:</b> ${c.return_note}</p>`}
    <div class="btns"><a class="btn sm" href="${contributionPath(c)}/edit">고치기</a>${postButton(s, `${contributionPath(c)}/delete`, "지우기", { cls: "sm danger", confirm: "글과 댓글이 모두 지워지고 되돌릴 수 없습니다. 지울까요?" })}</div></div>`;
}
/** 회원 화면과 검토 화면이 함께 쓰는 글 본문 */
export const contributionBody = (c: Row): Html => html`<header><a class="cat" href="/together?kind=${c.kind}">${kindOf(c).label}</a><h1>${c.title}</h1>
    <p class="meta"><span>${c.author}</span>${time(c.published_at ?? c.created_at)}${c.item_name && (c.item_public ? html`<a href="${itemPath({ kind: c.item_kind, slug: c.item_slug })}">${c.item_name}</a>` : html`<span>${c.item_name}</span>`)}</p></header>
  <div class="prose">${renderMarkdown(c.body, { member: true })}</div>`;

export function contributionPage(o: { session: Session | null; c: Row; comments: Html | false }): View {
  const { c, session: s } = o;
  const mine = s !== null && c.author_id === s.userId;
  const open = c.state === "public";
  return {
    title: c.title,
    description: excerpt(c.body, 150),
    canonical: open ? contributionPath(c) : undefined,
    article: open ? { publishedAt: c.published_at, updatedAt: c.updated_at, author: c.author } : undefined,
    forms: true,
    body: html`<article class="wrap article">${mine && ownBar(s, c)}${contributionBody(c)}
      ${(open || c.state === "closed") && c.answer && html`<section class="answer"><h2>누니 답변</h2><div class="prose">${renderMarkdown(c.answer)}</div></section>`}
      ${open && !mine && s && html`<p class="contrib-foot">${reportLink("contribution", c.id)}</p>`}${o.comments}</article>`,
  };
}

export function contributionForm(o: { c: Row; items: Row[]; errors?: string[] }, s: Session): View {
  const { c } = o;
  const kind = (c.kind ?? "story") as ContributionKind;
  return {
    title: c.id ? "글 고치기" : "글쓰기",
    forms: true,
    body: html`<div class="wrap page article">${head(c.id ? "글 고치기" : "글쓰기", c.state === "public" ? "저장하면 다시 승인될 때까지 이 글이 다른 사람에게 보이지 않습니다." : "보낸 글은 운영자가 확인한 뒤 공개합니다.")}
      ${errorList(o.errors)}
      <form method="post" action="${c.id ? `${contributionPath(c)}/edit` : "/together/new"}" data-guard>${csrf(s)}<input type="hidden" name="version" value="${c.version}">
        <div class="two"><label class="field"><span class="label">종류</span><select name="kind">${(Object.keys(KINDS) as ContributionKind[]).map((k) => html`<option value="${k}"${attr(k === kind, "selected")}>${KINDS[k].label}</option>`)}</select></label>
        <label class="field"><span class="label">서비스나 프로그램 (선택)</span><select name="item_id"><option value="">고르지 않음</option>${o.items.map((i) => html`<option value="${i.id}"${attr(i.id === c.item_id, "selected")}>${i.name}</option>`)}</select></label></div>
        <label class="field"><span class="label">제목</span><input name="title" value="${c.title}" maxlength="${MAX_TITLE}" required></label>
        ${editor("body", c.body ?? "", 14, "본문")}
        <ul class="hint">${(Object.keys(KINDS) as ContributionKind[]).map((k) => html`<li data-kind-hint="${k}"${attr(k !== kind, "hidden")}>${KINDS[k].hint}</li>`)}
          <li>이미지는 ${MAX_MEMBER_IMAGES}장까지 넣을 수 있습니다. 비밀번호, 전화번호, 주소 같은 개인정보는 적지 마세요.</li></ul>
        <label class="check"><input type="checkbox" name="is_private" value="1"${attr(c.is_private, "checked")}>운영자만 보기 <span class="hint">공개하지 않고 답변만 받습니다.</span></label>
        <div class="form-actions"><button class="btn primary">${c.id ? "저장하고 다시 검토받기" : "보내기"}</button><a class="btn" href="${c.id ? contributionPath(c) : "/together"}">취소</a></div>
      </form></div>`,
  };
}

// ---------- 댓글 ----------
const reportLink = (kind: ReportKind, id: string) => html`<a class="report-link" href="/report?kind=${kind}&amp;id=${id}" rel="nofollow">신고</a>`;

export function commentsSection(o: { session: Session | null; kind: TargetKind; id: string; path: string; open: boolean; loginOn: boolean; list: Row[] }): Html | undefined {
  const { session: s, list } = o;
  if (!list.length && !(o.open && (s || o.loginOn))) return undefined;
  const count = list.filter((m) => m.state === "public").length;
  return html`<section class="comments" id="comments"><h2>댓글${count > 0 && ` ${count}`}</h2>
    ${list.length > 0 && html`<ul>${list.map((m) => html`<li id="comment-${m.id}"><header><b>${m.author}</b>${m.by_operator && badge("운영자", "blue")}<span class="meta">${kst(m.created_at)}</span>${m.state !== "public" && commentState(m)}
      ${m.mine ? postButton(s!, `/comments/${m.id}/delete`, "지우기", { cls: "sm danger", confirm: "댓글을 지울까요?" }) : s && reportLink("comment", m.id)}</header><p class="plain">${m.body}</p></li>`)}</ul>`}
    ${
      !o.open
        ? html`<p class="notice">이 글은 새 댓글을 받지 않습니다.</p>`
        : s
          ? html`<form class="comment-form" method="post" action="/comments" data-guard>${csrf(s)}<input type="hidden" name="kind" value="${o.kind}"><input type="hidden" name="id" value="${o.id}">
        <label class="field"><span class="label">댓글 쓰기</span><textarea name="body" rows="3" maxlength="${MAX_COMMENT}" required></textarea>${!can(s, "review") && html`<span class="hint">운영자가 확인한 뒤 공개합니다.</span>`}</label><button class="btn primary">남기기</button></form>`
          : o.loginOn && html`<p class="notice"><a href="${login(`${o.path}#comments`)}" rel="nofollow">로그인</a>하면 댓글을 쓸 수 있습니다.</p>`
    }</section>`;
}

// ---------- 신고 ----------
export function reportPage(s: Session, o: { kind: ReportKind; id: string; quote: string; back: string }): View {
  return {
    title: "신고하기",
    forms: true,
    body: html`<div class="wrap page article">${head("신고하기", "운영자가 확인하고 필요하면 글을 내립니다. 신고한 사람은 알리지 않습니다.")}
      <blockquote class="answer plain">${o.quote}</blockquote>
      <form method="post" action="/report" class="comment-form">${csrf(s)}<input type="hidden" name="kind" value="${o.kind}"><input type="hidden" name="id" value="${o.id}">
        <label class="field"><span class="label">이유</span><select name="reason">${Object.entries(REASONS).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></label>
        <label class="field"><span class="label">자세한 내용 (선택)</span><textarea name="detail" rows="3" maxlength="500"></textarea></label>
        <div class="form-actions"><button class="btn primary">신고하기</button><a class="btn" href="${o.back}">취소</a></div></form></div>`,
  };
}

// ---------- 내 계정 ----------
export function mePage(s: Session, issuer: string, mine: { contributions: Row[]; comments: Row[] }): View {
  const where = (m: Row) => (m.post_slug ? postPath({ slug: m.post_slug }) : `/together/${m.contribution_id}`);
  // 내 댓글이 달린 글이 비공개가 되었으면 제목도 보이지 않는다
  const target = (m: Row) => ((m.post_id ? m.post_public : m.contribution_state === "public") ? html`<a href="${where(m)}#comment-${m.id}">${m.target_title}</a>` : html`<span class="hint">지금은 볼 수 없는 글</span>`);
  return {
    title: "내 계정",
    forms: true,
    body: wrap(html`${head(s.nickname || "내 계정")}<dl class="facts"><div><dt>로그인</dt><dd>누니 ID</dd></div>
      <div><dt>포탈 권한</dt><dd>${s.perms.length ? s.perms.map((p) => PERM_LABEL[p]).join(", ") : "회원"}</dd></div></dl>
      <p class="actions"><a class="btn" href="${issuer}/me">누니 ID에서 계정 관리</a></p>
      <section class="block"><h2>내가 쓴 글</h2>${mine.contributions.length ? html`<ul class="rows">${mine.contributions.map((c) => html`<li><div><a href="${contributionPath(c)}">${c.title}</a><p class="hint">${kindOf(c).label} · ${kst(c.updated_at)}${c.is_private && " · 운영자만 보기"}</p></div>${contributionState(c)}</li>`)}</ul>` : html`<p class="hint">아직 쓴 글이 없습니다. <a class="cat" href="/together/new">글쓰기</a></p>`}</section>
      <section class="block"><h2>내가 쓴 댓글</h2>${mine.comments.length ? html`<ul class="rows stack">${mine.comments.map((m) => html`<li><div><p class="plain">${m.body}</p><p class="hint">${target(m)} · ${kst(m.created_at)}</p></div>${commentState(m)}${postButton(s, `/comments/${m.id}/delete`, "지우기", { cls: "sm danger", confirm: "댓글을 지울까요?", name: "back", value: "me" })}</li>`)}</ul>` : html`<p class="hint">아직 쓴 댓글이 없습니다.</p>`}</section>`),
  };
}

// ---------- 관리: 검토 ----------
const memberLink = (m: Row) => (m.post_slug ? postPath({ slug: m.post_slug }) : `/admin/community/${m.contribution_id}`);
export function reviewPage(o: { session: Session; all: boolean; contributions: Row[]; comments: Row[]; reports: Row[] }): View {
  const s = o.session;
  const act = (m: Row, to: string, label: string, cls = "") => postButton(s, `/admin/community/comments/${m.id}`, label, { cls: `sm ${cls}`, name: "to", value: to });
  const report = (r: Row) => {
    const kind = r.comment_id ? "comment" : "contribution";
    const id = r.comment_id ?? r.contribution_id;
    const visible = (r.comment_id ? r.comment_state : r.contribution_state) === "public";
    const button = (action: string, label: string, cls: string, confirm?: string) =>
      html`<form method="post" action="/admin/community/reports"${confirm && html` data-confirm="${confirm}"`}>${csrf(s)}<input type="hidden" name="kind" value="${kind}"><input type="hidden" name="id" value="${id}"><input type="hidden" name="action" value="${action}"><button class="btn sm ${cls}">${label}</button></form>`;
    return html`<li><div>${r.comment_id ? html`<p class="plain">${r.comment_body}</p>` : html`<a href="/admin/community/${id}">${r.title}</a>`}
      <ul class="hint">${r.reasons.map((x: Row) => html`<li>${REASONS[x.reason as "spam"]}${x.detail && `: ${x.detail}`}</li>`)}</ul><p class="hint">${r.comment_id ? "댓글" : "글"} · 신고 ${r.n}건 · ${kst(r.first_at)}</p></div>
      ${visible ? html`${button("hide", "내리기", "danger", "외부에서 볼 수 없게 됩니다. 계속할까요?")}${button("dismiss", "그대로 두기", "")}` : button("dismiss", "이미 비공개, 확인", "")}</li>`;
  };
  return {
    title: "회원 글",
    admin: "/admin/community",
    body: html`<div class="admin-head"><h1>회원 글</h1></div>
      <nav class="chips" aria-label="보기"><a href="/admin/community"${attr(!o.all, `aria-current="page"`)}>처리할 것</a><a href="/admin/community?view=all"${attr(o.all, `aria-current="page"`)}>전체</a></nav>
      ${!o.all && !o.contributions.length && !o.comments.length && !o.reports.length && html`<p class="empty">지금 검토할 글이 없습니다.</p>`}
      ${o.reports.length > 0 && html`<section class="panel" id="reports"><h2>신고</h2><ul class="rows stack">${o.reports.map(report)}</ul></section>`}
      ${o.contributions.length > 0 && html`<section class="panel" id="contributions"><h2>글</h2><ul class="rows">${o.contributions.map((c) => html`<li><div><a href="/admin/community/${c.id}">${c.title}</a><p class="hint">${kindOf(c).label}${c.item_name && ` · ${c.item_name}`} · ${c.author} · ${kst(c.updated_at)}</p></div>${c.is_private && badge("운영자만 보기", "gray")}${contributionState(c)}</li>`)}</ul></section>`}
      ${o.comments.length > 0 && html`<section class="panel" id="comments"><h2>댓글</h2><ul class="rows stack">${o.comments.map((m) => html`<li><div><p class="plain">${m.body}</p><p class="hint">${m.author} · ${kst(m.created_at)} · <a href="${memberLink(m)}">${m.target_title}</a></p></div>${o.all && commentState(m)}${m.state !== "public" && act(m, "public", "승인", "primary")}${m.state !== "hidden" && act(m, "hidden", m.state === "public" ? "숨기기" : "거절", "danger")}</li>`)}</ul></section>`}`,
  };
}

export function reviewDetail(o: { session: Session; c: Row; risks: string[]; error?: string; answer?: string; note?: string }): View {
  const { c, session: s } = o;
  const form = (body: Html, confirm?: string) => html`<form method="post" action="/admin/community/${c.id}/review" class="panel" data-guard${confirm && html` data-confirm="${confirm}"`}>${csrf(s)}<input type="hidden" name="version" value="${c.version}">${body}</form>`;
  const open = c.state === "public";
  return {
    title: c.title,
    admin: "/admin/community",
    body: html`<p class="crumb"><a href="/admin/community">회원 글</a></p>
      <div class="preview-bar"><div>${contributionState(c)} ${c.is_private && badge("운영자만 보기", "gray")} <span class="hint">${c.author} · ${kst(c.updated_at)} 저장</span></div>${open && html`<a class="btn sm" href="${contributionPath(c)}">공개된 글 보기</a>`}
        ${o.risks.length > 0 && html`<div class="checks"><b>공개하기 전에 확인하세요</b><ul>${o.risks.map((r) => html`<li>${r}</li>`)}</ul></div>`}</div>
      ${o.error && html`<p class="flash err" role="alert">${o.error}</p>`}
      <article class="article panel review-body">${contributionBody(c)}</article>
      ${form(html`<label class="field"><span class="label">답변 (선택)</span><textarea name="answer" rows="4" maxlength="${MAX_BODY}">${o.answer ?? c.answer}</textarea><span class="hint">${c.is_private ? "글쓴이에게만 보입니다." : "공개하면 글 아래에 함께 보입니다."}</span></label>
        <div class="form-actions">${!c.is_private && html`<button class="btn primary" name="action" value="publish">${open ? "답변 저장" : "승인하고 공개"}</button>`}${!open && html`<button class="btn${c.is_private ? " primary" : ""}" name="action" value="close">${c.is_private ? "답변 보내기" : "공개하지 않고 답변만"}</button>`}</div>`)}
      ${form(html`<label class="field"><span class="label">글쓴이에게 보내는 안내</span><textarea name="note" rows="2" maxlength="1000">${o.note ?? c.return_note}</textarea><span class="hint">${open ? "공개를 멈춘 이유를 글쓴이에게만 보여 줍니다." : "고칠 점을 글쓴이에게만 보여 줍니다."}</span></label>
        <button class="btn${open ? " danger" : ""}" name="action" value="${open ? "hide" : "return"}">${open ? "공개 중지" : "수정 요청하고 돌려보내기"}</button>`)}
      <div class="more-actions">${postButton(s, `/admin/community/${c.id}/delete`, "글 지우기", { cls: "danger", confirm: "글과 댓글, 이미지가 모두 지워지고 되돌릴 수 없습니다. 지울까요?" })}</div>`,
  };
}
