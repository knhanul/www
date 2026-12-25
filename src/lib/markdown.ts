// 본문은 마크다운만 받는다. HTML 은 글자로 이스케이프되고, 이미지는 포탈에 올린 것만 그린다.
import MarkdownIt from "markdown-it";
import { esc, raw, type Html } from "./html.ts";

const MEDIA = /^\/media\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

const md = new MarkdownIt({ html: false, linkify: true, breaks: true });
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });

// 문서의 h1 은 글 제목이다. 본문의 # 은 h2 로 낮춘다
for (const rule of ["heading_open", "heading_close"]) {
  md.renderer.rules[rule] = (tokens, i, opts, _env, self) => {
    const t = tokens[i]!;
    if (t.tag === "h1") t.tag = "h2";
    return self.renderToken(tokens, i, opts);
  };
}
md.renderer.rules.link_open = (tokens, i, opts, env, self) => {
  const t = tokens[i]!;
  // 회원 글의 링크는 검색 엔진에 추천하지 않는다
  if (/^https?:/i.test(String(t.attrGet("href")))) t.attrSet("rel", `${(env as { member?: boolean }).member ? "ugc nofollow " : ""}noopener noreferrer`);
  return self.renderToken(tokens, i, opts);
};
md.renderer.rules.image = (tokens, i) => {
  const t = tokens[i]!;
  const src = String(t.attrGet("src") ?? "");
  const alt = t.content;
  if (!MEDIA.test(src)) return `<span class="img-missing">표시할 수 없는 이미지${alt ? `: ${esc(alt)}` : ""}</span>`;
  return `<img src="${esc(src)}" alt="${esc(alt)}" loading="lazy" decoding="async">`;
};
md.renderer.rules.table_open = () => `<div class="table-scroll"><table>`;
md.renderer.rules.table_close = () => `</table></div>`;

export const renderMarkdown = (s: string, o: { member?: boolean } = {}): Html => raw(md.render(s, o));

function images(s: string): { src: string; alt: string }[] {
  const out: { src: string; alt: string }[] = [];
  for (const block of md.parse(s, {})) {
    for (const t of block.children ?? []) if (t.type === "image") out.push({ src: String(t.attrGet("src") ?? ""), alt: t.content });
  }
  return out;
}

/** 본문이 쓰는 포탈 이미지 ID */
export const mediaIds = (s: string): string[] => [...new Set(images(s).flatMap((i) => MEDIA.exec(i.src)?.[1] ?? []))];
/** 포탈에 없는 외부 이미지 주소 */
export const foreignImages = (s: string): string[] => images(s).map((i) => i.src).filter((src) => !MEDIA.test(src));

/** 목록·메타데이터용 짧은 글 */
export function excerpt(s: string, max = 140): string {
  let out = "";
  for (const block of md.parse(s, {})) {
    if (block.type !== "inline") continue;
    out += `${(block.children ?? []).map((t) => (t.type === "text" || t.type === "code_inline" ? t.content : t.type === "softbreak" ? " " : "")).join("")} `;
    if (out.length > max * 2) break;
  }
  out = out.replace(/\s+/g, " ").trim();
  return out.length > max ? `${out.slice(0, max).trimEnd()}…` : out;
}

/** 본문이 거는 링크 주소 */
export const linksOf = (s: string): string[] => [
  ...new Set(md.parse(s, {}).flatMap((b) => (b.children ?? []).filter((t) => t.type === "link_open").map((t) => String(t.attrGet("href") ?? "")))),
];

/** 코드를 뺀 글자. 문단마다 한 줄 */
export const plainText = (s: string): string =>
  md.parse(s, {}).filter((b) => b.type === "inline").map((b) => (b.children ?? []).map((t) => (t.type === "text" ? t.content : t.type === "softbreak" || t.type === "hardbreak" ? "\n" : "")).join("")).join("\n");

/** 본문에서 이 이미지를 뺀다 */
export const withoutImage = (s: string, id: string): string => s.replace(new RegExp(`!\\[(?:[^\\]\\\\]|\\\\.)*\\]\\(/media/${id}\\)`, "g"), "").replace(/\n{3,}/g, "\n\n").trim();
