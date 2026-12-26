import type { FastifyInstance } from "fastify";
import type { Ctx } from "../app.ts";
import { getItem, highlightsOf, itemPath, KIND, publicItems, releasesOf, searchItems, shotsOf, showcase, type Kind } from "../content/catalog.ts";
import { filesOf } from "../content/files.ts";
import { commentsOn, searchContributions } from "../content/community.ts";
import { homeConfig, homeData } from "../content/home.ts";
import { getPost, itemsOfPost, latestPublic, listPublic, movedTo, nextToRead, postsOfItem, publicSeries, PUBLIC, seriesPosts } from "../content/posts.ts";
import { one, rows, type Row } from "../db.ts";
import { openTools } from "../tools/index.ts";
import { esc, type Html } from "../lib/html.ts";
import { excerpt } from "../lib/markdown.ts";
import { commentsSection } from "../views/community.ts";
import * as V from "../views/public.ts";

const text = (v: unknown, max = 100): string => (typeof v === "string" ? v.replace(/\0/g, "").trim().slice(0, max) : "");
const pageNo = (v: unknown): number => Math.min(Math.max(Number.parseInt(String(v), 10) || 1, 1), 1000);

export function publicRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, cfg } = ctx;

  app.get("/", async (req, reply) => ctx.page(req, reply, V.homePage(await homeData(pool, ctx.weather))));

  app.get("/stories", async (req, reply) => {
    const q = req.query as Record<string, unknown>;
    const all = await rows(pool, `SELECT c.*, EXISTS (SELECT 1 FROM posts p WHERE p.category_id = c.id AND ${PUBLIC}) AS used FROM categories c ORDER BY sort, id`);
    const wanted = text(q.category);
    const category = all.find((c) => c.slug === wanted);
    if (wanted && !category) return ctx.notFound(req, reply);
    const tag = text(q.tag, 30) || undefined;
    const page = pageNo(q.page);
    // 거르지 않은 첫 쪽에는 서비스의 콘텐츠도 함께 보여 준다
    const entries = !category && !tag && page === 1 ? await showcase(await publicItems(pool, "service"), ctx.weather, (await homeConfig(pool)).station) : [];
    return ctx.page(req, reply, V.storiesPage({ ...(await listPublic(pool, { category: category?.slug, tag, page })), showcase: entries, page, categories: all.filter((c) => c.used), category, tag }));
  });

  app.get<{ Params: { slug: string } }>("/stories/:slug", async (req, reply) => {
    const post = await getPost(pool, "slug", req.params.slug.normalize("NFC"));
    if (!post?.is_public) {
      const to = await movedTo(pool, req.params.slug.normalize("NFC"));
      return to ? reply.redirect(V.postPath({ slug: to }), 301) : ctx.notFound(req, reply);
    }
    const comments = commentsSection({
      session: req.session, kind: "post", id: post.id, path: V.postPath(post), open: post.allow_comments, loginOn: Boolean(cfg.oidc),
      list: await commentsOn(pool, "post", post.id, req.session?.userId ?? null),
    });
    return ctx.page(req, reply, { ...(await storyView(ctx, post, undefined, comments)), forms: true });
  });

  app.get("/series", async (req, reply) => ctx.page(req, reply, V.seriesListPage(await publicSeries(pool))));
  app.get<{ Params: { slug: string } }>("/series/:slug", async (req, reply) => {
    const s = await one(pool, `SELECT * FROM series WHERE slug = $1 AND is_public`, [req.params.slug.normalize("NFC")]);
    const posts = s ? await seriesPosts(pool, s.id) : [];
    return s && posts.length ? ctx.page(req, reply, V.seriesPage(s, posts)) : ctx.notFound(req, reply);
  });

  app.get("/search", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const query = req.query as Record<string, unknown>;
    const q = text(query.q);
    const page = pageNo(query.page);
    const [list, items, members] = q ? await Promise.all([listPublic(pool, { q, page }), page === 1 ? searchItems(pool, q) : [], page === 1 ? searchContributions(pool, q) : []]) : [{ posts: [], total: 0 }, [], []];
    return ctx.page(req, reply, V.searchPage({ q, page, ...list, items, members }));
  });

  for (const kind of ["service", "download"] as Kind[]) {
    app.get(KIND[kind].path, async (req, reply) => ctx.page(req, reply, V.itemsPage(kind, await publicItems(pool, kind))));
    app.get<{ Params: { slug: string } }>(`${KIND[kind].path}/:slug`, async (req, reply) => {
      const item = await getItem(pool, kind, req.params.slug.normalize("NFC"));
      if (item?.status !== "published") return ctx.notFound(req, reply);
      const [shots, posts, releases, highlights] = await Promise.all([shotsOf(pool, item.id), postsOfItem(pool, item.id), releasesOf(pool, item.id, true), homeConfig(pool).then((c) => highlightsOf(item, ctx.weather, c.station))]);
      return ctx.page(req, reply, V.itemPage({ item, shots, posts, releases, highlights, loginOn: Boolean(cfg.oidc) }));
    });
  }

  app.get("/about", async (req, reply) => ctx.page(req, reply, V.aboutPage()));

  // 예전 홈페이지 주소
  const LEGACY: Record<string, [Kind, string]> = { nuniplayer: ["download", "nunu-player"], studio: ["download", "nuni-studio"], nunidesk: ["download", "pdf-compare"], weather: ["service", "weather"] };
  app.get("/products", async (_req, reply) => reply.redirect("/downloads", 301));
  app.get<{ Params: { slug: string } }>("/products/:slug", async (req, reply) => {
    const to = Object.hasOwn(LEGACY, req.params.slug) ? LEGACY[req.params.slug] : undefined;
    const item = to && (await getItem(pool, ...to));
    // 소개가 아직 공개되지 않았을 수 있으므로 임시 이동(302)으로 둔다
    return reply.redirect(item?.status === "published" ? itemPath(item) : "/downloads", 302);
  });
  app.get("/news", async (_req, reply) => reply.redirect("/stories", 301));
  app.get("/favicon.ico", async (_req, reply) => reply.header("cache-control", "public, max-age=2592000").sendFile("brand/favicon.ico"));

  app.get("/robots.txt", async (_req, reply) =>
    reply.type("text/plain; charset=utf-8").send(`User-agent: *\nDisallow: /admin\nDisallow: /auth/\nDisallow: /me\nDisallow: /report\nDisallow: /together/new\nDisallow: /search\nDisallow: /downloads/file/\nDisallow: /files/\n\nSitemap: ${cfg.publicOrigin}/sitemap.xml\n`),
  );

  app.get("/sitemap.xml", async (_req, reply) => {
    const [posts, series, services, downloads, members, tools] = await Promise.all([
      rows(pool, `SELECT slug, updated_at FROM posts p WHERE ${PUBLIC} ORDER BY published_at DESC LIMIT 40000`),
      publicSeries(pool),
      publicItems(pool, "service"),
      publicItems(pool, "download"),
      rows(pool, `SELECT id, updated_at FROM contributions WHERE state = 'public' ORDER BY published_at DESC LIMIT 9000`),
      openTools(pool),
    ]);
    const url = (p: string, at?: Date) => `<url><loc>${esc(cfg.publicOrigin + p)}</loc>${at ? `<lastmod>${at.toISOString()}</lastmod>` : ""}</url>`;
    const urls = [
      ...["/", "/stories", "/series", "/services", "/downloads", "/tools", "/together", "/about"].map((p) => url(p)),
      ...tools.map((t) => url(`/tools/${t.slug}`)),
      ...posts.map((p) => url(V.postPath(p), p.updated_at)),
      ...series.map((s) => url(`/series/${encodeURIComponent(s.slug)}`)),
      ...[...services, ...downloads].map((i) => url(itemPath(i), i.updated_at)),
      ...members.map((c) => url(V.contributionPath(c), c.updated_at)),
    ];
    return reply.type("application/xml; charset=utf-8").send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join("\n")}</urlset>`);
  });

  app.get("/rss.xml", async (_req, reply) => {
    const posts = await latestPublic(pool, 20);
    const items = posts.map((p) => {
      const link = esc(cfg.publicOrigin + V.postPath(p));
      return `<item><title>${esc(p.title)}</title><link>${link}</link><guid isPermaLink="false">${p.id}</guid><pubDate>${p.published_at.toUTCString()}</pubDate><description>${esc(p.summary || excerpt(p.body))}</description></item>`;
    });
    return reply
      .type("application/rss+xml; charset=utf-8")
      .send(`<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>누니</title><link>${esc(cfg.publicOrigin)}</link><description>직접 만든 도구와 써 본 이야기</description><language>ko</language>${items.join("\n")}</channel></rss>`);
  });
}

/** 공개 화면과 관리자 미리보기가 같은 화면을 쓴다 */
export async function storyView(ctx: Ctx, post: Row, preview?: Html, comments?: Html) {
  const { pool } = ctx;
  const [items, files, series] = await Promise.all([itemsOfPost(pool, post.id), filesOf(pool, post.id), post.series_id ? one(pool, `SELECT * FROM series WHERE id = $1 AND is_public`, [post.series_id]) : null]);
  const parts = series ? await seriesPosts(pool, series.id) : [];
  return V.storyPage({ post, items, files, series, seriesPosts: parts, next: await nextToRead(pool, post), preview, comments });
}
