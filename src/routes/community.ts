// 함께하기: 회원 글, 댓글, 신고, 내 계정. 권한은 글쓴이 본인인지로 정하고 SQL 조건에서 다시 확인한다.
import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Ctx } from "../app.ts";
import { can } from "../auth/permissions.ts";
import type { Session } from "../auth/sessions.ts";
import * as C from "../content/community.ts";
import { one, rows, type Row } from "../db.ts";
import { foreignImages, mediaIds } from "../lib/markdown.ts";
import { MAX_IMAGE_BYTES } from "../lib/storage.ts";
import { isUuid } from "../lib/text.ts";
import * as V from "../views/community.ts";
import { contributionPath, messagePage, postPath } from "../views/public.ts";
import { flag, formOf, int, pick, str, uuid, type Form } from "./forms.ts";

const KIND_KEYS = Object.keys(C.KINDS) as C.ContributionKind[];
const TARGETS: C.TargetKind[] = ["post", "contribution"];
const REPORTS: C.ReportKind[] = ["contribution", "comment"];

export function communityRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, storage, cfg } = ctx;
  // 같은 공유기를 쓰는 사람끼리 막히지 않게 사람마다 센다
  const limit = (max: number, timeWindow: string) => ({ config: { rateLimit: { max, timeWindow, keyGenerator: (req: FastifyRequest) => req.session?.userId ?? req.ip } } });
  const message = (req: FastifyRequest, reply: FastifyReply, status: number, title: string, text: string, action?: { href: string; label: string }) => ctx.page(req, reply.code(status), messagePage(title, text, action));

  // ---------- 글 ----------
  app.get("/together", async (req, reply) => {
    const q = req.query as Form;
    const kind = KIND_KEYS.find((k) => k === str(q, "kind")) ?? null;
    const page = Math.min(Math.max(int(q, "page") ?? 1, 1), 1000);
    return ctx.page(req, reply, V.togetherPage({ loginOn: Boolean(cfg.oidc), kind, page, ...(await C.publicContributions(pool, kind, page)) }));
  });

  const items = () => rows(pool, `SELECT id, name, slug FROM items WHERE status = 'published' ORDER BY kind DESC, sort`);
  async function read(f: Form, userId: string): Promise<{ v: C.ContributionInput; errors: string[] }> {
    const v: C.ContributionInput = { kind: pick(f, "kind", KIND_KEYS), itemId: uuid(f, "item_id"), title: str(f, "title", C.MAX_TITLE).replace(/\s+/g, " "), body: str(f, "body", C.MAX_BODY + 1), isPrivate: flag(f, "is_private") };
    const errors: string[] = [];
    if (!v.title) errors.push("제목을 입력해 주세요.");
    if (!v.body) errors.push("본문을 입력해 주세요.");
    if (v.body.length > C.MAX_BODY) errors.push(`본문은 ${C.MAX_BODY.toLocaleString("ko-KR")}자까지 쓸 수 있습니다.`);
    if (mediaIds(v.body).length > C.MAX_MEMBER_IMAGES) errors.push(`이미지는 ${C.MAX_MEMBER_IMAGES}장까지 넣을 수 있습니다.`);
    if (foreignImages(v.body).length || !(await C.ownsImages(pool, userId, v.body))) errors.push("이미지는 이 화면에서 직접 올린 것만 넣을 수 있습니다.");
    if (v.itemId && !(await one(pool, `SELECT 1 FROM items WHERE id = $1 AND status = 'published'`, [v.itemId]))) errors.push("서비스나 프로그램을 다시 골라 주세요.");
    return { v, errors };
  }
  const asRow = (v: C.ContributionInput, base: Row = {}): Row => ({ ...base, kind: v.kind, item_id: v.itemId, title: v.title, body: v.body, is_private: v.isPrivate });
  const form = async (req: FastifyRequest, reply: FastifyReply, c: Row, errors?: string[]) => ctx.page(req, errors ? reply.code(422) : reply, V.contributionForm({ c, items: await items(), errors }, req.session!));

  app.get("/together/new", async (req, reply) => {
    if (!req.session) return reply.redirect(V.login(req.url), 303);
    const q = req.query as Form;
    const item = await one(pool, `SELECT id FROM items WHERE slug = $1 AND status = 'published'`, [str(q, "item", 100)]);
    return form(req, reply, { kind: pick(q, "kind", KIND_KEYS), item_id: item?.id });
  });
  app.post("/together/new", limit(20, "10 minutes"), async (req, reply) => {
    const userId = req.session!.userId;
    const { v, errors } = await read(formOf(req), userId);
    if (!errors.length) {
      const id = await C.createContribution(pool, userId, v);
      if (id) return reply.redirect(`/together/${id}`, 303);
      errors.push("검토를 기다리는 글이 많습니다. 먼저 보낸 글이 처리된 뒤 다시 보내 주세요.");
    }
    return form(req, reply, asRow(v), errors);
  });

  app.get<{ Params: { id: string } }>("/together/:id", async (req, reply) => {
    const c = isUuid(req.params.id) ? await C.getContribution(pool, req.params.id) : null;
    const me = req.session?.userId ?? null;
    if (!c || !(c.state === "public" || (me && c.author_id === me))) return ctx.notFound(req, reply);
    const comments =
      c.state === "public" &&
      V.commentsSection({ session: req.session, kind: "contribution", id: c.id, path: contributionPath(c), open: true, loginOn: Boolean(cfg.oidc), list: await C.commentsOn(pool, "contribution", c.id, me) });
    return ctx.page(req, reply, V.contributionPage({ session: req.session, c, comments: comments || false }));
  });

  /** 내 글만 준다. 남의 글은 있는지도 알리지 않는다 */
  const own = async (s: Session, id: string): Promise<Row | null> => {
    const c = isUuid(id) ? await C.getContribution(pool, id) : null;
    return c?.author_id === s.userId ? c : null;
  };
  app.get<{ Params: { id: string } }>("/together/:id/edit", async (req, reply) => {
    if (!req.session) return reply.redirect(V.login(req.url), 303);
    const c = await own(req.session, req.params.id);
    return c ? form(req, reply, c) : ctx.notFound(req, reply);
  });
  app.post<{ Params: { id: string } }>("/together/:id/edit", limit(30, "10 minutes"), async (req, reply) => {
    const c = await own(req.session!, req.params.id);
    if (!c) return ctx.notFound(req, reply);
    const f = formOf(req);
    const { v, errors } = await read(f, req.session!.userId);
    if (!errors.length) {
      if (await C.editContribution(pool, req.session!.userId, c.id, int(f, "version") ?? 0, v)) {
        await C.sweepMemberImages(pool, storage, mediaIds(c.body));
        return reply.redirect(contributionPath(c), 303);
      }
      const now = await own(req.session!, c.id);
      if (!now) return ctx.notFound(req, reply);
      return form(req, reply, asRow(v, now), ["그 사이 운영자가 검토했거나 다른 창에서 저장했습니다. 한 번 더 저장하면 아래 내용으로 바꿉니다."]);
    }
    return form(req, reply, asRow(v, { ...c, version: int(f, "version") }), errors);
  });
  app.post<{ Params: { id: string } }>("/together/:id/delete", async (req, reply) => {
    const c = await own(req.session!, req.params.id);
    if (!c || !(await C.deleteContribution(pool, c.id, req.session!.userId))) return ctx.notFound(req, reply);
    await C.sweepMemberImages(pool, storage, mediaIds(c.body));
    return reply.redirect("/me", 303);
  });

  void app.register(async (scope) => {
    scope.addContentTypeParser(/^image\//, { parseAs: "buffer", bodyLimit: MAX_IMAGE_BYTES }, (_req, body, done) => done(null, body));
    // 본문을 읽기 전에 로그인부터 확인해, 로그인하지 않은 큰 요청을 받지 않는다
    const onRequest = async (req: FastifyRequest, reply: FastifyReply) => {
      if (!req.session) return reply.code(401).send({ error: "로그인이 끝났습니다. 쓰던 글을 복사해 두고 다시 로그인해 주세요." });
    };
    scope.post("/together/images", { ...limit(20, "1 minute"), onRequest, bodyLimit: MAX_IMAGE_BYTES }, async (req, reply) => {
      const userId = req.session!.userId;
      if (!Buffer.isBuffer(req.body)) return reply.code(415).send({ error: "이미지 파일을 보내 주세요." });
      if (!(await C.mayUploadImage(pool, userId))) return reply.code(429).send({ error: "오늘 올릴 수 있는 이미지 수를 넘었습니다." });
      const id = crypto.randomUUID();
      const img = await storage.saveImage(id, req.body);
      await pool.query(`INSERT INTO assets (id, owner_id, filename, mime, size, width, height, sha256, by_member) VALUES ($1, $2, $3, 'image/webp', $4, $5, $6, $7, true)`, [
        id, userId, str(req.query as Form, "name", 200) || "image", img.size, img.width, img.height, img.sha256,
      ]);
      return { id, url: `/media/${id}` };
    });
  });

  // ---------- 댓글 ----------
  app.post("/comments", limit(15, "5 minutes"), async (req, reply) => {
    const f = formOf(req);
    const kind = pick(f, "kind", TARGETS);
    const id = uuid(f, "id");
    const body = str(f, "body", C.MAX_COMMENT).replace(/\n{3,}/g, "\n\n");
    const target = id && (await C.commentTarget(pool, kind, id));
    if (!target) return message(req, reply, 404, "댓글을 남길 수 없습니다", "글이 비공개로 바뀌었거나 댓글을 받지 않습니다.", { href: "/", label: "홈으로" });
    const path = kind === "post" ? postPath(target) : contributionPath(target);
    if (!body) return reply.redirect(`${path}#comments`, 303);
    const comment = await C.addComment(pool, req.session!.userId, can(req.session, "review"), kind, target.id, body);
    if (!comment) return message(req, reply, 429, "검토를 기다리는 댓글이 많습니다", "먼저 쓴 댓글이 처리된 뒤 다시 남겨 주세요.", { href: path, label: "글로 돌아가기" });
    return reply.redirect(`${path}#comment-${comment}`, 303);
  });
  app.post<{ Params: { id: string } }>("/comments/:id/delete", async (req, reply) => {
    const m = isUuid(req.params.id) ? await C.deleteComment(pool, req.params.id, req.session!.userId) : null;
    if (!m) return ctx.notFound(req, reply);
    if (str(formOf(req), "back") === "me") return reply.redirect("/me", 303);
    const post = m.post_id && (await one(pool, `SELECT slug FROM posts WHERE id = $1`, [m.post_id]));
    return reply.redirect(`${post ? postPath(post) : `/together/${m.contribution_id}`}#comments`, 303);
  });

  // ---------- 신고 ----------
  /** 지금 외부에 보이는 글과 댓글만 신고할 수 있다 */
  async function reportable(f: Form): Promise<{ kind: C.ReportKind; id: string; quote: string; back: string } | null> {
    const kind = pick(f, "kind", REPORTS);
    const id = uuid(f, "id");
    if (!id) return null;
    if (kind === "contribution") {
      const c = await C.getContribution(pool, id);
      return c?.state === "public" ? { kind, id, quote: c.title, back: contributionPath(c) } : null;
    }
    const m = await C.getComment(pool, id);
    return m && C.isCommentPublic(m) ? { kind, id, quote: m.body, back: `${m.post_slug ? postPath({ slug: m.post_slug }) : `/together/${m.contribution_id}`}#comment-${id}` } : null;
  }
  app.get("/report", async (req, reply) => {
    if (!req.session) return reply.redirect(V.login(req.url), 303);
    const target = await reportable(req.query as Form);
    return target ? ctx.page(req, reply, V.reportPage(req.session, target)) : ctx.notFound(req, reply);
  });
  app.post("/report", limit(10, "10 minutes"), async (req, reply) => {
    const f = formOf(req);
    const target = await reportable(f);
    if (!target) return ctx.notFound(req, reply);
    await C.addReport(pool, req.session!.userId, target.kind, target.id, pick(f, "reason", Object.keys(C.REASONS) as C.Reason[]), str(f, "detail", 500));
    return message(req, reply, 200, "신고를 받았습니다", "운영자가 확인하겠습니다. 알려 주셔서 고맙습니다.", { href: target.back, label: "글로 돌아가기" });
  });

  // ---------- 내 계정 ----------
  app.get("/me", async (req, reply) => {
    if (!req.session) return reply.redirect(V.login("/me"), 303);
    const [contributions, comments] = await Promise.all([C.contributionsOf(pool, req.session.userId), C.commentsOf(pool, req.session.userId)]);
    return ctx.page(req, reply, V.mePage(req.session, cfg.issuer, { contributions, comments }));
  });
}
