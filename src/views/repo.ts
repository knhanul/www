// 관리 화면: 누니 저장소에서 프로그램 가져오기
import type { Session } from "../auth/sessions.ts";
import type { RepoFile, RepoProgram, RepoRelease } from "../content/repo.ts";
import type { Row } from "../db.ts";
import { html, raw } from "../lib/html.ts";
import { fileSize, kstDate } from "../lib/text.ts";
import { csrf, type View } from "./layout.ts";

const attr = (on: unknown, name: string) => raw(on ? ` ${name}` : "");
const badge = (text: string, tone = "") => html`<span class="badge ${tone}">${text}</span>`;

interface ProgramView {
  program: RepoProgram;
  /** 이름이나 이미 받은 파일로 짐작한 포탈의 프로그램 */
  target: string;
  /** 저장소 릴리스 → 이미 가져온 포탈 버전 */
  imported: Map<number, string>;
}
interface Page {
  session: Session;
  enabled: boolean;
  loaded: boolean;
  programs: ProgramView[];
  items: Row[];
  error: string;
  maxBytes: number;
}

const fileRow = (f: RepoFile, r: RepoRelease, max: number) => {
  const why = !f.supported ? "설치 파일로 올릴 수 없는 형식" : f.size > max ? `최대 ${fileSize(max)}를 넘음` : "";
  const only = r.files.filter((x) => x.supported).length === 1;
  return html`<label class="check"><input type="checkbox" name="file" value="${f.id}"${attr(why, "disabled")}${attr(!why && (f.primary || only), "checked")}><span>${f.name} <span class="hint">${fileSize(f.size)}${why && ` · ${why}`}</span></span></label>`;
};

function releaseBox(o: Page, v: ProgramView, r: RepoRelease, open: boolean) {
  const done = v.imported.get(r.id);
  const usable = r.files.some((f) => f.supported && f.size <= o.maxBytes);
  return html`<details class="entry"${attr(open && !done, "open")}><summary>${r.version} ${r.latest && badge("최신", "blue")} ${r.prerelease && badge("시험판", "amber")} ${done && badge("가져옴", "green")} <span class="hint">${kstDate(`${r.day}T00:00:00+09:00`)}</span></summary>
    ${done && html`<p class="hint"><a href="/admin/releases/${done}">포탈에 가져온 버전 보기</a></p>`}
    ${
      r.files.length
        ? html`<form method="post" action="/admin/downloads/repo">${csrf(o.session)}<input type="hidden" name="release" value="${r.id}">
      <fieldset class="files-pick"><legend class="label">가져올 파일</legend>${r.files.map((f) => fileRow(f, r, o.maxBytes))}</fieldset>
      ${usable && html`<label class="field"><span class="label">넣을 프로그램</span><select name="item" required><option value="">고르세요</option>${o.items.map((i) => html`<option value="${i.id}"${attr(i.id === v.target, "selected")}>${i.name}</option>`)}<option value="new">새 프로그램으로 추가 (비공개)</option></select></label><button class="btn primary">초안으로 가져오기</button>`}</form>`
        : html`<p class="hint">이 버전에는 파일이 없습니다.</p>`
    }</details>`;
}

export function repoPage(o: Page): View {
  return {
    title: "저장소에서 가져오기",
    admin: "/admin/downloads",
    body: html`<p class="crumb"><a href="/admin/downloads">다운로드</a></p><div class="admin-head"><h1>저장소에서 가져오기</h1></div>
      ${o.error && o.enabled && html`<p class="flash err" role="alert">${o.error}</p>`}
      ${!o.enabled && html`<p class="panel">아직 저장소와 연결되지 않았습니다. 포탈 서버의 <code>REPO_API_KEY</code>와 저장소 서버의 <code>PORTAL_API_KEY</code>에 같은 키를 넣어 주세요.</p>`}
      ${o.loaded && html`<p class="hint">고른 파일을 포탈에 복사하고 검증값을 대조해 초안으로 둡니다. 초안에서 검토와 공개를 마쳐야 방문자가 받을 수 있습니다. 파일이 크면 몇 분 걸릴 수 있습니다.</p>`}
      ${o.loaded && !o.programs.length && html`<p class="panel">저장소에 등록된 프로그램이 없습니다.</p>`}
      ${o.programs.map((v) => {
        const first = v.program.releases.find((r) => r.latest) ?? v.program.releases[0];
        return html`<section class="panel"><h2>${v.program.name}</h2>${v.program.description && html`<p class="hint">${v.program.description.slice(0, 200)}</p>`}
        ${first ? html`${releaseBox(o, v, first, true)}${v.program.releases.filter((r) => r !== first).map((r) => releaseBox(o, v, r, false))}` : html`<p class="hint">등록한 버전이 없습니다.</p>`}</section>`;
      })}`,
  };
}
