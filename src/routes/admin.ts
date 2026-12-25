// 관리 화면: 할 일, 글, 시리즈·분류, 홈, 사용자. 로그인·운영자 확인은 app.ts 의 onRequest 에서 먼저 한다.
import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Ctx } from "../app.ts";
import { can, type Perm } from "../auth/permissions.ts";
import { BLOCKS, homeConfig, MAX_FEATURED, saveHome, type BlockKey } from "../content/home.ts";
import { addFile, brokenFiles, filesOf, MAX_POST_FILES, removeFile } from "../content/files.ts";
import { waiting } from "../content/community.ts";
import { excludeFile, issueKey, originOf, sweepImages } from "../content/moa.ts";
import { DEFAULT_STATION, STATIONS } from "../content/weather.ts";
import { ConflictError, createPost, getPost, PUBLIC, updatePost, type PostInput } from "../content/posts.ts";
import { audit, isUniqueViolation, one, rows, type Row } from "../db.ts";
import { aiSummary } from "../ops/ai.ts";
import { foreignImages, mediaIds } from "../lib/markdown.ts";
import { publicRisks } from "../lib/privacy.ts";
import { MAX_DOCUMENT_BYTES, MAX_IMAGE_BYTES } from "../lib/storage.ts";
import { isUuid, parseKst, parseTags, slugify } from "../lib/text.ts";
import * as A from "../views/admin.ts";
import { messagePage } from "../views/public.ts";
import { flag, formOf, int, list, str, uuid, type Form } from "./forms.ts";
import { storyView } from "./public.ts";

/** 경로별 권한 검사. 화면의 버튼과 별개로 서버에서 막는다 */
export const need = (ctx: Ctx, perm: Perm) => async (req: FastifyRequest, reply: FastifyReply) => {
  if (!can(req.session, perm)) return ctx.page(req, reply.code(403), messagePage("권한이 없습니다", "이 작업을 할 수 있는 권한이 없습니다.", { href: "/admin", label: "관리 홈으로" }));
};

type IdReq = FastifyRequest<{ Params: { id: string } }>;

export function adminRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, storage } = ctx;
  const write = { preHandler: need(ctx, "write") };
  const review = { preHandler: need(ctx, "review") };

  // 공개된 글을 고치는 것도 공개와 같으므로 검토 권한이 필요하다. 작성자는 자기 초안만 다룬다.
  const mayEdit = (req: FastifyRequest, p: Row) => can(req.session, "review") || (p.author_id === req.session!.userId && p.status === "draft");
  async function load(req: IdReq, reply: FastifyReply): Promise<Row | null> {
    const post = isUuid(req.params.id) ? await getPost(pool, "id", req.params.id) : null;
    if (!post) ctx.notFound(req, reply);
    else if (!mayEdit(req, post)) {
      ctx.page(req, reply.code(403), messagePage("권한이 없습니다", "내가 쓴 초안만 고칠 수 있습니다.", { href: "/admin/posts", label: "글 목록으로" }));
      return null;
    }
    return post;
  }

  app.get("/admin", write, async (req, reply) => {
    const mine = can(req.session, "review") ? null : req.session!.userId;
    const [posts, releases, items, noUrl, disk, members, alerts, ai] = await Promise.all([
      rows(
        pool,
        `SELECT id, title, status, published_at, updated_at FROM posts WHERE (status = 'draft' OR (status = 'published' AND published_at > now())) AND ($1::uuid IS NULL OR author_id = $1)
          ORDER BY status DESC, updated_at DESC LIMIT 20`,
        [mine],
      ),
      can(req.session, "release")
        ? rows(pool, `SELECT r.id, r.version, i.name FROM releases r JOIN items i ON i.id = r.item_id WHERE r.status = 'review' ORDER BY r.created_at`)
        : [],
      can(req.session, "release") ? rows(pool, `SELECT id, kind, name, admin_note FROM items WHERE status = 'draft' ORDER BY kind DESC, sort`) : [],
      can(req.session, "release")
        ? rows(pool, `SELECT id, kind, name FROM items WHERE kind = 'download' AND status = 'published' AND current_release_id IS NULL ORDER BY sort`)
        : [],
      // 에이전트가 느려도 첫 화면은 오래 기다리지 않는다
      can(req.session, "system") && ctx.disk.enabled ? ctx.disk.status(false, 3000).catch(() => null) : null,
      can(req.session, "review") ? waiting(pool) : null,
      can(req.session, "system") ? rows(pool, `SELECT title, detail FROM ops_alerts WHERE resolved_at IS NULL AND acked_at IS NULL ORDER BY opened_at DESC`) : [],
      can(req.session, "system") ? aiSummary(pool) : null,
    ]);
    return ctx.page(req, reply, A.dashboard({ session: req.session!, posts, releases, items, noFile: noUrl, disk, alerts, checkedAt: ctx.monitor.checkedAt(), waiting: members, ai }));
  });

  // ---------- 글 ----------
  app.get("/admin/posts", write, async (req, reply) => {
    const q = str(req.query as Form, "q", 100);
    const status = str(req.query as Form, "status", 20);
    const cond: Record<string, string> = {
      draft: `p.status = 'draft'`,
      scheduled: `p.status = 'published' AND p.published_at > now()`,
      public: PUBLIC,
      hidden: `p.status = 'hidden'`,
    };
    const posts = await rows(
      pool,
      `SELECT p.id, p.slug, p.title, p.status, p.published_at, p.updated_at, p.author_name, p.author_id, c.name AS category FROM posts p LEFT JOIN categories c ON c.id = p.category_id
        WHERE ${Object.hasOwn(cond, status) ? cond[status] : "true"} AND ($1 = '' OR position(lower($1) in lower(p.title)) > 0) AND ($2::uuid IS NULL OR p.author_id = $2)
        ORDER BY p.updated_at DESC LIMIT 200`,
      [q, can(req.session, "review") ? null : req.session!.userId],
    );
    return ctx.page(req, reply, A.postList({ posts, q, status }));
  });

  const options = async () => {
    const [categories, series, items] = await Promise.all([
      rows(pool, `SELECT * FROM categories ORDER BY sort, id`),
      rows(pool, `SELECT * FROM series ORDER BY sort, id`),
      rows(pool, `SELECT id, kind, name, status FROM items ORDER BY kind DESC, sort`),
    ]);
    return { categories, series, items };
  };

  async function readPost(f: Form, existingId: string | null): Promise<{ v: PostInput; errors: string[] }> {
    const errors: string[] = [];
    const title = str(f, "title", 150);
    if (!title) errors.push("제목을 입력해 주세요.");
    const v: PostInput = {
      title,
      slug: slugify(str(f, "slug", 120) || title) || crypto.randomUUID().slice(0, 8),
      summary: str(f, "summary", 300),
      body: str(f, "body", 200_000),
      coverId: uuid(f, "cover_id"),
      categoryId: int(f, "category_id"),
      seriesId: int(f, "series_id"),
      seriesNo: int(f, "series_no"),
      authorName: str(f, "author_name", 40) || "누니",
      allowComments: flag(f, "allow_comments"),
      tags: parseTags(str(f, "tags", 600)),
      itemIds: list(f, "item_ids").filter(isUuid),
    };
    const foreign = foreignImages(v.body);
    if (foreign.length) errors.push(`포탈에 올리지 않은 이미지가 있습니다: ${foreign.slice(0, 3).join(", ")}. 이미지를 올려서 넣어 주세요.`);
    const wanted = [...new Set([...mediaIds(v.body), ...(v.coverId ? [v.coverId] : [])])];
    // 모아에서 아직 오지 않은 이미지는 본문에 두고 저장할 수 있다. 공개할 때 다시 막는다
    const have = await rows(
      pool,
      `SELECT id FROM assets WHERE id = ANY($1::uuid[]) UNION
       SELECT f.id FROM moa_files f JOIN moa_transfers t ON t.id = f.transfer_id WHERE t.post_id = $2 AND f.id = ANY($1::uuid[]) AND f.id IS DISTINCT FROM $3 AND f.state IN ('waiting', 'failed')`,
      [wanted, existingId, v.coverId],
    );
    if (have.length !== wanted.length) errors.push("찾을 수 없는 이미지가 있습니다. 다시 올려 주세요.");
    if (v.categoryId && !(await one(pool, `SELECT 1 FROM categories WHERE id = $1`, [v.categoryId]))) errors.push("분류를 다시 골라 주세요.");
    if (v.seriesId && !(await one(pool, `SELECT 1 FROM series WHERE id = $1`, [v.seriesId]))) errors.push("시리즈를 다시 골라 주세요.");
    if (await one(pool, `SELECT 1 FROM posts WHERE slug = $1 AND id IS DISTINCT FROM $2`, [v.slug, existingId])) errors.push(`주소 ‘${v.slug}’은(는) 다른 글이 쓰고 있습니다.`);
    return { v, errors };
  }
  /** 저장하지 못했을 때 입력한 내용을 그대로 다시 보여 준다 */
  const asRow = (v: PostInput, base: Row = {}): Row => ({
    ...base,
    title: v.title,
    slug: v.slug,
    summary: v.summary,
    body: v.body,
    cover_id: v.coverId,
    category_id: v.categoryId,
    series_id: v.seriesId,
    series_no: v.seriesNo,
    author_name: v.authorName,
    allow_comments: v.allowComments,
    tags: v.tags,
    item_ids: v.itemIds,
  });
  /** 글 고치기 화면에 함께 보여 줄 첨부파일과 모아 전송 상태 */
  const extras = async (id: string) => {
    const [files, origin] = await Promise.all([filesOf(pool, id), originOf(pool, id)]);
    return { files, origin };
  };
  const afterSave = (f: Form, id: string) => (str(f, "then") === "preview" ? `/admin/posts/${id}/preview` : `/admin/posts/${id}?saved=1`);

  app.get("/admin/posts/new", write, async (req, reply) =>
    ctx.page(req, reply, A.postForm({ session: req.session!, post: { author_name: req.session!.nickname || "누니", allow_comments: true, tags: [], item_ids: [] }, ...(await options()) })),
  );
  app.post("/admin/posts/new", write, async (req, reply) => {
    const f = formOf(req);
    const { v, errors } = await readPost(f, null);
    if (!errors.length) {
      try {
        const id = await createPost(pool, req.session!.userId, v);
        await audit(pool, req.session!.userId, "post.create", id, { title: v.title });
        return reply.redirect(afterSave(f, id), 303);
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
        errors.push("같은 주소의 글이 방금 만들어졌습니다. 주소를 바꿔 주세요.");
      }
    }
    return ctx.page(req, reply.code(422), A.postForm({ session: req.session!, post: asRow(v), errors, ...(await options()) }));
  });

  app.get<{ Params: { id: string } }>("/admin/posts/:id", write, async (req, reply) => {
    const post = await load(req, reply);
    if (!post) return reply;
    return ctx.page(req, reply, A.postForm({ session: req.session!, post, saved: "saved" in (req.query as object), ...(await extras(post.id)), ...(await options()) }));
  });
  app.post<{ Params: { id: string } }>("/admin/posts/:id", write, async (req, reply) => {
    const post = await load(req, reply);
    if (!post) return reply;
    const f = formOf(req);
    const { v, errors } = await readPost(f, post.id);
    if (!errors.length) {
      try {
        await updatePost(pool, post.id, int(f, "version") ?? 0, v);
        await audit(pool, req.session!.userId, "post.update", post.id, { title: v.title });
        return reply.redirect(afterSave(f, post.id), 303);
      } catch (e) {
        if (!(e instanceof ConflictError) && !isUniqueViolation(e)) throw e;
        errors.push("다른 창에서 이 글을 먼저 저장했습니다. 아래 내용을 복사해 두고 새 내용을 확인한 뒤 다시 저장해 주세요.");
      }
    }
    return ctx.page(req, reply.code(422), A.postForm({ session: req.session!, post: asRow(v, { ...post, version: int(f, "version") }), errors, ...(await extras(post.id)), ...(await options()) }));
  });

  app.get<{ Params: { id: string } }>("/admin/posts/:id/preview", write, async (req, reply) => {
    const post = await load(req, reply);
    if (!post) return reply;
    const error = str(req.query as Form, "error", 20);
    const { files, origin } = await extras(post.id);
    const checks = { error, pending: origin?.pending ?? [], risks: publicRisks(post as unknown as PostInput), hasFiles: files.length > 0 };
    return ctx.page(req, reply, { ...(await storyView(ctx, post, A.postPreviewBar(req.session!, post, checks))), admin: "/admin/posts" });
  });

  app.post<{ Params: { id: string } }>("/admin/posts/:id/publish", review, async (req, reply) => {
    const post = await load(req, reply);
    if (!post) return reply;
    const f = formOf(req);
    const back = (error: string) => reply.redirect(`/admin/posts/${post.id}/preview?error=${error}`, 303);
    if (!post.body) return back("empty");
    if ((await originOf(pool, post.id))?.pending.length) return back("pending");
    if ((await brokenFiles(pool, storage, post.id)).length) return back("broken");
    const scheduled = str(f, "when") === "later";
    let at: Date | null = null;
    if (scheduled) {
      at = parseKst(str(f, "at", 20));
      if (!at || at.getTime() <= Date.now()) return back("time");
    }
    // 비공개로 돌렸던 글을 다시 공개하면 처음 게시일을 지킨다. 예약해 둔 미래 시각은 지금으로 바꾼다.
    await pool.query(
      `UPDATE posts SET status = 'published', published_at = coalesce($2, CASE WHEN published_at <= now() THEN published_at END, now()), version = version + 1, updated_at = now() WHERE id = $1`,
      [post.id, at],
    );
    await audit(pool, req.session!.userId, scheduled ? "post.schedule" : "post.publish", post.id, { title: post.title, at: at?.toISOString() });
    return reply.redirect("/admin/posts", 303);
  });
  app.post<{ Params: { id: string } }>("/admin/posts/:id/unpublish", review, async (req, reply) => {
    const post = await load(req, reply);
    if (!post) return reply;
    // 아직 공개된 적 없는 예약 글은 초안으로, 공개했던 글은 비공개로
    await pool.query(
      `UPDATE posts SET status = CASE WHEN published_at > now() THEN 'draft' ELSE 'hidden' END, published_at = CASE WHEN published_at > now() THEN NULL ELSE published_at END,
              version = version + 1, updated_at = now() WHERE id = $1 AND status = 'published'`,
      [post.id],
    );
    await audit(pool, req.session!.userId, "post.unpublish", post.id, { title: post.title });
    return reply.redirect("/admin/posts", 303);
  });
  app.post<{ Params: { id: string } }>("/admin/posts/:id/delete", write, async (req, reply) => {
    const post = await load(req, reply);
    if (!post) return reply;
    if (post.status === "published") return ctx.page(req, reply.code(409), messagePage("공개 중인 글은 지울 수 없습니다", "먼저 공개를 취소해 주세요.", { href: `/admin/posts/${post.id}`, label: "글로 돌아가기" }));
    const files = await filesOf(pool, post.id);
    await pool.query(`DELETE FROM posts WHERE id = $1`, [post.id]);
    await Promise.all(files.map((x) => storage.removeDocument(x.id)));
    await sweepImages(pool, storage, true);
    await audit(pool, req.session!.userId, "post.delete", post.id, { title: post.title });
    return reply.redirect("/admin/posts", 303);
  });

  // ---------- 이미지 올리기 (admin.js 가 파일을 본문으로 보낸다) ----------
  void app.register(async (scope) => {
    scope.addContentTypeParser(/^image\//, { parseAs: "buffer", bodyLimit: MAX_IMAGE_BYTES }, (_req, body, done) => done(null, body));
    scope.post("/admin/images", { ...write, bodyLimit: MAX_IMAGE_BYTES, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
      if (!Buffer.isBuffer(req.body)) return reply.code(415).send({ error: "이미지 파일을 보내 주세요." });
      const id = crypto.randomUUID();
      const img = await storage.saveImage(id, req.body);
      const filename = str(req.query as Form, "name", 200) || "image";
      await pool.query(`INSERT INTO assets (id, owner_id, filename, mime, size, width, height, sha256) VALUES ($1, $2, $3, 'image/webp', $4, $5, $6, $7)`, [
        id, req.session!.userId, filename, img.size, img.width, img.height, img.sha256,
      ]);
      return { id, url: `/media/${id}` };
    });
  });

  // ---------- 첨부파일 ----------
  void app.register(async (scope) => {
    scope.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: MAX_DOCUMENT_BYTES }, (_req, body, done) => done(null, body));
    scope.post<{ Params: { id: string } }>("/admin/posts/:id/files", { ...write, bodyLimit: MAX_DOCUMENT_BYTES, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
      const post = isUuid(req.params.id) ? await getPost(pool, "id", req.params.id) : null;
      if (!post || !mayEdit(req, post)) return reply.code(404).send({ error: "글을 찾을 수 없습니다." });
      const filename = str(req.query as Form, "name", 150);
      if (!Buffer.isBuffer(req.body) || !filename || /[\p{Cc}/\\]/u.test(filename)) return reply.code(422).send({ error: "파일과 이름을 확인해 주세요." });
      const files = await filesOf(pool, post.id);
      if (files.length >= MAX_POST_FILES) return reply.code(409).send({ error: `첨부파일은 ${MAX_POST_FILES}개까지 올릴 수 있습니다.` });
      const id = await addFile(pool, storage, post.id, filename, req.body);
      await audit(pool, req.session!.userId, "post.file_add", post.id, { title: post.title });
      return { id };
    });
  });
  app.post<{ Params: { id: string; file: string } }>("/admin/posts/:id/files/:file/delete", write, async (req, reply) => {
    const post = await load(req, reply);
    if (!post) return reply;
    if (isUuid(req.params.file) && (await removeFile(pool, storage, post.id, req.params.file))) await audit(pool, req.session!.userId, "post.file_delete", post.id, { title: post.title });
    return reply.redirect(`/admin/posts/${post.id}#files`, 303);
  });
  app.post<{ Params: { id: string; file: string } }>("/admin/posts/:id/pending/:file/exclude", write, async (req, reply) => {
    const post = await load(req, reply);
    if (!post) return reply;
    if (isUuid(req.params.file) && (await excludeFile(pool, post.id, req.params.file))) await audit(pool, req.session!.userId, "moa.exclude", post.id, { title: post.title });
    return reply.redirect(`/admin/posts/${post.id}`, 303);
  });

  // ---------- 모아 연결 ----------
  const moaPage = async (req: FastifyRequest, newKey?: string) => {
    const me = req.session!.userId;
    const [key, transfers] = await Promise.all([
      one(pool, `SELECT created_at, last_used_at FROM moa_keys WHERE user_id = $1`, [me]),
      rows(
        pool,
        `SELECT t.title, t.created_at, t.post_id, p.status, p.published_at, (SELECT count(*) FROM moa_files f WHERE f.transfer_id = t.id AND f.state IN ('waiting', 'failed')) AS pending
           FROM moa_transfers t LEFT JOIN posts p ON p.id = t.post_id WHERE t.user_id = $1 ORDER BY t.created_at DESC LIMIT 30`,
        [me],
      ),
    ]);
    return A.moaPage({ session: req.session!, key, newKey, transfers, origin: ctx.cfg.publicOrigin });
  };
  app.get("/admin/moa", write, async (req, reply) => ctx.page(req, reply, await moaPage(req)));
  // 키는 이 응답에서 한 번만 보여 준다
  app.post("/admin/moa/key", write, async (req, reply) => {
    const key = await issueKey(pool, req.session!.userId);
    await audit(pool, req.session!.userId, "moa.key");
    return ctx.page(req, reply, await moaPage(req, key));
  });
  app.post("/admin/moa/disconnect", write, async (req, reply) => {
    await pool.query(`DELETE FROM moa_keys WHERE user_id = $1`, [req.session!.userId]);
    await audit(pool, req.session!.userId, "moa.disconnect");
    return reply.redirect("/admin/moa", 303);
  });

  // ---------- 시리즈·분류 ----------
  app.get("/admin/series", review, async (req, reply) => {
    const error = str(req.query as Form, "error", 20);
    const [series, categories] = await Promise.all([
      rows(pool, `SELECT s.*, (SELECT count(*) FROM posts WHERE series_id = s.id) AS n FROM series s ORDER BY sort, id`),
      rows(pool, `SELECT c.*, (SELECT count(*) FROM posts WHERE category_id = c.id) AS n FROM categories c ORDER BY sort, id`),
    ]);
    return ctx.page(req, reply, A.taxonomy({ session: req.session!, series, categories, error }));
  });
  app.post("/admin/series", review, async (req, reply) => {
    const f = formOf(req);
    const id = int(f, "id");
    const title = str(f, "title", 100);
    const slug = slugify(str(f, "slug", 100) || title);
    if (!title || !slug) return reply.redirect("/admin/series?error=title", 303);
    const vals = [slug, title, str(f, "description", 500), flag(f, "is_public"), int(f, "sort") ?? 0];
    try {
      if (id) await pool.query(`UPDATE series SET slug = $1, title = $2, description = $3, is_public = $4, sort = $5 WHERE id = $6`, [...vals, id]);
      else await pool.query(`INSERT INTO series (slug, title, description, is_public, sort) VALUES ($1, $2, $3, $4, $5)`, vals);
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      return reply.redirect("/admin/series?error=dup", 303);
    }
    await audit(pool, req.session!.userId, "series.save", slug);
    return reply.redirect("/admin/series", 303);
  });
  app.post("/admin/categories", review, async (req, reply) => {
    const f = formOf(req);
    const id = int(f, "id");
    const name = str(f, "name", 40);
    const slug = slugify(str(f, "slug", 40) || name);
    if (!name || !slug) return reply.redirect("/admin/series?error=title", 303);
    try {
      if (id) await pool.query(`UPDATE categories SET slug = $1, name = $2, sort = $3 WHERE id = $4`, [slug, name, int(f, "sort") ?? 0, id]);
      else await pool.query(`INSERT INTO categories (slug, name, sort) VALUES ($1, $2, $3)`, [slug, name, int(f, "sort") ?? 0]);
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      return reply.redirect("/admin/series?error=dup", 303);
    }
    await audit(pool, req.session!.userId, "category.save", slug);
    return reply.redirect("/admin/series", 303);
  });
  for (const [path, table] of [["series", "series"], ["categories", "categories"]] as const) {
    // 글은 지워지지 않고 시리즈·분류 연결만 풀린다
    app.post<{ Params: { id: string } }>(`/admin/${path}/:id/delete`, review, async (req, reply) => {
      if (/^\d{1,9}$/.test(req.params.id)) await pool.query(`DELETE FROM ${table} WHERE id = $1`, [Number(req.params.id)]);
      await audit(pool, req.session!.userId, `${table}.delete`, req.params.id);
      return reply.redirect("/admin/series", 303);
    });
  }

  // ---------- 홈 ----------
  app.get("/admin/home", review, async (req, reply) => {
    const [config, posts] = await Promise.all([homeConfig(pool), rows(pool, `SELECT p.id, p.title, p.published_at FROM posts p WHERE ${PUBLIC} ORDER BY published_at DESC LIMIT 300`)]);
    return ctx.page(req, reply, A.homeForm({ session: req.session!, config, posts, saved: "saved" in (req.query as object) }));
  });
  app.post("/admin/home", review, async (req, reply) => {
    const f = formOf(req);
    const on = new Set(list(f, "on"));
    // 화면에 놓인 순서대로 온다
    const keys = [...new Set(list(f, "block"))].filter((k): k is BlockKey => Object.hasOwn(BLOCKS, k));
    await saveHome(pool, { blocks: keys.map((key) => ({ key, on: on.has(key) })), featured: [...new Set(list(f, "featured").filter(isUuid))].slice(0, MAX_FEATURED), station: Object.hasOwn(STATIONS, str(f, "station")) ? str(f, "station") : DEFAULT_STATION });
    await audit(pool, req.session!.userId, "home.save");
    return reply.redirect("/admin/home?saved=1", 303);
  });

  // ---------- 사용자: 계정 관리는 누니 ID 관리 화면이 맡는다 ----------
  app.get("/admin/users", { preHandler: need(ctx, "system") }, async (req, reply) => {
    const [users, logs] = await Promise.all([
      rows(pool, `SELECT nickname, brand_role, platform_admin, last_login_at FROM users ORDER BY last_login_at DESC LIMIT 50`),
      rows(pool, `SELECT l.at, l.action, l.detail, u.nickname FROM audit_logs l LEFT JOIN users u ON u.id = l.user_id ORDER BY l.id DESC LIMIT 50`),
    ]);
    return ctx.page(req, reply, A.usersPage({ users, logs, issuer: ctx.cfg.issuer }));
  });
}
