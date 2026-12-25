import { itemPath, KIND, MAX_HIGHLIGHTS, type Highlight, type Kind, type Release, type ShowcaseEntry } from "../content/catalog.ts";
import type { Weather } from "../content/weather.ts";
import type { BlockKey, HomeData } from "../content/home.ts";
import { KINDS, type ContributionKind } from "../content/community.ts";
import { PAGE_SIZE } from "../content/posts.ts";
import type { Row } from "../db.ts";
import { html, type Html } from "../lib/html.ts";
import { excerpt, renderMarkdown } from "../lib/markdown.ts";
import { fileKind, isPrerelease } from "../lib/release-name.ts";
import { fileSize, kst, kstDate } from "../lib/text.ts";
import { TAGLINE, type View } from "./layout.ts";
import { scene, sceneOf, weatherScene } from "./scenes.ts";

export const postPath = (p: Row): string => `/stories/${encodeURIComponent(p.slug)}`;
const summaryOf = (p: Row, max?: number): string => p.summary || excerpt(p.body, max);
export const wrap = (body: Html, cls = "") => html`<div class="wrap page ${cls}">${body}</div>`;
export const head = (title: string, lead = "") => html`<header class="page-head"><h1>${title}</h1>${lead && html`<p>${lead}</p>`}</header>`;
export const empty = (text: string) => html`<p class="empty">${text}</p>`;
export const time = (d: Date) => html`<time datetime="${new Date(d).toISOString()}">${kstDate(d)}</time>`;

export function messagePage(title: string, text: string, action?: { href: string; label: string }): View {
  return { title, body: wrap(html`<div class="message"><h1>${title}</h1><p>${text}</p>${action && html`<a class="btn primary" href="${action.href}">${action.label}</a>`}</div>`) };
}

const cover = (p: Row, eager = false) =>
  p.cover_id && html`<img class="cover" src="/media/${p.cover_id}" alt="" width="${p.cover_w}" height="${p.cover_h}" ${eager ? html`fetchpriority="high"` : html`loading="lazy"`}>`;
const meta = (p: Row) => html`<p class="meta">${p.category && html`<span class="cat">${p.category}</span>`}${p.published_at && time(p.published_at)}</p>`;

/** 글 목록의 한 줄 */
const storyRow = (p: Row) => html`<li><a class="story${p.cover_id ? "" : " no-cover"}" href="${postPath(p)}">
  <div><h3>${p.title}</h3><p class="sum">${summaryOf(p)}</p>${meta(p)}</div>${cover(p)}</a></li>`;
const storyList = (posts: Row[]) => html`<ul class="stories">${posts.map(storyRow)}</ul>`;

export const contributionPath = (c: Row): string => `/together/${c.id}`;
/** 공개된 회원 글 목록 */
export const contributionList = (list: Row[]) => html`<ul class="contribs">${list.map((c) => html`<li><a href="${contributionPath(c)}"><h3>${c.title}</h3><p class="sum">${excerpt(c.body)}</p>
  <p class="meta"><span class="cat">${KINDS[c.kind as ContributionKind].label}</span>${c.item_public && html`<span>${c.item_name}</span>`}<span>${c.author}</span>${time(c.published_at)}${c.answer && html`<span>답변 있음</span>`}${c.comments > 0 && html`<span>댓글 ${c.comments}</span>`}</p></a></li>`)}</ul>`;

export const itemIcon = (i: Row, size = 48): Html => {
  const src = i.icon_id ? `/media/${i.icon_id}` : i.icon_path || "/assets/brand/nuni_icon.svg";
  return html`<img class="item-icon" src="${src}" alt="" width="${size}" height="${size}" loading="lazy">`;
};
const itemRow = (i: Row) => html`<li><a class="item" href="${itemPath(i)}">${itemIcon(i)}<div><h3>${i.name}</h3><p>${i.tagline}</p>
  ${i.release_version && html`<p class="meta">버전 ${i.release_version} · ${i.os}</p>`}</div></a></li>`;
const degree = (n: number) => `${n.toFixed(1).replace("-", "−")}°`;
/** 지금 날씨 요약. 관측과 예보를 섞지 않고, 기준 시각과 출처를 함께 적는다 */
function weatherTile(i: Row, w: Weather, cls: string): Html {
  const range = w.min !== null && w.max !== null && w.max > w.min ? { min: w.min, max: w.max } : null;
  // 예보 범위를 벗어난 관측도 막대 안에 둔다
  const at = range && Math.round(Math.min(1, Math.max(0, (w.temp - range.min) / (range.max - range.min))) * 20) * 5;
  return html`<li class="tile now ${cls}"><a href="${itemPath(i)}"><p class="label">${w.station}${w.rain && html` · ${w.rain}`}</p>
    <p class="temp">${degree(w.temp)}</p>
    <p class="diff">${w.diff !== null && (Math.abs(w.diff) < 0.05 ? "최근 10년 이맘때 평균과 같습니다." : `최근 10년 이맘때 평균보다 ${Math.abs(w.diff).toFixed(1)}° ${w.diff > 0 ? "높습니다" : "낮습니다"}.`)}</p>
    ${(w.max !== null || w.min !== null) && html`<div class="fcst">${range && html`<svg viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect y="2" width="100" height="4" rx="2"/><rect class="dot" x="${Math.min(96, Math.max(0, at! - 2))}" width="4" height="8" rx="2"/></svg>`}<span class="sr">오늘 예보 </span>${w.min !== null && html`<span>최저 ${degree(w.min)}</span>`}${w.max !== null && html`<span>최고 ${degree(w.max)}</span>`}</div>`}
    <p class="src">${kst(w.at).slice(11)} 관측, 기상청 초단기실황·단기예보</p></a></li>`;
}

/** 서비스 하나를 그림과 대표 콘텐츠 하나로 보여 준다 */
function serviceTile(i: Row, h: Highlight | undefined, name: string | null, cls: string, big = false): Html {
  return html`<li class="tile ${name ? "pic" : "plain"} ${cls}"><a href="${h ? h.href : itemPath(i)}">${name ? scene(name, big) : itemIcon(i, 44)}
    <div class="cap"><p class="label">${i.name}</p><h3>${h ? h.title : i.tagline}</h3>${h?.text && html`<p class="txt">${h.text}</p>`}${h?.note && html`<p class="src">${h.note}</p>`}</div></a></li>`;
}

/** 빈칸이 남지 않게 마지막 줄의 타일을 넓힌다. 앞의 숫자는 PC(4칸), 뒤는 모바일(2칸) */
function spans(n: number, beside: number): string[] {
  const wide = (k: number, count: number) => (count === 1 ? 4 : count === 2 || (count === 3 && k === 0) ? 2 : 1);
  return Array.from({ length: n }, (_, k) => {
    const m = n % 2 === 1 && k === 0 ? " m2" : "";
    if (k < beside) return (n >= 4 ? "" : n === 1 ? "s2 tall" : n === 2 || k === 0 ? "s2" : "") + m;
    const rest = n - beside;
    const last = rest % 4 || 4;
    const inLast = k - beside - (rest - last);
    return (inLast >= 0 && last < 4 ? `s${wide(inLast, last)}` : "") + m;
  });
}

/** 홈 첫 화면의 타일 보드. 큰 타일은 날씨이고, 그 옆과 아래에 나머지 서비스가 온다 */
function board(d: HomeData): Html {
  const top = new Map(d.showcase.map((e) => [e.item.id, e.highlights[0]]));
  const items = [...d.today, ...d.showcase.map((e) => e.item).filter((i) => !d.today.some((x) => x.id === i.id))];
  const hero = items.find((i) => i.seed_key === "service:weather");
  const small = items.filter((i) => i !== hero);
  const n = small.length + (hero && d.weather ? 1 : 0);
  const cls = spans(n, hero ? Math.min(4, n) : 0);
  return html`<section class="board-wrap"><header class="sr"><h2>오늘의 날씨와 시장</h2></header><ul class="board">
    ${hero && serviceTile(hero, top.get(hero.id), weatherScene(d.weather), n ? "big" : "big full", true)}
    ${hero && d.weather && weatherTile(hero, d.weather, cls.shift()!)}
    ${small.map((i, k) => serviceTile(i, top.get(i.id), sceneOf(i), cls[k]!))}</ul></section>`;
}
const itemList = (items: Row[]) => html`<ul class="items">${items.map(itemRow)}</ul>`;
/** 그림이 있는 큰 카드. 서비스와 다운로드 목록에 쓴다 */
const itemCards = (items: Row[]) => html`<ul class="cards">${items.map((i) => {
  const name = sceneOf(i);
  return html`<li><a class="card" href="${itemPath(i)}"><div class="ph">${name ? scene(name) : itemIcon(i, 88)}</div><div class="card-text">${name && itemIcon(i, 44)}<div><h2>${i.name}</h2><p>${i.tagline}</p>${i.release_version && html`<p class="meta">버전 ${i.release_version} · ${i.os}</p>`}</div></div></a></li>`;
})}</ul>`;

const section = (title: string, more: string, body: Html) =>
  html`<section class="block"><header class="block-head"><h2>${title}</h2>${more && html`<a href="${more}">모두 보기</a>`}</header>${body}</section>`;

/** 서비스에서 온 콘텐츠. 누르면 그 서비스가 열린다 */
const highlightList = (list: Highlight[]) => html`<ul class="highlights">${list.map(
  (h) => html`<li><a href="${h.href}"><h4>${h.title}</h4>${h.text && html`<p>${h.text}</p>`}${h.note && html`<p class="meta">${h.note}</p>`}</a></li>`,
)}</ul>`;
const showcaseList = (entries: ShowcaseEntry[]) => html`<div class="showcase">${entries.map(
  ({ item: i, highlights }) => html`<article${highlights.length > MAX_HIGHLIGHTS && html` class="wide"`}><header>${itemIcon(i, 40)}<div><h3><a href="${itemPath(i)}">${i.name}</a></h3><p class="meta">${i.access_note || i.tagline}</p></div></header>${highlightList(highlights)}${highlights.length > MAX_HIGHLIGHTS && html`<a class="more" href="${itemPath(i)}">${i.name} 콘텐츠 모두 보기</a>`}</article>`,
)}</div>`;

// ---------- 홈 ----------
export function homePage(d: HomeData): View {
  const [main, ...subs] = d.featured;
  // 보드에 이미 나온 첫 콘텐츠는 아래 목록에서 뺀다
  const boardOn = d.today.length > 0;
  const more = boardOn ? d.showcase.map((e) => ({ ...e, highlights: e.highlights.slice(1) })).filter((e) => e.highlights.length > 0) : d.showcase;
  // 자료가 없는 블록은 접는다
  const blocks: Record<BlockKey, Html | false | undefined> = {
    showcase: more.length > 0 && section("서비스에서 만나는 이야기", "/services", showcaseList(more)),
    featured:
      main &&
      html`<section class="lead${main.cover_id ? "" : " no-cover"}${subs.length ? "" : " alone"}" aria-label="추천 글">
        <a class="lead-main" href="${postPath(main)}">${cover(main, true)}<div><h2>${main.title}</h2><p class="sum">${summaryOf(main)}</p>${meta(main)}</div></a>
        ${subs.length > 0 && html`<ul class="lead-subs">${subs.map((p) => html`<li><a href="${postPath(p)}">${cover(p)}<div><h3>${p.title}</h3>${!p.cover_id && html`<p class="sum">${summaryOf(p, 80)}</p>`}${meta(p)}</div></a></li>`)}</ul>`}
      </section>`,
    latest: d.latest.length > 0 && section("최신 이야기", "/stories", storyList(d.latest)),
    today: boardOn && board(d),
    series:
      d.series.length > 0 &&
      section("연재 시리즈", "/series", html`<div class="series-grid">${d.series.map(
        (s) => html`<article><h3><a href="/series/${encodeURIComponent(s.slug)}">${s.title}</a></h3><p class="meta">${s.n}편</p>
          <ol>${s.posts.map((p) => html`<li><a href="${postPath(p)}">${p.title}</a></li>`)}</ol></article>`,
      )}</div>`),
    services: d.services.length > 0 && section("서비스", "/services", itemList(d.services)),
    downloads: d.downloads.length > 0 && section("다운로드", "/downloads", itemList(d.downloads)),
    community: d.community.length > 0 && section("회원이 보내온 글", "/together?kind=story", contributionList(d.community)),
  };
  const shown = d.order.map((k) => blocks[k]).filter(Boolean);
  return {
    title: "누니",
    canonical: "/",
    body: html`<div class="wrap home"><h1 class="sr">누니 · ${TAGLINE}</h1>${shown.length ? shown : empty("곧 첫 이야기를 올리겠습니다.")}</div>`,
  };
}

// ---------- 이야기 ----------
export function pager(base: string, params: Record<string, string>, page: number, total: number): Html | false {
  const pages = Math.ceil(total / PAGE_SIZE);
  if (pages <= 1) return false;
  const link = (n: number) => `${base}?${new URLSearchParams({ ...params, page: String(n) })}`;
  return html`<nav class="pager" aria-label="페이지">${page > 1 ? html`<a rel="prev" href="${link(page - 1)}">이전</a>` : html`<span></span>`}
    <span>${page} / ${pages}</span>${page < pages ? html`<a rel="next" href="${link(page + 1)}">다음</a>` : html`<span></span>`}</nav>`;
}

export function storiesPage(o: { posts: Row[]; total: number; page: number; categories: Row[]; category?: Row; tag?: string; showcase: ShowcaseEntry[] }): View {
  const params: Record<string, string> = { ...(o.category ? { category: o.category.slug } : {}), ...(o.tag ? { tag: o.tag } : {}) };
  const title = o.tag ? `#${o.tag}` : (o.category?.name ?? "이야기");
  const qs = new URLSearchParams({ ...params, ...(o.page > 1 ? { page: String(o.page) } : {}) }).toString();
  return {
    title,
    canonical: `/stories${qs ? `?${qs}` : ""}`,
    body: wrap(html`${head(title)}
      <nav class="chips" aria-label="분류"><a href="/stories"${!o.category && !o.tag && html` aria-current="page"`}>전체</a>${o.categories.map(
        (c) => html`<a href="/stories?category=${encodeURIComponent(c.slug)}"${c.id === o.category?.id && html` aria-current="page"`}>${c.name}</a>`,
      )}</nav>
      ${o.posts.length > 0 && storyList(o.posts)}${o.showcase.length > 0 && section("서비스에서 만나는 이야기", "/services", showcaseList(o.showcase))}
      ${!o.posts.length && !o.showcase.length && empty("아직 올린 글이 없습니다.")}${pager("/stories", params, o.page, o.total)}`),
  };
}

export function searchPage(o: { q: string; posts: Row[]; items: Row[]; members: Row[]; total: number; page: number }): View {
  const found = o.posts.length + o.items.length + o.members.length > 0;
  return {
    title: o.q ? `‘${o.q}’ 검색` : "검색",
    body: wrap(html`${head("검색")}
      <form class="search" action="/search" role="search"><input type="search" name="q" value="${o.q}" aria-label="검색어" placeholder="글, 서비스, 프로그램" maxlength="100" ${!o.q && html`autofocus`}><button class="btn primary">검색</button></form>
      ${o.q && !found && empty(`‘${o.q}’에 맞는 결과가 없습니다. 다른 낱말로 찾아보세요.`)}
      ${o.items.length > 0 && html`<section class="block"><h2>서비스와 다운로드</h2>${itemList(o.items)}</section>`}
      ${o.posts.length > 0 && html`<section class="block"><h2>이야기 ${o.total}</h2>${storyList(o.posts)}</section>`}
      ${o.members.length > 0 && html`<section class="block"><h2>회원이 쓴 글</h2>${contributionList(o.members)}</section>`}
      ${pager("/search", { q: o.q }, o.page, o.total)}`),
  };
}

export function storyPage(o: { post: Row; items: Row[]; files: Row[]; series: Row | null; seriesPosts: Row[]; next: Row | null; preview?: Html; comments?: Html }): View {
  const p = o.post;
  const at = o.seriesPosts.findIndex((x) => x.id === p.id);
  const prevPart = at > 0 ? o.seriesPosts[at - 1] : undefined;
  const nextPart = at >= 0 ? o.seriesPosts[at + 1] : undefined;
  const published = p.published_at ?? new Date();
  return {
    title: p.title,
    description: summaryOf(p, 150),
    canonical: o.preview ? undefined : postPath(p),
    ogImage: p.cover_id ? `/media/${p.cover_id}/og.jpg` : undefined,
    article: o.preview ? undefined : { publishedAt: published, updatedAt: p.updated_at, author: p.author_name },
    body: html`${o.preview}<article class="wrap article">
      <header>${p.category && html`<a class="cat" href="/stories?category=${encodeURIComponent(p.category_slug)}">${p.category}</a>`}
        <h1>${p.title}</h1><p class="meta"><span>${p.author_name}</span>${time(published)}</p></header>
      ${cover(p, true)}
      ${
        o.series &&
        o.seriesPosts.length > 0 &&
        html`<details class="toc"><summary><span>${o.series.title}</span> ${at >= 0 && html`<span class="meta">${at + 1} / ${o.seriesPosts.length}편</span>`}</summary>
        <ol>${o.seriesPosts.map((x) => html`<li>${x.id === p.id ? html`<strong aria-current="page">${x.title}</strong>` : html`<a href="${postPath(x)}">${x.title}</a>`}</li>`)}</ol></details>`
      }
      <div class="prose">${renderMarkdown(p.body)}</div>
      ${o.files.length > 0 && html`<section class="attached"><h2>첨부파일</h2><ul>${o.files.map((f) => html`<li><a href="/files/${f.id}" rel="nofollow">${f.filename}</a> <span class="meta">${fileSize(f.size)}</span></li>`)}</ul></section>`}
      ${p.tags.length > 0 && html`<p class="tags">${p.tags.map((t: string) => html`<a href="/stories?tag=${encodeURIComponent(t)}">#${t}</a>`)}</p>`}
      ${o.items.length > 0 && html`<section class="related"><h2>이 글에 나온 서비스와 프로그램</h2>${itemList(o.items)}</section>`}
      ${
        prevPart || nextPart
          ? html`<nav class="around" aria-label="시리즈 이동">${prevPart ? html`<a rel="prev" href="${postPath(prevPart)}"><small>이전 편</small>${prevPart.title}</a>` : html`<span></span>`}${nextPart && html`<a rel="next" href="${postPath(nextPart)}"><small>다음 편</small>${nextPart.title}</a>`}</nav>`
          : o.next && html`<nav class="around" aria-label="다음 글"><span></span><a href="${postPath(o.next)}"><small>다음 글</small>${o.next.title}</a></nav>`
      }
      ${o.comments}
    </article>`,
  };
}

export function seriesListPage(series: Row[]): View {
  return {
    title: "시리즈",
    canonical: "/series",
    body: wrap(html`${head("시리즈", "한 주제를 여러 편으로 이어 쓴 글입니다.")}
      ${series.length ? html`<ul class="series-list">${series.map((s) => html`<li><a href="/series/${encodeURIComponent(s.slug)}"><h2>${s.title}</h2><p class="sum">${s.description}</p><p class="meta">${s.n}편 · 최근 글 ${time(s.last_at)}</p></a></li>`)}</ul>` : empty("아직 연재하는 시리즈가 없습니다.")}`),
  };
}

export function seriesPage(s: Row, posts: Row[]): View {
  return {
    title: s.title,
    description: s.description,
    canonical: `/series/${encodeURIComponent(s.slug)}`,
    body: wrap(html`${head(s.title, s.description)}<ol class="parts">${posts.map((p) => html`<li><a href="${postPath(p)}"><h2>${p.title}</h2>${time(p.published_at)}</a></li>`)}</ol>`),
  };
}

// ---------- 서비스·다운로드 ----------
export function itemsPage(kind: Kind, items: Row[]): View {
  const lead = kind === "service" ? "누니가 직접 만들어 운영하는 웹 서비스입니다." : "내 컴퓨터에 설치해서 쓰는 프로그램입니다.";
  return { title: KIND[kind].label, canonical: KIND[kind].path, body: wrap(html`${head(KIND[kind].label, lead)}${items.length ? itemCards(items) : empty("준비 중입니다.")}`) };
}

function installGuide(i: Row): Html | false {
  if (i.pwa_support !== "yes") return false;
  const url = i.install_url || i.public_url;
  return html`<section id="install"><h2>앱처럼 설치하기</h2>
    <p>설치는 ${i.name} 화면에서 합니다. 먼저 <a href="${url}">${i.name}</a>를 연 다음 아래 순서를 따라 하세요. 설치하지 않아도 브라우저에서 그대로 쓸 수 있습니다.</p>
    <div class="guide"><div><h3>Android</h3><ol><li>Chrome으로 서비스를 엽니다.</li><li>오른쪽 위 메뉴(⋮)를 누릅니다.</li><li><b>홈 화면에 추가</b> 또는 <b>앱 설치</b>를 누릅니다.</li></ol></div>
    <div><h3>iPhone</h3><ol><li>Safari로 서비스를 엽니다.</li><li><b>공유</b> 버튼을 누릅니다.</li><li><b>홈 화면에 추가</b>를 누릅니다.</li><li><b>웹 앱으로 열기</b>를 켜고 <b>추가</b>를 누릅니다.</li></ol></div></div></section>`;
}

/** 대표 파일을 버튼으로, 나머지는 종류와 함께 목록으로 보여 준다 */
const releaseFiles = (r: Release) => html`<ul class="files">${r.files.map(
  (f, n) => html`<li>${n === 0 ? html`<a class="btn primary" href="/downloads/file/${f.id}" rel="nofollow">${f.filename} 받기</a>` : html`<a class="file-link" href="/downloads/file/${f.id}" rel="nofollow">${f.filename}</a>`}<p class="meta">${fileKind(f.filename).label} · ${fileSize(f.size)}</p>
    <details><summary>파일 검증값(SHA-256)</summary><code>${f.sha256}</code></details></li>`,
)}</ul>`;

export function itemPage(o: { item: Row; shots: Row[]; posts: Row[]; releases: Release[]; highlights: Highlight[]; preview?: Html; loginOn?: boolean }): View {
  const i = o.item;
  const service = i.kind === "service";
  const current = o.releases.find((r) => r.id === i.current_release_id);
  const older = o.releases.filter((r) => r !== current);
  const facts: [string, unknown][] = service
    ? [
        ["모바일", { yes: "지원", no: "PC 화면 권장", unknown: null }[i.mobile_support as "yes"]],
        ["앱 설치", i.pwa_support === "yes" && html`<a href="#install">설치 안내</a>`],
        ["이용 안내", i.access_note],
      ]
    : [
        ["운영체제", i.os],
        ["버전", current?.version],
        ["배포일", current && kstDate(`${current.released_on}T00:00:00+09:00`)],
        ["이용 안내", i.access_note],
      ];
  return {
    title: i.name,
    description: i.tagline,
    canonical: o.preview ? undefined : itemPath(i),
    body: html`${o.preview}<div class="wrap page item-page">${sceneOf(i) && html`<div class="banner">${scene(sceneOf(i)!, true)}</div>`}
      <header class="item-head">${itemIcon(i, 80)}<div><h1>${i.name}</h1><p>${i.tagline}</p>
        ${service && i.public_url && html`<a class="btn primary" href="${i.public_url}">바로 열기</a>`}</div></header>
      ${facts.some(([, v]) => v) && html`<dl class="facts">${facts.filter(([, v]) => v).map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>`}
      ${!service && html`<section id="get"><h2>다운로드</h2>${current ? releaseFiles(current) : html`<p class="notice">지금 받을 수 있는 설치 파일이 없습니다. 준비되면 이 자리에 올립니다.</p>`}</section>`}
      ${o.shots.length > 0 && html`<div class="shots">${o.shots.map((s) => html`<img src="/media/${s.id}" alt="${s.alt}" width="${s.width}" height="${s.height}" loading="lazy">`)}</div>`}
      ${i.description && html`<div class="prose">${renderMarkdown(i.description)}</div>`}
      ${o.highlights.length > 0 && html`<section><h2>대표 콘텐츠</h2>${highlightList(o.highlights)}</section>`}
      ${service && installGuide(i)}
      ${i.install_guide && html`<section><h2>설치 방법</h2><div class="prose">${renderMarkdown(i.install_guide)}</div></section>`}
      ${current?.changelog && html`<section><h2>${current.version}에서 달라진 점</h2><div class="prose">${renderMarkdown(current.changelog)}</div></section>`}
      ${older.length > 0 && html`<section><h2>다른 버전</h2>${older.map((r) => html`<details class="older"><summary>${r.version}${isPrerelease(r.version) && " (시험판)"} <span class="meta">${kstDate(`${r.released_on}T00:00:00+09:00`)}</span></summary>${r.changelog && html`<div class="prose">${renderMarkdown(r.changelog)}</div>`}${releaseFiles(r)}</details>`)}</section>`}
      ${i.terms && html`<section><h2>사용 조건</h2><div class="prose">${renderMarkdown(i.terms)}</div></section>`}
      ${o.posts.length > 0 && html`<section><h2>관련 이야기</h2>${storyList(o.posts)}</section>`}
      ${(o.loginOn || i.contact_url) && html`<p class="contact">${o.loginOn && html`<a href="/together/new?kind=question&amp;item=${encodeURIComponent(i.slug)}" rel="nofollow">질문하기</a><a href="/together/new?kind=bug&amp;item=${encodeURIComponent(i.slug)}" rel="nofollow">오류 알리기</a>`}${i.contact_url && html`<a href="${i.contact_url}" rel="noopener">문의하기</a>`}</p>`}
    </div>`,
  };
}

// ---------- 그 밖의 화면 ----------
export function aboutPage(): View {
  return {
    title: "누니 소개",
    canonical: "/about",
    body: wrap(html`${head("누니 소개")}<div class="prose">
      <p>누니는 필요한 도구를 직접 만들고, 만들면서 겪은 일과 쓰는 방법을 글로 남기는 개인 포탈입니다.</p>
      <p><a href="/stories">이야기</a>에서 글을 읽고, <a href="/services">서비스</a>는 브라우저에서 바로 열고, <a href="/downloads">다운로드</a>에서 Windows 프로그램을 살펴볼 수 있습니다.</p>
      <h2 id="contact">문의</h2><p>질문, 오류, 개선 의견은 <a href="/together">함께하기</a>에 남겨 주세요. 공개하고 싶지 않은 내용은 운영자에게만 보낼 수 있습니다.</p></div>`),
  };
}
