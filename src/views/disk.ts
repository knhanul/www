import type { Session } from "../auth/sessions.ts";
import { html, raw, type Html } from "../lib/html.ts";
import { fileSize, kst } from "../lib/text.ts";
import type { DiskAction, DiskPlan, DiskRun, DiskStatus, RunState } from "../ops/disk.ts";
import { csrf, type View } from "./layout.ts";

const badge = (text: string, tone = "") => html`<span class="badge ${tone}">${text}</span>`;
const STATE: Record<RunState, [string, string]> = { running: ["실행 중", "blue"], done: ["완료", "green"], partial: ["일부 완료", "amber"], failed: ["실패", "red"] };
const state = (s: RunState) => badge(...(STATE[s] ?? ["확인 필요", "gray"]));
const back = html`<p class="crumb"><a href="/admin/disk">← 디스크 정리</a></p>`;

/** 사용률 막대. 색만으로 알리지 않고 숫자와 배지를 함께 둔다 */
function meter(s: DiskStatus): Html {
  const { percent, used, total, free } = s.disk;
  const over = percent >= s.threshold;
  return html`<section class="panel disk-meter"><div class="disk-figure"><b>${percent}%</b><span>사용 중</span>${over ? badge(`기준 ${s.threshold}% 넘음`, "red") : badge(`기준 ${s.threshold}% 아래`, "green")}</div>
    <svg class="bar${raw(over ? " over" : "")}" viewBox="0 0 100 4" preserveAspectRatio="none" role="img" aria-label="디스크 ${percent}% 사용, 알림 기준 ${s.threshold}%"><rect class="track" width="100" height="4"/><rect class="fill" width="${percent}" height="4"/><rect class="mark" x="${s.threshold}" width="0.4" height="4"/></svg>
    <p class="hint">전체 ${fileSize(total)} 중 ${fileSize(used)} 사용, ${fileSize(free)} 남음 · NAS ${s.nas.ok ? `연결됨, ${fileSize(s.nas.free ?? 0)} 남음` : `연결 안 됨 (${s.nas.error ?? ""})`}</p>
    ${s.info?.map((i) => html`<p class="hint">${i.label} ${i.count}개, ${fileSize(i.bytes)} · ${i.note}</p>`)}
    ${s.swap?.total > 0 && html`<p class="hint">스왑 ${fileSize(s.swap.total)} 중 ${fileSize(s.swap.used)} 사용 (${Math.round((s.swap.used / s.swap.total) * 100)}%) · 메모리가 모자랄 때 쓰는 공간이라 정리 대상이 아닙니다</p>`}</section>`;
}

const card = (a: DiskAction, busy: boolean): Html => html`<li class="panel"><div class="disk-card-head"><h3>${a.title}</h3>${a.auto ? badge("자동 정리 가능") : badge("직접 확인", "gray")}</div>
  ${
    a.error
      ? html`<p class="disk-error">조회하지 못했습니다: ${a.error}</p>`
      : html`<dl><div><dt>${a.memory ? "지금 크기(메모리)" : "지금 크기"}</dt><dd>${fileSize(a.size ?? 0)}</dd></div><div><dt>예상 확보</dt><dd>${a.reclaimable ? fileSize(a.reclaimable) : a.count ? "직접 선택" : "없음"}</dd></div></dl>`
  }
  <p class="hint">${a.last ? html`마지막 정리 <a href="/admin/disk/runs/${a.last.id}">${kst(a.last.at)}</a>, ${fileSize(a.last.freed)} 확보` : "아직 정리한 적 없음"}</p>
  ${!a.error && (busy ? html`<span class="hint">다른 정리가 끝나면 볼 수 있습니다.</span>` : html`<a class="btn sm" href="/admin/disk/preview/${a.key}">미리보기</a>`)}</li>`;

export function diskHome(o: { session: Session; status: DiskStatus; runs: DiskRun[] }): View {
  const s = o.status;
  return {
    title: "디스크 정리",
    admin: "/admin/disk",
    body: html`<div class="admin-head"><h1>디스크 정리</h1><a class="btn" href="/admin/disk?fresh=1">다시 재기</a></div>
      ${s.running && html`<p class="flash" role="status">${s.running.title} 정리를 실행하고 있습니다. <a href="/admin/disk/runs/${s.running.id}"><b>진행 보기</b></a></p>`}
      ${meter(s)}
      <ul class="disk-cards">${s.actions.map((a) => card(a, s.running !== null))}</ul>
      <p class="hint disk-foot">${kst(s.measuredAt)}에 잰 값입니다. 자동 정리는 지금 <b>${s.autoEnabled ? "켜져" : "꺼져"}</b> 있습니다. 켜도 ‘자동 정리 가능’ 항목만 실행합니다.</p>
      <section class="panel"><h2>실행 이력</h2>${
        o.runs.length
          ? html`<ul class="rows">${o.runs.map((r) => html`<li><div><a href="/admin/disk/runs/${r.id}">${r.title}</a><p class="hint">${kst(r.startedAt)} · ${r.by} · 대상 ${r.total}개 · ${fileSize(r.freed)} 확보</p></div>${state(r.state)}</li>`)}</ul>`
          : html`<p class="hint">아직 실행한 정리가 없습니다.</p>`
      }</section>`,
  };
}

export function diskPlan(o: { session: Session; plan: DiskPlan }): View {
  const p = o.plan;
  const move = p.moves;
  const verb = move ? "NAS 로 옮기기" : "정리하기";
  // 대상이 많을 때 서비스나 폴더별로 묶어 본다
  const groups = new Map<string, DiskPlan["items"]>();
  for (const i of p.items) groups.set(i.detail, [...(groups.get(i.detail) ?? []), i]);
  return {
    title: `${p.title} 미리보기`,
    admin: "/admin/disk",
    body: html`${back}<div class="admin-head"><h1>${p.title} 미리보기</h1></div>
      <p class="hint">아직 아무것도 ${move ? "옮기지" : "지우지"} 않았습니다. 이 목록은 30분 동안 쓸 수 있습니다.</p>
      ${p.notes.length > 0 && html`<ul class="checks disk-notes">${p.notes.map((n) => html`<li>${n}</li>`)}</ul>`}
      ${
        p.items.length
          ? html`<form method="post" action="/admin/disk/run" data-confirm="고른 대상을 ${move ? "NAS 로 옮기고 확인한 뒤 서버에서 지웁니다" : "서버에서 지웁니다. 되돌릴 수 없습니다"}. 계속할까요?" data-sum>${csrf(o.session)}<input type="hidden" name="plan" value="${p.id}">
        ${[...groups].map(
          ([g, items]) => html`<section class="panel"><div class="disk-group"><h2>${g || "대상"} ${items.length}개</h2>${items.length > 1 && html`<label class="check"><input type="checkbox" data-all>모두</label>`}</div>
          <ul class="disk-items">${items.map((i) => html`<li><label><input type="checkbox" name="item" value="${i.id}" data-bytes="${i.bytes}"${raw(i.selected ? " checked" : "")}><span class="path">${i.label}</span><span class="hint">${i.at && kst(i.at)}</span><b>${fileSize(i.bytes)}</b></label></li>`)}</ul></section>`,
        )}
        <div class="form-actions disk-actions"><button class="btn primary">${verb}</button><span data-total role="status">예상 확보 ${fileSize(p.bytes)}</span></div></form>`
          : html`<p class="empty">지금 정리할 것이 없습니다.</p>`
      }
      ${p.kept.length > 0 && html`<details class="panel"><summary><b>남기는 것 ${p.kept.length}개</b></summary><ul class="disk-items">${p.kept.map((k) => html`<li><span class="path">${k.label}</span><span class="hint">${k.reason}</span><b>${k.bytes > 0 && fileSize(k.bytes)}</b></li>`)}</ul></details>`}`,
  };
}

export function diskRun(r: DiskRun): View {
  const items = r.items ?? [];
  const running = r.state === "running";
  return {
    title: `${r.title} 실행 결과`,
    admin: "/admin/disk",
    body: html`${back}<div class="admin-head"${raw(running ? " data-refresh" : "")}><h1>${r.title}</h1>${state(r.state)}</div>
      ${r.message && html`<p class="flash err" role="alert">${r.message}</p>`}
      <section class="panel"><p>${running ? `${r.total}개 중 ${items.length}개 처리했습니다. 이 화면을 닫아도 계속 진행합니다.` : html`<b>${fileSize(r.freed)}</b> 확보 · ${r.total}개 중 ${items.filter((i) => i.ok).length}개 완료`}</p>
        <p class="hint">${r.by} · ${kst(r.startedAt)} 시작${r.finishedAt && ` · ${kst(r.finishedAt)} 끝`}</p></section>
      ${items.length > 0 && html`<section class="panel"><h2>대상</h2><ul class="disk-items">${items.map((i) => html`<li><span class="path">${i.label}${i.message && html`<span class="hint">${i.message}</span>`}</span>${i.ok ? badge("완료", "green") : badge("안 함", "amber")}<b>${i.ok && i.bytes > 0 && fileSize(i.bytes)}</b></li>`)}</ul></section>`}`,
  };
}

export const diskError = (message: string, enabled: boolean): View => ({
  title: "디스크 정리",
  admin: "/admin/disk",
  body: html`${back}<div class="admin-head"><h1>디스크 정리</h1>${!enabled && badge("연결 필요", "gray")}</div><p class="flash err" role="alert">${message}</p>
    <p class="hint">${enabled ? "정리는 실행하지 않았습니다." : "서버에 정리 에이전트를 설치하고 포탈에 소켓을 연결하면 여기에서 용량을 볼 수 있습니다."}</p>`,
});
