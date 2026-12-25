// 디스크 정리: 현황, 미리보기, 실행, 이력. 화면은 시스템 관리 권한만, n8n 은 토큰으로 정해진 두 가지만 부른다.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Ctx } from "../app.ts";
import { safeEqual } from "../auth/sessions.ts";
import { audit } from "../db.ts";
import { DiskError } from "../ops/disk.ts";
import * as V from "../views/disk.ts";
import { need } from "./admin.ts";
import { formOf, list, str } from "./forms.ts";

const isRunId = (s: string) => /^\d{8}-\d{6}-[0-9a-f]{4}$/.test(s);

export function diskRoutes(app: FastifyInstance, ctx: Ctx) {
  const { disk, pool, cfg } = ctx;
  const system = { preHandler: need(ctx, "system") };
  type Handler = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  const param = (req: FastifyRequest, k: string) => (req.params as Record<string, string>)[k]!;
  /** 에이전트가 거절하거나 멈춰 있으면 그 이유를 화면에 보여 준다 */
  const screen = (fn: Handler): Handler => async (req, reply) => {
    try {
      return await fn(req, reply);
    } catch (e) {
      if (!(e instanceof DiskError)) throw e;
      return ctx.page(req, reply.code(e.status), V.diskError(e.message, disk.enabled));
    }
  };

  app.get("/admin/disk", system, screen(async (req, reply) => {
    const status = await disk.status("fresh" in (req.query as object));
    return ctx.page(req, reply, V.diskHome({ session: req.session!, status, runs: await disk.runs() }));
  }));
  app.get("/admin/disk/preview/:action", system, screen(async (req, reply) => {
    if (!/^[a-z-]{1,30}$/.test(param(req, "action"))) return ctx.notFound(req, reply);
    return ctx.page(req, reply, V.diskPlan({ session: req.session!, plan: await disk.plan(param(req, "action")) }));
  }));
  app.post("/admin/disk/run", system, screen(async (req, reply) => {
    const f = formOf(req);
    const items = list(f, "item");
    if (!items.length) throw new DiskError(409, "정리할 대상을 하나 이상 골라 주세요.");
    const run = await disk.apply(str(f, "plan", 40), items, req.session!.nickname || "운영자");
    await audit(pool, req.session!.userId, "disk.run", run.id, { title: run.title });
    return reply.redirect(`/admin/disk/runs/${run.id}`, 303);
  }));
  app.get("/admin/disk/runs/:id", system, screen(async (req, reply) => {
    if (!isRunId(param(req, "id"))) return ctx.notFound(req, reply);
    return ctx.page(req, reply, V.diskRun(await disk.run(param(req, "id"))));
  }));

  // ---------- n8n ----------
  // 서버 안에서 직접 온 요청만 받는다. 리버스 프록시를 거친 요청에는 X-Forwarded-For 가 붙는다
  const config = { keyAuth: true, rateLimit: { max: 30, timeWindow: "1 minute" } };
  const internal = async (req: FastifyRequest, reply: FastifyReply) => {
    reply.header("cache-control", "no-store");
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (!cfg.opsToken || req.headers["x-forwarded-for"] !== undefined || !safeEqual(token, cfg.opsToken)) return reply.code(401).send({ error: "unauthorized" });
  };
  const api = (fn: () => Promise<unknown>) => async (_req: FastifyRequest, reply: FastifyReply) => {
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof DiskError)) throw e;
      return reply.code(e.status).send({ error: e.message });
    }
  };
  app.get("/api/ops/disk", { config, onRequest: internal }, api(async () => {
    const s = await disk.status(true);
    return { percent: s.disk.percent, threshold: s.threshold, over: s.disk.percent >= s.threshold, free: s.disk.free, autoEnabled: s.autoEnabled, reclaimable: s.actions.map((a) => ({ title: a.title, bytes: a.reclaimable ?? null })) };
  }));
  app.post("/api/ops/disk/auto", { config, onRequest: internal }, api(() => disk.auto("n8n 자동")));
}
