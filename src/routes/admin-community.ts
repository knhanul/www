// 관리 화면: 회원 글과 댓글 검토, 신고 처리. 모두 검토 권한이 필요하다.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Ctx } from "../app.ts";
import * as C from "../content/community.ts";
import { audit, tx, type Row } from "../db.ts";
import { mediaIds } from "../lib/markdown.ts";
import { contactRisks, publicRisks } from "../lib/privacy.ts";
import { isUuid } from "../lib/text.ts";
import * as V from "../views/community.ts";
import { need } from "./admin.ts";
import { formOf, int, str, uuid, type Form } from "./forms.ts";

const ACTIONS: C.ReviewAction[] = ["publish", "close", "return", "hide"];

export function adminCommunityRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, storage } = ctx;
  const review = { preHandler: need(ctx, "review") };

  app.get("/admin/community", review, async (req, reply) => {
    const all = str(req.query as Form, "view") === "all";
    const state = all ? "" : "pending";
    const [contributions, comments, reports] = await Promise.all([C.reviewList(pool, state), C.reviewComments(pool, state), C.openReports(pool)]);
    return ctx.page(req, reply, V.reviewPage({ session: req.session!, all, contributions, comments, reports }));
  });

  const load = async (id: string) => (isUuid(id) ? C.getContribution(pool, id) : null);
  const detail = (req: FastifyRequest, reply: FastifyReply, c: Row, o: { error?: string; answer?: string; note?: string } = {}) =>
    ctx.page(req, reply, V.reviewDetail({ session: req.session!, c, risks: [...publicRisks({ title: c.title, summary: "", body: c.body, tags: [] }), ...contactRisks(`${c.title}\n${c.body}`)], ...o }));

  app.get<{ Params: { id: string } }>("/admin/community/:id", review, async (req, reply) => {
    const c = await load(req.params.id);
    return c ? detail(req, reply, c) : ctx.notFound(req, reply);
  });
  app.post<{ Params: { id: string } }>("/admin/community/:id/review", review, async (req, reply) => {
    const c = await load(req.params.id);
    if (!c) return ctx.notFound(req, reply);
    const f = formOf(req);
    const action = ACTIONS.find((a) => a === str(f, "action"));
    const text = { answer: str(f, "answer", C.MAX_BODY), note: str(f, "note", 1000) };
    const typed = { ...("answer" in f ? { answer: text.answer } : {}), ...("note" in f ? { note: text.note } : {}) };
    if (!action) return detail(req, reply.code(422), c, { ...typed, error: "할 일을 골라 주세요." });
    if (action === "return" && !text.note) return detail(req, reply.code(422), c, { ...typed, error: "무엇을 고치면 되는지 적어 주세요." });
    if (action === "close" && !text.answer) return detail(req, reply.code(422), c, { ...typed, error: "답변을 적어 주세요." });
    if (!(await C.review(pool, c.id, int(f, "version") ?? 0, action, text))) {
      const now = await load(c.id);
      return now ? detail(req, reply.code(409), now, { ...typed, error: "보는 사이 글이나 상태가 바뀌어 적용하지 않았습니다. 지금 내용을 다시 확인해 주세요." }) : ctx.notFound(req, reply);
    }
    await audit(pool, req.session!.userId, `community.${action}`, c.id, { title: c.title });
    return reply.redirect(action === "publish" && c.state === "public" ? `/admin/community/${c.id}` : "/admin/community", 303);
  });
  app.post<{ Params: { id: string } }>("/admin/community/:id/delete", review, async (req, reply) => {
    const c = await load(req.params.id);
    if (!c || !(await C.deleteContribution(pool, c.id, null))) return ctx.notFound(req, reply);
    await C.sweepMemberImages(pool, storage, mediaIds(c.body));
    await audit(pool, req.session!.userId, "community.delete", c.id, { title: c.title });
    return reply.redirect("/admin/community", 303);
  });

  app.post<{ Params: { id: string } }>("/admin/community/comments/:id", review, async (req, reply) => {
    const to = str(formOf(req), "to") === "public" ? "public" : "hidden";
    if (!isUuid(req.params.id) || !(await C.setComment(pool, req.params.id, to))) return ctx.notFound(req, reply);
    await audit(pool, req.session!.userId, `comment.${to}`, req.params.id);
    return reply.redirect("/admin/community", 303);
  });

  // 신고받은 대상을 내리거나 그대로 두고, 그 대상의 신고를 모두 닫는다
  app.post("/admin/community/reports", review, async (req, reply) => {
    const f = formOf(req);
    const id = uuid(f, "id");
    const kind: C.ReportKind = str(f, "kind") === "comment" ? "comment" : "contribution";
    const hide = str(f, "action") === "hide";
    if (!id) return ctx.notFound(req, reply);
    await tx(pool, async (c) => {
      if (hide && kind === "comment") await C.setComment(c, id, "hidden");
      if (hide && kind === "contribution") await C.hideContribution(c, id);
      await C.resolveReports(c, kind, id);
      await audit(c, req.session!.userId, hide ? "report.hide" : "report.dismiss", id);
    });
    return reply.redirect("/admin/community", 303);
  });
}
