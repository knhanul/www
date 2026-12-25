import type { Config } from "../config.ts";
import { can, isStaff, type Perm } from "../auth/permissions.ts";
import type { Session } from "../auth/sessions.ts";
import { html, raw, type Html } from "../lib/html.ts";

export interface View {
  title: string;
  body: Html;
  description?: string;
  /** 검색에 나올 대표 주소. 없으면 noindex */
  canonical?: string;
  ogImage?: string;
  article?: { publishedAt: Date; updatedAt: Date; author: string };
  /** 관리 화면이면 현재 메뉴 */
  admin?: string;
  /** 회원이 글이나 댓글을 쓰는 화면. 입력 폼의 모양과 편집기를 함께 읽는다 */
  forms?: boolean;
}
interface Env {
  cfg: Config;
  asset(p: string): string;
  session: Session | null;
  path: string;
}

export const TAGLINE = "직접 만든 도구와 써 본 이야기";
const DESCRIPTION = "누니가 직접 만든 도구와 실제로 써 본 경험을 글로 소개합니다.";
const NAV = [
  ["/stories", "이야기"],
  ["/series", "시리즈"],
  ["/services", "서비스"],
  ["/downloads", "다운로드"],
  ["/together", "함께하기"],
] as const;
export const ADMIN_NAV: [string, string, Perm][] = [
  ["/admin", "할 일", "write"],
  ["/admin/posts", "글", "write"],
  ["/admin/community", "회원 글", "review"],
  ["/admin/series", "시리즈·분류", "review"],
  ["/admin/home", "홈 화면", "review"],
  ["/admin/services", "서비스", "release"],
  ["/admin/downloads", "다운로드", "release"],
  ["/admin/moa", "모아 연결", "write"],
  ["/admin/users", "사용자", "system"],
  ["/admin/disk", "디스크 정리", "system"],
];

export const icon = {
  search: raw(`<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg>`),
  menu: raw(`<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>`),
};

export const csrf = (s: Session | null) => html`<input type="hidden" name="_csrf" value="${s?.csrf}">`;

function account(env: Env): Html {
  const s = env.session;
  if (!s) return html`<a class="login" href="/auth/nuni/login?next=${encodeURIComponent(env.path)}" rel="nofollow">로그인</a>`;
  return html`<details class="pop account"><summary>${s.nickname || "내 계정"}</summary><div class="pop-body">
    <a href="/me">내 계정</a>
    ${isStaff(s) && html`<a href="/admin">관리</a>`}
    <form method="post" action="/auth/logout">${csrf(s)}<button type="submit">로그아웃</button></form>
  </div></details>`;
}

export function layout(v: View, env: Env): Html {
  const origin = env.cfg.publicOrigin;
  const desc = v.description || DESCRIPTION;
  const title = v.canonical === "/" ? `누니 · ${TAGLINE}` : `${v.title} · 누니`;
  const isAdmin = v.admin !== undefined;
  // 로그인하지 않은 화면에는 쓸 수 있는 폼이 없다
  const hasForms = isAdmin || Boolean(v.forms && env.session);
  const links = NAV.map(([href, label]) => html`<a href="${href}"${raw(env.path.startsWith(href) ? ` aria-current="page"` : "")}>${label}</a>`);
  const jsonld = v.article && {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: v.title,
    description: desc,
    datePublished: v.article.publishedAt.toISOString(),
    dateModified: v.article.updatedAt.toISOString(),
    author: { "@type": "Person", name: v.article.author },
    ...(v.ogImage ? { image: origin + v.ogImage } : {}),
  };
  return html`<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
${
  v.canonical && !isAdmin
    ? html`<meta name="description" content="${desc}">
<link rel="canonical" href="${origin}${v.canonical}">
<meta property="og:site_name" content="누니"><meta property="og:locale" content="ko_KR">
<meta property="og:type" content="${v.article ? "article" : "website"}">
<meta property="og:title" content="${title}"><meta property="og:description" content="${desc}">
<meta property="og:url" content="${origin}${v.canonical}">
<meta property="og:image" content="${origin}${v.ogImage ?? "/assets/brand/og.png"}">
<meta name="twitter:card" content="summary_large_image">
<link rel="alternate" type="application/rss+xml" title="누니 이야기" href="/rss.xml">`
    : html`<meta name="robots" content="noindex">`
}
<meta name="theme-color" content="#ffffff">
<link rel="icon" href="${env.asset("brand/favicon.ico")}" sizes="any"><link rel="icon" href="${env.asset("brand/nuni_icon.svg")}" type="image/svg+xml">
<link rel="apple-touch-icon" href="${env.asset("brand/apple-touch-icon.png")}">
<link rel="stylesheet" href="/assets/fonts/pretendardvariable-dynamic-subset.css">
<link rel="stylesheet" href="${env.asset("site.css")}">
${hasForms && html`<link rel="stylesheet" href="${env.asset("forms.css")}"><meta name="csrf" content="${env.session?.csrf}" data-images="${isAdmin ? "/admin/images" : "/together/images"}"><script src="${env.asset("editor.js")}" defer></script>`}
${isAdmin && html`<link rel="stylesheet" href="${env.asset("admin.css")}"><script src="${env.asset("admin.js")}" defer></script>`}
<script src="${env.asset("site.js")}" defer></script>
${jsonld && raw(`<script type="application/ld+json">${JSON.stringify(jsonld).replace(/</g, "\\u003c")}</script>`)}
</head><body${raw(hasForms ? ` class="has-forms${isAdmin ? " is-admin" : ""}"` : "")}>
<a class="skip" href="#main">본문 바로가기</a>
<header class="top"><div class="wrap top-in">
  <a class="logo" href="/"><img src="${env.asset("brand/nuni_logo.svg")}" alt="누니 홈" width="81" height="36"></a>
  <nav class="nav" aria-label="주요 메뉴">${links}</nav>
  <div class="top-right"><a class="icon-link" href="/search" aria-label="검색">${icon.search}</a>${account(env)}
    <details class="pop menu"><summary aria-label="메뉴">${icon.menu}</summary><nav class="pop-body" aria-label="모바일 메뉴">${links}</nav></details>
  </div>
</div></header>
${
  isAdmin
    ? html`<div class="wrap admin"><nav class="admin-nav" aria-label="관리 메뉴">${ADMIN_NAV.filter(([, , p]) => can(env.session, p)).map(
        ([href, label]) => html`<a href="${href}"${raw(v.admin === href ? ` aria-current="page"` : "")}>${label}</a>`,
      )}</nav><main id="main">${v.body}</main></div>`
    : html`<main id="main">${v.body}</main>`
}
<footer class="foot"><div class="wrap foot-in">
  <img src="${env.asset("brand/nuni_ko_logo.svg")}" alt="누니" width="71" height="40">
  <p>${TAGLINE}</p>
  <nav aria-label="바닥글"><a href="/about">누니 소개</a><a href="/rss.xml">RSS</a><a href="https://github.com/knhanul" rel="noopener">GitHub</a></nav>
</div></footer>
</body></html>`;
}

