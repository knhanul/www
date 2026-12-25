import type { Session } from "../auth/sessions.ts";
import type { Row } from "../db.ts";
import { html, type Html } from "../lib/html.ts";
import { kst } from "../lib/text.ts";
import { accountState, REASONS, type AccountState } from "../ops/ai.ts";
import { ACTIONS, isAction, linkOf, sharesContext, type Action, type Link, type Report } from "../ops/openclaw.ts";
import { attr, badge, errorList, flash, input, postButton } from "./admin.ts";
import { csrf, type View } from "./layout.ts";

export const PROVIDERS = ["grok", "chatgpt", "gemini", "other"] as const;
export const BILLINGS = ["subscription", "free", "paid"] as const;
export const AUDIENCES = ["personal", "service"] as const;
const PROVIDER: Record<string, string> = { grok: "Grok", chatgpt: "ChatGPT", gemini: "Gemini", other: "그 밖" };
const BILLING: Record<string, string> = { subscription: "개인 구독", free: "무료", paid: "쓴 만큼 내는 유료 API" };
export const AUDIENCE: Record<string, string> = { personal: "개인용", service: "서비스용" };
const crumb = (href: string, label: string) => html`<p class="crumb"><a href="${href}">← ${label}</a></p>`;
const select = (name: string, label: string, value: unknown, options: [string | number, string][], hint = "") =>
  html`<label class="field"><span class="label">${label}</span><select name="${name}">${options.map(([k, l]) => html`<option value="${k}"${attr(String(value ?? "") === String(k), "selected")}>${l}</option>`)}</select>${hint && html`<span class="hint">${hint}</span>`}</label>`;
const usd = (v: unknown) => `$${Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;

// ---------- 상태 표시 ----------
const AUTH: Record<AccountState["state"], [string, string]> = {
  ok: ["정상", "green"], static: ["키 등록됨", "green"], expiring: ["곧 만료", "amber"], expired: ["만료", "red"], missing: ["인증 없음", "red"], disconnected: ["연결 끊김", "red"], unknown: ["조회 불가", "gray"],
};
const LINK: Record<Link, [string, string]> = { none: ["키 없음", "gray"], waiting: ["첫 연결 기다림", "amber"], offline: ["연결 끊김", "red"], stale: ["상태가 오래됨", "amber"], down: ["OpenClaw 응답 없음", "red"], ok: ["연결됨", "green"] };
const link = (c: Row) => badge(...LINK[linkOf(c)]);
const windows = (w: AccountState["windows"]) => (w.length ? w.map((x) => `${x.label} ${100 - x.used}% 남음${x.resetAt ? ` (${kst(x.resetAt)} 초기화)` : ""}`).join(", ") : "남은 사용량 조회 불가");

// ---------- AI ----------
export function aiHome(o: { connections: Row[]; accounts: Row[]; tasks: Row[]; routes: Row[]; runs: Row[] }): View {
  const conn = new Map(o.connections.map((c) => [c.id, c]));
  const account = (a: Row) => {
    const s = accountState(a, conn.get(a.connection_id));
    const c = conn.get(a.connection_id);
    return html`<li><div><a href="/admin/ai/accounts/${a.id}">${a.name}</a><p class="hint">${[AUDIENCE[a.audience], BILLING[a.billing], c ? c.name : "연결 없음"].join(" · ")}</p><p class="hint">${windows(s.windows)}${s.expiresAt && ` · 인증 ${kst(s.expiresAt)}까지`}</p></div>${badge(...AUTH[s.state])}${a.enabled ? badge("사용", "blue") : badge("꺼짐", "gray")}</li>`;
  };
  const task = (t: Row) => {
    const models = o.routes.filter((r) => r.task_id === t.id);
    return html`<li><div><a href="/admin/ai/tasks/${t.id}">${t.name}</a><p class="hint">${models.length ? models.map((r, i) => `${i ? "대체 " : ""}${r.name} ${r.model}${r.billing === "paid" ? " (유료)" : ""}`).join(" → ") : "모델을 정하지 않음"}</p>
      <p class="hint">${[AUDIENCE[t.audience], `오늘 ${t.today}/${t.daily_limit}회`, t.allow_paid ? `이번 달 ${usd(t.spent)}/${usd(t.monthly_budget)}` : "유료 사용 안 함"].join(" · ")}</p></div>${t.failed > 0 && badge(`실패 ${t.failed}`, "red")}${t.blocked > 0 && badge(`차단 ${t.blocked}`, "amber")}${t.enabled ? badge("사용", "blue") : badge("꺼짐", "gray")}</li>`;
  };
  return {
    title: "AI",
    admin: "/admin/ai",
    body: html`<div class="admin-head"><h1>AI</h1></div>
      ${!o.connections.length && html`<section class="panel"><h2>아직 연결한 곳이 없습니다</h2><p>계정의 인증 상태와 남은 사용량은 OpenClaw 를 연결해야 볼 수 있습니다. 작업별 모델과 한도는 먼저 정해 둘 수 있습니다.</p><div class="more-actions"><a class="btn primary" href="/admin/openclaw/new">OpenClaw 연결하기</a></div></section>`}
      <section class="panel" id="accounts"><div class="panel-head"><h2>계정</h2><a class="btn sm" href="/admin/ai/accounts/new">계정 추가</a></div>${o.accounts.length ? html`<ul class="rows stack">${o.accounts.map(account)}</ul>` : html`<p class="hint">등록한 계정이 없습니다.</p>`}
        <p class="hint">키와 비밀번호는 포탈에 넣지 않습니다. 인증은 OpenClaw 나 서비스가 있는 쪽에서 합니다.</p></section>
      <section class="panel" id="tasks"><div class="panel-head"><h2>작업별 모델과 한도</h2><a class="btn sm" href="/admin/ai/tasks/new">작업 추가</a></div>${o.tasks.length ? html`<ul class="rows stack">${o.tasks.map(task)}</ul>` : html`<p class="hint">등록한 작업이 없습니다. 작업을 등록하면 서비스가 AI 를 쓰기 전에 포탈에서 한도와 예산을 확인합니다.</p>`}</section>
      <section class="panel" id="runs"><h2>지난 7일의 실패와 차단</h2>${
        o.runs.length
          ? html`<ul class="rows stack">${o.runs.map((r) => html`<li><div>${r.task}<p class="hint">${[kst(r.created_at), r.account && `${r.account} ${r.model}`, `${r.attempt}번째 시도`].filter(Boolean).join(" · ")}</p></div>${badge(`${r.state === "blocked" ? "차단: " : ""}${REASONS[r.reason] ?? r.reason}`, r.state === "blocked" ? "amber" : "red")}</li>`)}</ul>`
          : html`<p class="hint">기록이 없습니다.</p>`
      }<p class="hint">요청한 사람과 요청 내용은 저장하지 않습니다.</p></section>`,
  };
}

export function accountForm(o: { session: Session; account: Row; connections: Row[]; errors?: string[] }): View {
  const a = o.account;
  const reported = [...new Set(o.connections.flatMap((c) => ((c.report as Report | null)?.auth ?? []).map((x) => x.id)))];
  return {
    title: a.id ? a.name || "계정" : "계정 추가",
    admin: "/admin/ai",
    body: html`${crumb("/admin/ai", "AI")}<div class="admin-head"><h1>${a.id ? "계정 고치기" : "계정 추가"}</h1></div>${errorList(o.errors)}
      <form method="post" action="/admin/ai/accounts/${a.id ?? "new"}" class="panel" data-guard>${csrf(o.session)}
        <div class="two">${input("name", "이름", a.name, { required: true, max: 60 })}${select("provider", "제공자", a.provider, PROVIDERS.map((k) => [k, PROVIDER[k]!]))}</div>
        <div class="two">${select("billing", "요금", a.billing, BILLINGS.map((k) => [k, BILLING[k]!]), "개인 구독은 개인용으로만 쓸 수 있습니다.")}${select("audience", "용도", a.audience, AUDIENCES.map((k) => [k, AUDIENCE[k]!]), "제공자 약관에서 허용한 용도인지 확인한 뒤 고르세요.")}</div>
        <div class="two">${select("connection_id", "연결", a.connection_id, [["", "없음"], ...o.connections.map((c): [number, string] => [c.id, `${c.name} (${AUDIENCE[c.purpose]})`])], "고르면 그쪽의 인증 상태를 보여 줍니다.")}
        <label class="field"><span class="label">연결에서 쓰는 제공자 이름</span><input name="auth_provider" value="${a.auth_provider}" maxlength="60" list="auth-providers"><span class="hint">OpenClaw 에서 Grok 은 xai, ChatGPT 는 openai, Gemini 는 google 입니다.</span></label></div>
        <datalist id="auth-providers">${reported.map((p) => html`<option value="${p}"></option>`)}</datalist>
        <label class="check"><input type="checkbox" name="enabled" value="1"${attr(a.enabled, "checked")}>작업에 사용</label>
        <p class="hint">키나 비밀번호는 여기에 적지 마세요.</p>
        <div class="form-actions"><button class="btn primary">저장</button></div></form>
      ${a.id && html`<div class="more-actions">${postButton(o.session, `/admin/ai/accounts/${a.id}/delete`, "계정 지우기", { cls: "danger", confirm: "포탈의 등록만 지우고 실제 계정은 그대로 둡니다. 지울까요?" })}</div>`}`,
  };
}

export function taskForm(o: { session: Session; task: Row; routes: Row[]; slots: number; accounts: Row[]; errors?: string[] }): View {
  const t = o.task;
  const options: [string | number, string][] = [["", "없음"], ...o.accounts.map((a): [number, string] => [a.id, `${a.name} (${AUDIENCE[a.audience]}${a.billing === "paid" ? ", 유료" : ""}${a.enabled ? "" : ", 꺼짐"})`])];
  const route = (i: number): Html => html`<div class="two">${select(`account_${i}`, i ? `대체 모델 ${i}의 계정` : "먼저 쓸 계정", o.routes[i]?.account_id, options)}${input(`model_${i}`, "모델 이름", o.routes[i]?.model, { max: 120 })}</div>`;
  return {
    title: t.id ? t.name || "작업" : "작업 추가",
    admin: "/admin/ai",
    body: html`${crumb("/admin/ai#tasks", "AI")}<div class="admin-head"><h1>${t.id ? "작업 고치기" : "작업 추가"}</h1></div>${errorList(o.errors)}
      <form method="post" action="/admin/ai/tasks/${t.id ?? "new"}" data-guard>${csrf(o.session)}
        <section class="panel"><div class="two">${input("name", "이름", t.name, { required: true, max: 60 })}${input("key", "구분 이름", t.key, { required: true, max: 60, hint: "서비스가 이 작업을 부를 때 씁니다. 예: daily-story" })}</div>
        ${select("audience", "용도", t.audience, AUDIENCES.map((k) => [k, AUDIENCE[k]!]), "서비스용은 요청할 때마다 새 세션을 쓰고 사용자끼리 문맥을 나누지 않습니다.")}
        <label class="check"><input type="checkbox" name="enabled" value="1"${attr(t.enabled, "checked")}>사용</label></section>
        <section class="panel"><h2>모델</h2>${Array.from({ length: o.slots }, (_, i) => route(i))}<p class="hint">앞의 모델을 쓸 수 없거나 실패하면 다음 모델로 넘어갑니다.</p></section>
        <section class="panel"><h2>한도</h2><div class="two">${input("daily_limit", "하루에 실행할 횟수", t.daily_limit, { type: "number", required: true, hint: "다시 시도한 것도 셉니다. 한국 시간 자정에 새로 셉니다." })}${input("max_attempts", "한 요청의 최대 시도 횟수", t.max_attempts, { type: "number", required: true, hint: "처음 시도를 넣어 1~5회" })}</div></section>
        <section class="panel"><h2>유료 사용</h2><label class="check"><input type="checkbox" name="allow_paid" value="1"${attr(t.allow_paid, "checked")}>유료 사용 허용</label><p class="hint">꺼 두면 유료 계정은 대체 모델로도 쓰지 않습니다.</p>
        <div class="two">${input("monthly_budget", "한 달 예산 (달러)", t.monthly_budget && String(Number(t.monthly_budget)), { max: 12 })}${input("call_cap", "한 번에 쓸 최대 금액 (달러)", t.call_cap && String(Number(t.call_cap)), { max: 12, hint: "시작할 때 이만큼 예산에서 잡아 두고 끝나면 실제 금액으로 바꿉니다." })}</div></section>
        <div class="form-actions"><button class="btn primary">저장</button></div></form>
      ${t.id && html`<div class="more-actions">${postButton(o.session, `/admin/ai/tasks/${t.id}/delete`, "작업 지우기", { cls: "danger", confirm: "이 작업의 실행 기록도 지웁니다. 서비스는 이 작업으로 AI 를 쓸 수 없게 됩니다. 지울까요?" })}</div>`}`,
  };
}

// ---------- OpenClaw ----------
export const connectionList = (connections: Row[]): View => ({
  title: "OpenClaw",
  admin: "/admin/openclaw",
  body: html`<div class="admin-head"><h1>OpenClaw</h1><a class="btn primary" href="/admin/openclaw/new">연결 추가</a></div>
    ${
      connections.length
        ? html`<ul class="rows stack panel">${connections.map((c) => {
            const r = c.report as Report | null;
            const failed = (r?.jobs ?? []).filter((j) => j.enabled && j.state === "error").length;
            return html`<li><div><a href="/admin/openclaw/${c.id}">${c.name}</a><p class="hint">${[AUDIENCE[c.purpose], r?.version && `버전 ${r.version}`, c.last_seen_at ? `마지막 연결 ${kst(c.last_seen_at)}` : "연결한 적 없음"].filter(Boolean).join(" · ")}</p></div>${c.purpose === "service" && sharesContext(r) && badge("대화가 섞일 수 있음", "red")}${failed > 0 && badge(`예약 작업 실패 ${failed}`, "red")}${link(c)}</li>`;
          })}</ul>`
        : html`<p class="empty">아직 연결한 OpenClaw 가 없습니다. 개인용과 서비스용을 따로 추가하세요.</p>`
    }`,
});

export const connectionForm = (o: { session: Session; connection: Row; errors?: string[] }): View => {
  const c = o.connection;
  return {
    title: c.id ? "연결 고치기" : "연결 추가",
    admin: "/admin/openclaw",
    body: html`${c.id ? crumb(`/admin/openclaw/${c.id}`, c.name || "연결") : crumb("/admin/openclaw", "OpenClaw")}<div class="admin-head"><h1>${c.id ? "연결 고치기" : "연결 추가"}</h1></div>${errorList(o.errors)}
      <form method="post" action="/admin/openclaw/${c.id ? `${c.id}/edit` : "new"}" class="panel" data-guard>${csrf(o.session)}
        ${input("name", "이름", c.name, { required: true, max: 40 })}
        ${select("purpose", "용도", c.purpose, AUDIENCES.map((k) => [k, AUDIENCE[k]!]), "개인용은 지금의 기억 정책을 그대로 둡니다. 서비스용은 사용자끼리 대화가 섞이는 설정이면 알립니다.")}
        ${input("manage_url", "관리 화면 주소 (선택)", c.manage_url, { type: "url", max: 500, hint: "토큰이 든 주소는 저장하지 않습니다." })}
        <div class="form-actions"><button class="btn primary">저장</button></div></form>`,
  };
};

const JOB: Record<string, [string, string]> = { ok: ["정상", "green"], error: ["실패", "red"], running: ["실행 중", "blue"], skipped: ["건너뜀", "amber"], idle: ["실행 전", ""], disabled: ["꺼짐", "gray"] };
const COMMAND: Record<string, [string, string]> = { queued: ["보내는 중", "blue"], sent: ["실행 중", "blue"], done: ["완료", "green"], failed: ["실패", "red"], expired: ["보내지 못함", "amber"], unknown: ["결과를 받지 못함", "amber"] };
const DM: Record<string, string> = { main: "모두 한 세션", "per-peer": "사람마다 따로", "per-channel-peer": "채널과 사람마다 따로", "per-account-channel-peer": "계정, 채널, 사람마다 따로" };

export function connectionPage(o: { session: Session; connection: Row; commands: Row[]; origin: string; newKey?: string; error?: string }): View {
  const c = o.connection;
  const s = o.session;
  const r = c.report as Report | null;
  const base = `/admin/openclaw/${c.id}`;
  const state = linkOf(c);
  const usable = (a: Action) => (state === "ok" || (state === "down" && a === "gateway.restart")) && r!.actions.includes(a);
  const button = (a: Action, label: string, target = "") => usable(a) && html`<a class="btn sm" href="${base}/command?action=${a}&amp;target=${encodeURIComponent(target)}" aria-label="${label} ${ACTIONS[a].label}">${ACTIONS[a].label}</a>`;
  const shared = sharesContext(r);
  const session = r?.session;
  const failed = (what: string) => html`<p class="disk-error">${what}을 읽지 못했습니다.</p>`;
  return {
    title: c.name,
    admin: "/admin/openclaw",
    body: html`${crumb("/admin/openclaw", "OpenClaw")}<div class="admin-head"><h1>${c.name}</h1>${badge(AUDIENCE[c.purpose]!)}${link(c)}<a class="btn" href="${base}/edit">고치기</a></div>${o.error && flash(o.error, "err")}
      ${o.newKey && html`<section class="panel"><h2>새 연결 키</h2><label class="field"><span class="label">키는 지금 한 번만 보입니다. 연결 프로그램을 설치할 때 붙여 넣으세요.</span><input value="${o.newKey}" readonly data-select></label><p class="hint">포탈 주소: ${o.origin}</p></section>`}
      ${r && state !== "ok" && state !== "down" && html`<p class="flash err" role="alert">아래는 ${kst(c.reported_at)}에 받은 마지막 상태입니다. 지금과 다를 수 있습니다.</p>`}
      <section class="panel"><dl class="facts ops-facts"><div><dt>마지막 연결</dt><dd>${c.last_seen_at ? kst(c.last_seen_at) : "없음"}</dd></div><div><dt>버전</dt><dd>${r?.version || "조회 전"}</dd></div>${r?.model && html`<div><dt>기본 모델</dt><dd>${r.model.primary || "정하지 않음"}</dd>${r.model.fallbacks.length > 0 && html`<dd class="hint">대체 ${r.model.fallbacks.join(", ")}</dd>`}</div>`}</dl>
        ${r && r.errors.length > 0 && html`<ul class="hint">${r.errors.map((e) => html`<li>${e}</li>`)}</ul>`}
        <div class="more-actions">${button("gateway.restart", c.name)}${c.manage_url && html`<a class="btn sm" href="${c.manage_url}" target="_blank" rel="noreferrer">관리 화면 열기</a>`}</div>
        ${r && !r.actions.length && html`<p class="hint">조회만 하는 연결입니다. 명령을 쓰려면 그 컴퓨터의 연결 설정에서 허락할 명령을 적어야 합니다.</p>`}</section>
      ${
        r &&
        html`<section class="panel" id="session"><h2>세션 정책</h2>${
          session
            ? html`<ul class="rows"><li><div>1:1 대화<p class="hint">${DM[session.dmScope] ?? session.dmScope}</p></div>${c.purpose === "service" ? badge(shared ? "대화가 섞일 수 있음" : "사용자마다 분리", shared ? "red" : "green") : badge("개인용")}</li>
          <li><div>단체 대화<p class="hint">${session.groupScope === "main" ? "기본 세션에 합침" : "방마다 따로"}</p></div></li><li><div>자동 초기화<p class="hint">${session.reset || "하지 않음"}</p></div></li></ul>
          <p class="hint">${c.purpose === "service" ? "요청마다 새 세션을 쓰는 것은 포탈에 등록한 작업에만 적용됩니다. 채팅으로 직접 온 대화는 위 설정을 따르므로 같은 사람의 이전 대화가 이어질 수 있습니다." : "개인 대화의 기억 정책은 포탈에서 바꾸지 않습니다."}</p>`
            : failed("세션 설정")
        }</section>
      <section class="panel" id="auth"><h2>AI 인증</h2>${!r.auth ? failed("인증 상태") : r.auth.length ? html`<ul class="rows stack">${r.auth.map((a) => html`<li><div>${a.id}<p class="hint">${windows(a.windows)}${a.expiresAt && ` · 인증 ${kst(a.expiresAt)}까지`}</p></div>${badge(...AUTH[a.state])}</li>`)}</ul>` : html`<p class="hint">등록된 인증이 없습니다.</p>`}<p class="hint">‘키 등록됨’은 키가 있다는 뜻이며, 실제로 동작하는지는 확인하지 않은 상태입니다.</p></section>
      <section class="panel" id="jobs"><h2>예약 작업</h2>${
        !r.jobs
          ? failed("예약 작업")
          : r.jobs.length
            ? html`<ul class="rows stack">${r.jobs.map((j) => html`<li><div>${j.name}<p class="hint">${[j.schedule, j.lastAt && `마지막 ${kst(j.lastAt)}`, j.enabled && j.nextAt && `다음 ${kst(j.nextAt)}`].filter(Boolean).join(" · ")}</p>${j.state === "error" && html`<p class="disk-error">${j.error || "이유를 알 수 없습니다."}${j.failures > 1 && ` (${j.failures}번 연속)`}</p>`}</div>${badge(...(j.enabled ? JOB[j.state]! : JOB.disabled!))}${button("cron.run", j.name, j.id)}${j.enabled ? button("cron.disable", j.name, j.id) : button("cron.enable", j.name, j.id)}</li>`)}</ul>`
            : html`<p class="hint">등록된 예약 작업이 없습니다.</p>`
      }</section>`
      }
      ${o.commands.length > 0 && html`<section class="panel" id="commands"><h2>보낸 명령</h2><ul class="rows stack">${o.commands.map((x) => html`<li><div>${isAction(x.action) ? ACTIONS[x.action].label : x.action}: ${x.label}<p class="hint">${[kst(x.created_at), x.requested_by, x.message].filter(Boolean).join(" · ")}</p></div>${badge(...COMMAND[x.state]!)}</li>`)}</ul><p class="hint">1분 안에 가져가서 실행합니다. 10분이 지나면 실행하지 않습니다. 새로 고치면 결과가 보입니다.</p></section>`}
      <section class="panel" id="key"><h2>연결 키</h2><p class="hint">${c.key_hash ? "키는 해시만 저장하므로 다시 볼 수 없습니다." : "키를 만들어 OpenClaw 가 있는 컴퓨터의 연결 프로그램에 넣으면 상태가 보이기 시작합니다."} OpenClaw 토큰과 AI 키는 그 컴퓨터 밖으로 보내지 않습니다.</p>
        <div class="more-actions">${postButton(s, `${base}/key`, c.key_hash ? "키 새로 만들기" : "연결 키 만들기", { cls: c.key_hash ? "" : "primary", confirm: c.key_hash ? "지금 쓰는 키는 바로 못 쓰게 됩니다. 계속할까요?" : undefined })}${postButton(s, `${base}/delete`, "연결 지우기", { cls: "danger", confirm: "포탈의 연결과 명령 기록을 지웁니다. OpenClaw 는 그대로 동작합니다. 지울까요?" })}</div></section>`,
  };
}

export function commandConfirm(o: { session: Session; connection: Row; action: string; target: string; label: string }): View {
  const a = ACTIONS[o.action as Action];
  const base = `/admin/openclaw/${o.connection.id}`;
  return {
    title: a.label,
    admin: "/admin/openclaw",
    body: html`${crumb(base, o.connection.name)}<div class="admin-head"><h1>${a.label}</h1></div>
      <section class="panel"><dl class="facts ops-facts"><div><dt>연결</dt><dd>${o.connection.name} (${AUDIENCE[o.connection.purpose]})</dd></div><div><dt>대상</dt><dd>${o.label}</dd></div></dl><p>${a.effect}</p>
        <form method="post" action="${base}/command" class="more-actions">${csrf(o.session)}<input type="hidden" name="action" value="${o.action}"><input type="hidden" name="target" value="${o.target}"><button class="btn primary">${a.label}</button><a class="btn" href="${base}">취소</a></form></section>`,
  };
}
