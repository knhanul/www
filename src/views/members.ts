import type { Session } from "../auth/sessions.ts";
import type { Row } from "../db.ts";
import { html, type Html } from "../lib/html.ts";
import { kst } from "../lib/text.ts";
import type { MemberDetail, MemberList, MembersError, MembershipStatus, MemberStats, MemberStatus, Role } from "../ops/members.ts";
import { attr, badge, flash, input, logPanel, postButton } from "./admin.ts";
import { csrf, type View } from "./layout.ts";

export const ROLE: Record<Role, string> = { customer: "회원", staff: "작성자", brand_admin: "브랜드 관리자" };
const STATUS: Record<MemberStatus, [string, string]> = { active: ["정상", "green"], dormant: ["휴면", "gray"], suspended: ["정지", "red"], withdrawn: ["탈퇴", "gray"] };
const MEMBERSHIP: Record<MembershipStatus, [string, string]> = { active: ["이용 중", "green"], withdrawn_brand: ["탈퇴", "gray"], banned: ["이용 정지", "red"] };
const PROVIDER: Record<string, string> = { kakao: "카카오", google: "구글", apple: "애플", email: "이메일", phone: "휴대폰" };
const EVENTS: Record<string, string> = {
  login: "로그인", logout: "로그아웃", logout_all: "모든 기기 로그아웃", "user.create": "가입", "user.nickname_set": "닉네임 정함", "user.nickname_change": "닉네임 바꿈", "user.nickname_skip": "닉네임 정하기 건너뜀",
  "brand.join": "브랜드 이용 시작", "oauth.token_issue": "서비스에 로그인", "oauth.end_session": "로그아웃", "oauth.authorize_denied": "로그인 거부됨", "oauth.code_reuse": "로그인 코드 재사용 막음", "oauth.refresh_reuse": "로그인 유지 값 재사용 막음",
  "admin.suspend": "정지", "admin.unsuspend": "정지 해제", "admin.withdraw": "통합 탈퇴 처리", "admin.membership_add": "브랜드 역할 추가", "admin.membership_update": "브랜드 역할 변경",
  "admin.session_revoke": "로그인 하나 끝냄", "admin.session_revoke_all": "모든 기기에서 로그아웃시킴", "admin.role_grant": "전체 관리자 지정", "admin.role_revoke": "전체 관리자 해제",
};
const DONE: Record<string, string> = {
  suspend: "정지했습니다. 포탈과 누니 ID에서 바로 로그아웃됩니다.", unsuspend: "정지를 풀었습니다. 다시 로그인할 수 있습니다.",
  logout: "누니 ID와 포탈에서 로그아웃시켰습니다.", role: "역할을 저장했습니다. 다음에 로그인할 때 적용됩니다.",
};
const crumb = html`<p class="crumb"><a href="/admin/users">← 사용자</a></p>`;
const nameOf = (u: { nickname: string | null }) => u.nickname || "닉네임 없음";
const short = (id: string) => `${id.slice(0, 8)}…${id.slice(-4)}`;
const n = (v: number) => v.toLocaleString("ko-KR");
const consoleLink = (issuer: string, path = "/admin/users") => html`<a class="btn" href="${issuer}${path}" rel="noopener">누니 ID 관리 화면</a>`;

export function memberList(o: { list: MemberList; q: { q: string; status: string; app: string }; logs: Row[]; issuer: string }): View {
  const { list, q } = o;
  const clients = new Map(list.catalog.clients.map((c) => [c.client_id, c.name]));
  const at = (page: number) => `/admin/users?${new URLSearchParams({ ...q, page: String(page) })}`;
  return {
    title: "사용자",
    admin: "/admin/users",
    body: html`<div class="admin-head"><h1>사용자</h1><a class="btn" href="/admin/users/stats">현황 보기</a></div>
      <form class="member-filter"><input type="search" name="q" value="${q.q}" maxlength="40" placeholder="닉네임 또는 회원 ID" aria-label="닉네임 또는 회원 ID">
        <select name="status" aria-label="상태"><option value="">모든 상태</option>${Object.entries(STATUS).map(([k, [l]]) => html`<option value="${k}"${attr(q.status === k, "selected")}>${l}</option>`)}</select>
        <select name="app" aria-label="이용 서비스"><option value="">모든 서비스</option>${list.catalog.clients.map((c) => html`<option value="client:${c.client_id}"${attr(q.app === `client:${c.client_id}`, "selected")}>${c.name}</option>`)}</select><button class="btn">찾기</button></form>
      <section class="panel"><h2>누니 ID 회원 ${n(list.total)}명</h2>${
        list.rows.length
          ? html`<ul class="rows">${list.rows.map((u) => html`<li><div><a href="/admin/users/${u.id}">${nameOf(u)}</a> <span class="hint">${short(u.id)}</span>
            <p class="hint">${u.last_login_at ? `${kst(u.last_login_at)} 로그인` : "로그인한 적 없음"}${u.clients.length > 0 && ` · ${u.clients.map((c) => clients.get(c) ?? c).join(", ")}`}</p></div>${u.is_admin && badge("전체 관리자", "blue")}${badge(...STATUS[u.status])}</li>`)}</ul>`
          : html`<p class="hint">조건에 맞는 회원이 없습니다.</p>`
      }${(list.page > 1 || list.has_next) && html`<nav class="form-actions" aria-label="쪽">${list.page > 1 && html`<a class="btn sm" href="${at(list.page - 1)}">이전</a>`}<span class="hint">${list.page}쪽</span>${list.has_next && html`<a class="btn sm" href="${at(list.page + 1)}">다음</a>`}</nav>`}</section>
      ${logPanel(o.logs)}
      <p>${consoleLink(o.issuer)}</p>`,
  };
}

/** 다시 로그인해야 풀리는 문제에는 로그아웃 단추를 함께 준다 */
const errorBox = (s: Session, e: MembersError): Html => html`<div class="flash err" role="alert"><p>${e.message}</p>${["login_required", "not_admin"].includes(e.code) && postButton(s, "/auth/logout", "로그아웃", { cls: "sm" })}</div>`;

export const memberError = (s: Session, e: MembersError): View => ({
  title: "사용자",
  admin: "/admin/users",
  body: html`${crumb}<div class="admin-head"><h1>사용자</h1></div>${errorBox(s, e)}`,
});

export function localUsers(o: { session: Session; error: MembersError; users: Row[]; logs: Row[]; issuer: string }): View {
  return {
    title: "사용자",
    admin: "/admin/users",
    body: html`<div class="admin-head"><h1>사용자</h1>${consoleLink(o.issuer)}</div>${errorBox(o.session, o.error)}
      <p class="hint">연결될 때까지 포탈에 로그인한 사람만 보여 줍니다. 정지와 역할 변경은 누니 ID 관리 화면에서 할 수 있습니다.</p>
      <section class="panel"><h2>포탈에 로그인한 사람</h2><ul class="rows">${o.users.map((u) => html`<li><span>${nameOf(u as { nickname: string | null })} <span class="hint">${kst(u.last_login_at)}</span></span>${badge(u.platform_admin ? "전체 관리자" : ROLE[u.brand_role as Role] ?? "회원", u.platform_admin || u.brand_role !== "customer" ? "blue" : "")}</li>`)}</ul></section>
      ${logPanel(o.logs)}`,
  };
}

const reason = input("reason", "사유", "", { required: true, hint: "기록에 남습니다. 이름이나 연락처는 적지 마세요." });

export function memberDetail(o: { session: Session; detail: MemberDetail; portal: Row | null; isMe: boolean; brand: string; issuer: string; done: string }): View {
  const { session: s, detail: d, portal } = o;
  const u = d.user;
  const base = `/admin/users/${u.id}`;
  const clientName = (id: string) => d.catalog.clients.find((c) => c.client_id === id)?.name ?? id;
  const brandName = (id: string) => d.catalog.brands.find((b) => b.id === id)?.name ?? id;
  const signup = u.signup_source === "client" ? (u.signup_client_id ? clientName(u.signup_client_id) : "지금은 없는 서비스") : u.signup_source === "portal" ? "누니 ID에서 직접" : u.signup_source === "cli" ? "운영자가 미리 등록" : "알 수 없음";
  const open = u.status !== "withdrawn" && !o.isMe;
  const facts: [string, unknown][] = [
    ["회원 ID", html`<code class="hash">${u.id}</code>`],
    ["가입", `${kst(u.created_at)} · ${signup}`],
    ["마지막 로그인", u.last_login_at ? kst(u.last_login_at) : "없음"],
    ["로그인 수단", d.identities.map((i) => PROVIDER[i.provider] ?? i.provider).join(", ") || "없음"],
    ["로그인된 기기", `누니 ID ${d.session_count}개, 포탈 ${portal?.sessions ?? 0}개`],
    ["포탈에 쓴 것", portal ? `글 ${portal.contributions}개, 댓글 ${portal.comments}개` : "포탈에 로그인한 적 없음"],
    ...(u.suspended_at ? [["정지", kst(u.suspended_at)] as [string, unknown]] : []),
    ...(u.withdrawn_at ? [["탈퇴", kst(u.withdrawn_at)] as [string, unknown]] : []),
  ];
  return {
    title: nameOf(u),
    admin: "/admin/users",
    body: html`${crumb}<div class="admin-head"><h1>${nameOf(u)}</h1>${d.is_admin && badge("전체 관리자", "blue")}${badge(...STATUS[u.status])}</div>
      ${Object.hasOwn(DONE, o.done) && flash(DONE[o.done]!)}
      <section class="panel"><dl class="member-facts">${facts.map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl></section>
      <section class="panel"><h2>브랜드별 역할</h2>${
        d.memberships.length
          ? d.memberships.map((m) => html`<details class="entry"><summary>${m.name} ${badge(ROLE[m.role], m.role === "customer" ? "" : "blue")} ${badge(...MEMBERSHIP[m.status])}</summary>${
              open
                ? html`<form method="post" action="${base}/role" data-confirm="${m.name} 역할을 저장할까요?">${csrf(s)}<input type="hidden" name="brand_id" value="${m.brand_id}">
                  <div class="two"><label class="field"><span class="label">역할</span><select name="role">${Object.entries(ROLE).map(([k, l]) => html`<option value="${k}"${attr(m.role === k, "selected")}>${l}</option>`)}</select></label>
                  <label class="field"><span class="label">상태</span><select name="status">${Object.entries(MEMBERSHIP).map(([k, [l]]) => html`<option value="${k}"${attr(m.status === k, "selected")}>${l}</option>`)}</select></label></div>
                  ${reason}<button class="btn">저장</button></form>`
                : html`<p class="hint">${kst(m.joined_at)}부터</p>`
            }</details>`)
          : html`<p class="hint">이용하는 브랜드가 없습니다.</p>`
      }<p class="hint">‘${brandName(o.brand)}’ 브랜드의 역할과 이용 정지는 이 브랜드를 쓰는 다른 서비스에도 적용됩니다.</p></section>
      <section class="panel"><h2>이용 서비스</h2>${d.apps.length ? html`<ul class="rows">${d.apps.map((a) => html`<li><div>${a.name ?? a.client_id}<p class="hint">${kst(a.last_at)}에 마지막으로 이용</p></div><span class="hint">로그인 ${n(a.logins)}번</span></li>`)}</ul>` : html`<p class="hint">로그인한 서비스가 없습니다.</p>`}</section>
      <section class="panel"><h2>계정</h2>${
        o.isMe
          ? html`<p class="hint">내 계정은 여기서 정지하거나 역할을 바꿀 수 없습니다.</p>`
          : u.status === "withdrawn"
            ? html`<p class="hint">탈퇴한 회원입니다.</p>`
            : html`${postButton(s, `${base}/logout`, "모든 기기에서 로그아웃", { confirm: "누니 ID와 포탈에서 이 회원을 로그아웃시킬까요?" })}<p class="hint">다른 서비스에 이미 로그인된 상태는 그 서비스의 로그인 시간이 끝날 때까지 남을 수 있습니다.</p>
              <details class="entry"><summary>${u.status === "suspended" ? "정지 풀기" : "정지하기"}</summary>${
                u.status === "suspended"
                  ? html`<form method="post" action="${base}/unsuspend" data-confirm="정지를 풀까요?">${csrf(s)}${reason}<button class="btn">정지 풀기</button></form>`
                  : html`<p class="hint">누니 ID를 쓰는 모든 서비스에 새로 로그인할 수 없게 됩니다. 언제든 풀 수 있습니다.</p><form method="post" action="${base}/suspend" data-confirm="모든 누니 서비스의 로그인을 막습니다. 정지할까요?">${csrf(s)}${reason}<button class="btn danger">정지하기</button></form>`
              }</details>`
      }</section>
      <section class="panel"><h2>최근 기록</h2>${d.audit.length ? html`<ul class="rows">${d.audit.map((a) => html`<li><div>${EVENTS[a.action] ?? a.action}${a.client_id && html` <span class="hint">${clientName(a.client_id)}</span>`}${a.actor_type === "platform_admin" && html`<p class="hint">${[a.brand_id && brandName(a.brand_id), a.reason].filter(Boolean).join(" · ")}</p>`}</div><span class="hint">${kst(a.at)}</span></li>`)}</ul>` : html`<p class="hint">기록이 없습니다.</p>`}</section>
      <p class="hint">통합 탈퇴와 전체 관리자 지정은 누니 ID 관리 화면에서 합니다.</p><p>${consoleLink(o.issuer, base)}</p>`,
  };
}

/** 하루에 막대 하나. 가장 큰 날만 숫자를 적고, 나머지는 막대에 올리거나 아래 표에서 본다 */
function daily(title: string, days: { day: string; value: number }[]): Html {
  const max = Math.max(...days.map((d) => d.value), 1);
  const peak = days.reduce((a, b) => (b.value > a.value ? b : a));
  const sum = days.reduce((a, b) => a + b.value, 0);
  const md = (day: string) => `${Number(day.slice(5, 7))}월 ${Number(day.slice(8))}일`;
  return html`<section class="panel"><h2>${title}</h2><svg class="daily" viewBox="0 0 ${days.length * 10} 80" preserveAspectRatio="none" role="img" aria-label="${title}. 가장 많은 날 ${md(peak.day)} ${peak.value}명">
    ${days.map((d, i) => {
      const h = (d.value / max) * 78;
      return html`<g><title>${md(d.day)} ${n(d.value)}명</title><rect class="hit" x="${i * 10}" width="10" height="80"/>${h > 0 && html`<rect class="mark" x="${i * 10 + 1.5}" y="${(79 - h).toFixed(1)}" width="7" height="${h.toFixed(1)}"/>`}</g>`;
    })}<rect class="base" y="79" width="${days.length * 10}" height="1"/></svg>
    <p class="daily-axis hint"><span>${md(days[0]!.day)}</span><span>${md(days.at(-1)!.day)}</span></p>
    <p class="hint">${sum ? `가장 많은 날은 ${md(peak.day)}, ${n(peak.value)}명` : "이 기간에는 없습니다."}</p></section>`;
}

export function memberStats(s: MemberStats): View {
  const days = [...s.daily].reverse();
  const signups = days.reduce((a, d) => a + d.signups, 0);
  const tiles: [string, number][] = [["전체 회원", s.total - s.status.withdrawn], ["30일 동안 가입", signups], ["정지", s.status.suspended], ["탈퇴", s.status.withdrawn]];
  return {
    title: "사용자 현황",
    admin: "/admin/users",
    body: html`${crumb}<div class="admin-head"><h1>사용자 현황</h1></div>
      <dl class="member-tiles">${tiles.map(([k, v]) => html`<div class="panel"><dt>${k}</dt><dd>${n(v)}명</dd></div>`)}</dl>
      ${daily("하루에 가입한 사람", days.map((d) => ({ day: d.day, value: d.signups })))}
      ${daily("하루에 로그인한 사람", days.map((d) => ({ day: d.day, value: d.login_users })))}
      <details class="panel"><summary>날짜별 숫자 보기</summary><table class="member-table"><thead><tr><th>날짜</th><th>가입</th><th>로그인</th></tr></thead><tbody>${s.daily.map((d) => html`<tr><td>${d.day}</td><td>${n(d.signups)}</td><td>${n(d.login_users)}</td></tr>`)}</tbody></table></details>
      <section class="panel"><h2>서비스별 이용한 사람</h2><table class="member-table"><thead><tr><th>서비스</th><th>7일</th><th>30일</th><th>전체</th></tr></thead><tbody>${s.perClient.map((c) => html`<tr><td>${c.name}</td><td>${n(c.users_7d)}</td><td>${n(c.users_30d)}</td><td>${n(c.users_all)}</td></tr>`)}</tbody></table></section>
      <p class="hint">전체 회원에는 탈퇴한 사람을 넣지 않았습니다. 날짜는 한국 시간입니다.</p>`,
  };
}
