import type { Session } from "../auth/sessions.ts";
import { githubRepo, shortVersion } from "../content/ops.ts";
import type { Row } from "../db.ts";
import { html, type Html } from "../lib/html.ts";
import { fileSize, kst } from "../lib/text.ts";
import type { BackupState, ServerService, ServerStatus } from "../ops/disk.ts";
import { area, attr, badge, errorList, flash, input, postButton } from "./admin.ts";
import { meter } from "./disk.ts";
import { csrf, type View } from "./layout.ts";

const day = (d: Date | string) => kst(d).slice(0, 10);
const crumb = (href: string, label: string) => html`<p class="crumb"><a href="${href}">← ${label}</a></p>`;
/** 관리 주소를 새 창으로 연다. 상대 사이트에 포탈 관리 주소를 알리지 않는다 */
const out = (url: string, label: string, cls = "") => html`<a href="${url}" target="_blank" rel="noreferrer"${cls && html` class="${cls}"`}>${label}</a>`;

// ---------- 관리 링크 ----------
export function linkList(o: { session: Session; links: Row[]; q: string }): View {
  // 즐겨찾기를 맨 앞에, 나머지는 분류별로. 분류는 그 안의 첫 링크 순서를 따른다
  const groups = new Map<string, Row[]>();
  const fav = o.links.filter((l) => l.favorite);
  if (fav.length) groups.set("즐겨찾기", fav);
  for (const l of o.links) if (!l.favorite) groups.set(`c:${l.category}`, [...(groups.get(`c:${l.category}`) ?? []), l]);
  const sortable = !o.q && o.links.length > 1;
  const row = (l: Row) => html`<li>${sortable && html`<input type="hidden" name="id" value="${l.id}">`}<div>${out(l.url, l.title)}<p class="hint link-url">${l.url}</p><p class="hint">${[l.note, l.project, l.favorite && l.category, `${day(l.updated_at)} 갱신`].filter(Boolean).join(" · ")}</p></div>
    <button class="btn sm star" formaction="/admin/links/${l.id}/favorite" aria-pressed="${l.favorite ? "true" : "false"}" aria-label="${l.title} 즐겨찾기">${l.favorite ? "★" : "☆"}</button><a class="btn sm" href="/admin/links/${l.id}" aria-label="${l.title} 고치기">고치기</a>${sortable && html`<span class="mover"><button type="button" class="btn sm" data-move="-1" aria-label="위로">↑</button><button type="button" class="btn sm" data-move="1" aria-label="아래로">↓</button></span>`}</li>`;
  return {
    title: "관리 링크",
    admin: "/admin/links",
    body: html`<div class="admin-head"><h1>관리 링크</h1><a class="btn primary" href="/admin/links/new">링크 추가</a></div>
      <form class="search small"><input type="search" name="q" value="${o.q}" placeholder="이름, 주소, 분류, 프로젝트" aria-label="관리 링크 찾기"><button class="btn">찾기</button></form>
      ${
        o.links.length
          ? html`<form method="post" action="/admin/links/order" data-guard>${csrf(o.session)}${[...groups].map(([g, links]) => html`<section class="panel"><h2>${g.startsWith("c:") ? g.slice(2) || "분류 없음" : g}</h2><ul class="rows links"${attr(sortable, "data-sortable")}>${links.map(row)}</ul></section>`)}${sortable && html`<button class="btn">순서 저장</button>`}</form>`
          : html`<p class="empty">${o.q ? "찾는 링크가 없습니다." : "아직 넣은 링크가 없습니다. 자주 여는 관리 주소를 모아 두세요."}</p>`
      }`,
  };
}

export function linkForm(o: { session: Session; link: Row; projects: Row[]; categories: string[]; errors?: string[]; lines?: string; importErrors?: string[] }): View {
  const l = o.link;
  const isNew = !l.id;
  return {
    title: isNew ? "링크 추가" : l.title,
    admin: "/admin/links",
    body: html`${crumb("/admin/links", "관리 링크")}<div class="admin-head"><h1>${isNew ? "링크 추가" : "링크 고치기"}</h1></div>${errorList(o.errors)}
      <form method="post" action="/admin/links/${isNew ? "new" : l.id}" class="panel" data-guard>${csrf(o.session)}
        ${input("title", "이름", l.title, { required: true, max: 80 })}
        ${input("url", "주소", l.url, { type: "url", required: true, max: 500, hint: "토큰이나 비밀번호가 든 주소는 저장하지 않습니다." })}
        <div class="two"><label class="field"><span class="label">분류</span><input name="category" value="${l.category}" maxlength="30" list="link-categories"></label>
        <label class="field"><span class="label">프로젝트</span><select name="project_id"><option value="">없음</option>${o.projects.map((p) => html`<option value="${p.id}"${attr(p.id === l.project_id, "selected")}>${p.name}</option>`)}</select></label></div>
        <datalist id="link-categories">${o.categories.map((c) => html`<option value="${c}"></option>`)}</datalist>
        ${input("note", "설명", l.note)}
        <label class="check"><input type="checkbox" name="favorite" value="1"${attr(l.favorite, "checked")}>즐겨찾기</label>
        <div class="form-actions"><button class="btn primary">저장</button></div></form>
      ${!isNew && html`<div class="more-actions">${postButton(o.session, `/admin/links/${l.id}/delete`, "링크 지우기", { cls: "danger", confirm: "이 링크를 지울까요?" })}</div>`}
      ${
        isNew &&
        html`<section class="panel" id="import"><h2>여러 개 한 번에 넣기</h2>${errorList(o.importErrors)}
        <form method="post" action="/admin/links/import" data-guard>${csrf(o.session)}<label class="field"><span class="label">한 줄에 하나씩 ‘분류 | 이름 | 주소 | 설명’</span><textarea name="lines" rows="6" placeholder="서버 | 공유기 | http://192.168.0.1 | 집 안에서만 열림">${o.lines}</textarea><span class="hint">이미 있는 주소는 건너뜁니다.</span></label><button class="btn">모두 추가</button></form></section>`
      }`,
  };
}

// ---------- 프로젝트 ----------
export const PROJECT_STATUS = ["active", "paused", "done"] as const;
const STATUS: Record<string, [string, string]> = { active: ["진행 중", "green"], paused: ["잠시 멈춤", "amber"], done: ["마침", "gray"] };
const status = (p: Row) => badge(...STATUS[p.status]!);
/** 커밋이면 GitHub 의 그 커밋으로 연결한다 */
const version = (v: string, repo: string | null): Html => (repo && /^[0-9a-f]{7,40}$/.test(v) ? out(`${repo}/commit/${v}`, shortVersion(v)) : html`${shortVersion(v)}`);

export function projectList(o: { projects: Row[]; found: Row[] }): View {
  return {
    title: "프로젝트",
    admin: "/admin/projects",
    body: html`<div class="admin-head"><h1>프로젝트</h1><a class="btn primary" href="/admin/projects/new">프로젝트 추가</a></div>
      ${o.projects.length ? html`<ul class="rows panel">${o.projects.map((p) => html`<li><div><a href="/admin/projects/${p.id}">${p.name}</a><p class="hint">${[p.version ? `버전 ${shortVersion(p.version)}, ${day(p.deployed_at)}` : "버전 기록 없음", p.open_tasks > 0 && `남은 작업 ${p.open_tasks}개`].filter(Boolean).join(" · ")}</p></div>${status(p)}</li>`)}</ul>` : html`<p class="empty">아직 등록한 프로젝트가 없습니다.</p>`}
      ${o.found.length > 0 && html`<section class="panel"><h2>서버에서 찾은 서비스</h2><p class="hint">프로젝트로 추가하면 지금까지 확인한 배포 이력이 함께 보입니다.</p><ul class="rows">${o.found.map((s) => html`<li><div>${s.service}<p class="hint">버전 ${shortVersion(s.version)}, ${day(s.deployed_at)}</p></div><a class="btn sm" href="/admin/projects/new?service=${encodeURIComponent(s.service)}" aria-label="${s.service} 프로젝트로 추가">추가</a></li>`)}</ul></section>`}`,
  };
}

export function projectForm(o: { session: Session; project: Row; items: Row[]; services: string[]; errors?: string[] }): View {
  const p = o.project;
  // 서버에서 사라진 서비스도 저장된 값은 그대로 둔다
  const services = [...new Set([...o.services, ...(p.service ? [p.service as string] : [])])];
  return {
    title: p.id ? `${p.name} 고치기` : "프로젝트 추가",
    admin: "/admin/projects",
    body: html`${p.id ? crumb(`/admin/projects/${p.id}`, p.name || "프로젝트") : crumb("/admin/projects", "프로젝트")}<div class="admin-head"><h1>${p.id ? "프로젝트 고치기" : "프로젝트 추가"}</h1></div>${errorList(o.errors)}
      <form method="post" action="/admin/projects/${p.id ? `${p.id}/edit` : "new"}" class="panel" data-guard>${csrf(o.session)}
        <div class="two">${input("name", "이름", p.name, { required: true, max: 60 })}<label class="field"><span class="label">상태</span><select name="status">${PROJECT_STATUS.map((k) => html`<option value="${k}"${attr(p.status === k, "selected")}>${STATUS[k]![0]}</option>`)}</select></label></div>
        ${input("summary", "한 줄 설명", p.summary)}
        <div class="two">${input("repo_url", "GitHub 저장소", p.repo_url, { type: "url", max: 500 })}${input("docs_url", "개발 문서", p.docs_url, { type: "url", max: 500 })}</div>
        ${input("site_url", "서비스 주소", p.site_url, { type: "url", max: 500 })}
        <div class="two"><label class="field"><span class="label">서버의 서비스</span><select name="service"><option value="">없음</option>${services.map((s) => html`<option value="${s}"${attr(s === p.service, "selected")}>${s}</option>`)}</select><span class="hint">고르면 버전과 배포 이력이 자동으로 쌓입니다.</span></label>
        <label class="field"><span class="label">포탈의 프로그램</span><select name="item_id"><option value="">없음</option>${o.items.map((i) => html`<option value="${i.id}"${attr(i.id === p.item_id, "selected")}>${i.name}</option>`)}</select><span class="hint">고르면 공개한 버전이 이력에 나옵니다.</span></label></div>
        ${area("note", "메모", p.note, 5)}<p class="hint">비밀번호나 키는 적지 마세요.</p>
        <div class="form-actions"><button class="btn primary">저장</button></div></form>
      ${p.id && html`<div class="more-actions">${postButton(o.session, `/admin/projects/${p.id}/delete`, "프로젝트 지우기", { cls: "danger", confirm: "작업 목록과 직접 적은 배포 기록도 지웁니다. 서버의 서비스와 관리 링크는 그대로 남습니다. 지울까요?" })}</div>`}`,
  };
}

const TASK: Record<string, [string, string]> = { todo: ["할 일", ""], doing: ["진행 중", "blue"], done: ["완료", "green"] };
const SOURCE: Record<string, string> = { server: "서버에서 확인", manual: "직접 적음", release: "다운로드 공개" };
export function projectPage(o: { session: Session; project: Row; tasks: Row[]; history: Row[]; links: Row[] }): View {
  const p = o.project;
  const s = o.session;
  const base = `/admin/projects/${p.id}`;
  const repo = githubRepo(p.repo_url);
  const taskRow = (t: Row) => {
    const to = (state: string, label: string) => postButton(s, `${base}/tasks/${t.id}`, label, { cls: "sm", name: "state", value: state });
    return html`<li><span>${t.title}</span>${badge(...TASK[t.state]!)}${t.state === "todo" && to("doing", "시작")}${t.state === "done" ? to("todo", "되돌리기") : to("done", "완료")}${postButton(s, `${base}/tasks/${t.id}/delete`, "지우기", { cls: "sm danger", confirm: "이 작업을 지울까요?" })}</li>`;
  };
  const done = o.tasks.filter((t) => t.state === "done");
  const open = o.tasks.filter((t) => t.state !== "done");
  const links: [string, string][] = [
    ...(repo ? ([[repo, "GitHub"], [`${repo}/issues`, "이슈"], [`${repo}/pulls`, "PR"]] as [string, string][]) : p.repo_url ? ([[p.repo_url, "저장소"]] as [string, string][]) : []),
    ...(p.docs_url ? ([[p.docs_url, "개발 문서"]] as [string, string][]) : []),
    ...(p.site_url ? ([[p.site_url, "서비스 열기"]] as [string, string][]) : []),
    ...o.links.map((l): [string, string] => [l.url, l.title]),
  ];
  return {
    title: p.name,
    admin: "/admin/projects",
    body: html`${crumb("/admin/projects", "프로젝트")}<div class="admin-head"><h1>${p.name}</h1>${status(p)}<a class="btn" href="${base}/edit">고치기</a></div>
      <section class="panel">${p.summary && html`<p>${p.summary}</p>`}
        <dl class="facts ops-facts"><div><dt>지금 버전</dt><dd>${p.version ? version(p.version, repo) : "기록 없음"}</dd></div><div><dt>배포</dt><dd>${p.deployed_at ? kst(p.deployed_at) : "기록 없음"}</dd></div>${p.service && html`<div><dt>서버의 서비스</dt><dd>${p.service}</dd></div>`}${p.item_name && html`<div><dt>프로그램</dt><dd>${p.item_name}</dd></div>`}</dl>
        <div class="more-actions">${links.map(([url, label]) => out(url, label, "btn sm"))}<a class="btn sm" href="/admin/links/new?project=${p.id}">링크 추가</a></div>
        ${p.note && html`<p class="ops-note">${p.note}</p>`}</section>
      <section class="panel" id="tasks"><h2>작업 목록</h2>${open.length ? html`<ul class="rows stack">${open.map(taskRow)}</ul>` : html`<p class="hint">남은 작업이 없습니다.</p>`}
        <form method="post" action="${base}/tasks" class="line-form">${csrf(s)}<label class="field grow"><span class="label">새 작업</span><input name="title" maxlength="200" required></label><button class="btn">추가</button></form>
        ${done.length > 0 && html`<details><summary>끝낸 작업 ${done.length}개</summary><ul class="rows stack">${done.map(taskRow)}</ul></details>`}</section>
      <section class="panel" id="deploys"><h2>배포 이력</h2>${o.history.length ? html`<ul class="rows">${o.history.map((h) => html`<li><div><b>${version(h.version, repo)}</b><p class="hint">${[kst(h.deployed_at), SOURCE[h.source], h.note].filter(Boolean).join(" · ")}</p></div>${h.source === "manual" && postButton(s, `${base}/deploys/${h.id}/delete`, "지우기", { cls: "sm danger", confirm: "이 기록을 지울까요?" })}</li>`)}</ul>` : html`<p class="hint">아직 기록이 없습니다.</p>`}
        <details><summary>직접 적기</summary><form method="post" action="${base}/deploys" class="line-form">${csrf(s)}<label class="field"><span class="label">버전</span><input name="version" maxlength="80" required></label><label class="field"><span class="label">배포일</span><input type="date" name="deployed_on" value="${day(new Date())}" required></label><label class="field grow"><span class="label">내용</span><input name="note" maxlength="200"></label><button class="btn">추가</button></form></details></section>`,
  };
}

// ---------- 서버 상태 ----------
const BACKUP: Record<BackupState, [string, string]> = { ok: ["정상", "green"], late: ["늦음", "red"], failed: ["실패", "red"], running: ["실행 중", "blue"], waiting: ["첫 실행 전", ""], off: ["꺼짐", "gray"] };
function containerState(c: ServerService["containers"][number]): Html {
  if (c.state === "restarting") return badge("계속 재시작", "red");
  if (c.state === "dead" || c.health === "unhealthy") return badge("이상", "red");
  if (c.state !== "running") return badge("멈춤", "gray");
  return c.health === "starting" ? badge("시작하는 중", "amber") : badge("실행 중", "green");
}

export function serverPage(o: { session: Session; status: ServerStatus | null; error: string; alerts: Row[]; projects: Row[] }): View {
  const s = o.status;
  const open = o.alerts.filter((a) => !a.resolved_at);
  const past = o.alerts.filter((a) => a.resolved_at);
  const project = new Map(o.projects.map((p) => [p.service, p.id]));
  const old = (g: ServerService) => g.images.filter((i) => i.version !== g.version);
  return {
    title: "서버 상태",
    admin: "/admin/server",
    body: html`<div class="admin-head"><h1>서버 상태</h1><a class="btn" href="/admin/server">다시 확인</a></div>${o.error && flash(o.error, "err")}
      <section class="panel" id="alerts"><h2>알림</h2>${
        open.length
          ? html`<ul class="rows stack">${open.map((a) => html`<li><div><b>${a.title}</b><p class="hint">${a.detail}</p><p class="hint">${kst(a.opened_at)}부터${a.acked_at && ` · ${a.acked_by} 확인함`}</p></div>${a.acked_at ? badge("확인함", "gray") : html`${badge("확인 필요", "red")}${postButton(o.session, `/admin/server/alerts/${a.id}/ack`, "확인", { cls: "sm" })}`}</li>`)}</ul>`
          : html`<p class="hint">${s ? "지금 알릴 문제가 없습니다." : "마지막으로 확인했을 때 남은 알림이 없습니다."}</p>`
      }${past.length > 0 && html`<details><summary>지난 30일 동안 해결된 알림 ${past.length}개</summary><ul class="rows">${past.map((a) => html`<li><div>${a.title}<p class="hint">${kst(a.opened_at)} ~ ${kst(a.resolved_at)}</p></div></li>`)}</ul></details>`}
        <p class="hint">5분마다 확인합니다. ‘확인’을 누르면 할 일에서 빠지고, 문제가 풀리면 저절로 닫힙니다.</p></section>
      ${
        s &&
        html`${meter(s)}
      <section class="panel"><dl class="facts ops-facts"><div><dt>메모리</dt><dd>${fileSize(s.memory.available)} 남음</dd><dd class="hint">전체 ${fileSize(s.memory.total)}</dd></div>${s.memory.swapTotal > 0 && html`<div><dt>스왑</dt><dd>${fileSize(s.memory.swapTotal - s.memory.swapFree)} 사용</dd><dd class="hint">전체 ${fileSize(s.memory.swapTotal)}</dd></div>`}<div><dt>서버 켜진 때</dt><dd>${kst(s.bootedAt)}</dd></div></dl><div class="more-actions"><a class="btn sm" href="/admin/disk">디스크 정리</a></div></section>
      <section class="panel" id="backups"><h2>정기 백업</h2>${s.backups.error ? html`<p class="disk-error">조회하지 못했습니다: ${s.backups.error}</p>` : html`<ul class="rows">${s.backups.items.map((b) => html`<li><div>${b.title}<p class="hint">${[b.lastAt ? `마지막 성공 ${kst(b.lastAt)}` : "성공한 기록 없음", b.count !== null && `${b.count}개 보관`, b.bytes !== null && `최근 크기 ${fileSize(b.bytes)}`, b.state !== "off" && b.nextAt && `다음 ${kst(b.nextAt)}`].filter(Boolean).join(" · ")}</p></div>${badge(...(BACKUP[b.state] ?? ["확인 필요", "gray"]))}</li>`)}</ul>`}</section>
      <section class="panel" id="services"><h2>서비스</h2>${s.services.error ? html`<p class="disk-error">조회하지 못했습니다: ${s.services.error}</p>` : html`<ul class="rows stack">${s.services.items.map((g) => html`<li><div>${project.has(g.name) ? html`<a href="/admin/projects/${project.get(g.name)}">${g.name}</a>` : html`<b>${g.name}</b>`}<p class="hint">${g.version ? `버전 ${shortVersion(g.version)}${g.deployedAt ? `, ${kst(g.deployedAt)} 배포` : ""}` : "버전 기록 없음"}${g.previous && ` · 직전 ${shortVersion(g.previous)}`}</p>
        ${old(g).length > 0 && html`<p class="hint">서버에 남은 다른 버전: ${old(g).slice(0, 5).map((i) => shortVersion(i.version)).join(", ")}</p>`}</div><ul class="containers">${g.containers.map((c) => html`<li>${c.name} ${containerState(c)}</li>`)}</ul></li>`)}</ul>`}</section>
      <p class="hint">${kst(s.measuredAt)}에 확인한 값입니다. 이 화면은 읽기만 하며 서버를 바꾸지 않습니다.</p>`
      }`,
  };
}
