import type { Session } from "../auth/sessions.ts";
import { html, type Html } from "../lib/html.ts";
import type { ToolState } from "../tools/index.ts";
import { MAX_TOOL_BYTES } from "../tools/jobs.ts";
import type { Tool, ToolOption } from "../tools/types.ts";
import { attr, flash, mover } from "./admin.ts";
import { csrf, line, type View } from "./layout.ts";
import { empty, head, wrap } from "./public.ts";

const formats = (t: Tool) => html`${t.from} <span aria-hidden="true">→</span><span class="sr">에서</span> ${t.to}`;

export function toolsPage(tools: Tool[]): View {
  return {
    title: "도구",
    canonical: "/tools",
    tools: true,
    description: "파일을 올려 바로 변환하고 내려받는 작은 도구 모음입니다.",
    body: wrap(html`${head("도구", "파일을 골라 바로 바꾸고 내려받습니다. 로그인하지 않아도 쓸 수 있습니다.")}
      ${tools.length ? html`<ul class="tool-cards">${tools.map((t) => html`<li><a href="/tools/${t.slug}"><span class="tool-icon">${line(t.icon)}</span><h2>${t.title}</h2><p>${t.summary}</p><p class="tool-formats">${formats(t)}${t.perm && html` <span class="badge">관리자만</span>`}</p></a></li>`)}</ul>` : empty("지금 쓸 수 있는 도구가 없습니다.")}`),
  };
}

function option(o: ToolOption): Html {
  const hint = o.hint && html`<p class="tool-hint">${o.hint}</p>`;
  const when = o.when && html` data-when="${o.when.name}" data-value="${o.when.value}"`;
  if (o.type === "choice")
    return html`<fieldset${when}><legend>${o.label}</legend><div class="seg">${o.choices.map(([v, label], i) => html`<label><input type="radio" name="${o.name}" value="${v}"${attr(i === 0, "checked")}><span>${label}</span></label>`)}</div>${hint}</fieldset>`;
  return html`<div class="tool-field"${when}><label for="o-${o.name}">${o.label}</label>${
    o.type === "number"
      ? html`<span class="tool-num"><input id="o-${o.name}" type="number" name="${o.name}" value="${o.value}" min="${o.min}" max="${o.max}" step="1" inputmode="numeric" required>${o.unit}</span>`
      : html`<input id="o-${o.name}" type="color" name="${o.name}" value="${o.value}">`
  }${hint}</div>`;
}

export function toolPage(t: Tool, o: { asset: (p: string) => string; session: Session | null; offline: boolean }): View {
  return {
    title: t.title,
    canonical: `/tools/${t.slug}`,
    tools: true,
    description: t.summary,
    body: wrap(html`<p class="tool-back"><a href="/tools">← 도구</a></p>${head(t.title, t.summary)}${o.offline && html`<p class="notice">음원 추출 서버가 아직 연결되지 않아 지금은 쓸 수 없습니다.</p>`}
      <form class="tool" data-slug="${t.slug}" data-accept="${t.accept.join(",")}"${t.server ? html` data-run="/tools/${t.slug}/run" data-max="${MAX_TOOL_BYTES}"` : html` data-module="${o.asset(`tools/${t.slug}.js`)}"`}${t.link && html` data-link data-csrf="${o.session?.csrf}"`}>
        <div class="tool-files">
          ${t.link
            ? html`<div class="tool-link"><label for="tool-link">${t.link.label}</label><textarea id="tool-link" rows="4" placeholder="${t.link.placeholder}" inputmode="url" autocapitalize="off" autocomplete="off" spellcheck="false" disabled></textarea><p class="tool-hint">${t.link.hint}</p></div>`
            : html`<div class="tool-drop"><input type="file" id="tool-file" class="sr" multiple accept="${t.accept.join(",")}" disabled><label class="btn primary" for="tool-file">${t.from} 파일 고르기</label><p>여러 개를 한꺼번에 고르거나 여기에 끌어다 놓으세요.</p></div>`}
          <p class="tool-privacy">${t.link ? t.link.privacy : t.server ? "파일은 서버에서 처리하고, 결과를 보내기 전에 서버에서 자동으로 지웁니다." : "파일을 서버로 보내지 않고 이 기기 안에서 바꿉니다. 화면을 닫으면 아무것도 남지 않습니다."}</p>
          <p class="tool-status" role="status"></p>
          <ul class="tool-list" hidden></ul>
          <div class="tool-after" hidden><button type="button" class="btn primary" data-zip>모두 받기 (ZIP)</button><button type="button" class="btn" data-clear>목록 비우기</button></div>
        </div>
        <div class="tool-options">${t.options.map(option)}<button class="btn primary" disabled>${t.link?.action ?? "변환하기"}</button></div>
      </form>
      <noscript><p class="notice">이 도구를 쓰려면 브라우저에서 자바스크립트를 켜 주세요.</p></noscript>
      ${t.notes && html`<section class="block tool-notes"><h2>알아 두기</h2><ul>${t.notes.map((n) => html`<li>${n}</li>`)}</ul></section>`}`),
  };
}

export function adminTools(o: { session: Session; states: ToolState[]; saved: boolean }): View {
  return {
    title: "도구",
    admin: "/admin/tools",
    body: html`<div class="admin-head"><h1>도구</h1><a class="btn" href="/tools">도구 화면 보기</a></div>${o.saved && flash("저장했습니다.")}
      <p class="hint">켠 도구만 방문자에게 보입니다. ‘관리자만’ 도구는 켜도 관리자에게만 보입니다. 끄면 주소로 들어와도 열리지 않습니다.</p>
      <form method="post" action="/admin/tools" data-guard>${csrf(o.session)}<ul class="rows panel" data-sortable>${o.states.map(
        ({ tool: t, on }) => html`<li><label class="check"><input type="hidden" name="tool" value="${t.slug}"><input type="checkbox" name="on" value="${t.slug}"${attr(on, "checked")}><span>${t.title} <span class="hint">${t.perm && "관리자만 · "}${t.server || t.link ? "서버에서 처리 후 자동 삭제" : "브라우저에서 처리"}</span></span></label>${mover}</li>`,
      )}</ul><div class="form-actions"><button class="btn primary">저장</button></div></form>`,
  };
}
