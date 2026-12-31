// 도구: 누구나 쓰는 화면, 서버를 거치는 도구의 실행, 관리 화면의 순서와 노출.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Ctx } from "../app.ts";
import { audit } from "../db.ts";
import { openTools, saveTools, TOOLS, toolStates } from "../tools/index.ts";
import { createToolJobs, MAX_TOOL_BYTES } from "../tools/jobs.ts";
import { readOptions, ToolError } from "../tools/types.ts";
import { youtubeAudio } from "../tools/youtube-audio.ts";
import * as V from "../views/tools.ts";
import { need } from "./admin.ts";
import { formOf, list } from "./forms.ts";

declare module "fastify" {
  interface FastifyContextConfig {
    /** 로그인하지 않아도 보낼 수 있는 경로. 세션을 읽지 않으므로 CSRF 토큰 대신 출처만 확인한다 */
    anonymous?: boolean;
  }
}
type SlugReq = FastifyRequest<{ Params: { slug: string } }>;

export function toolRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, cfg } = ctx;
  const release = { preHandler: need(ctx, "release") };

  app.get("/tools", async (req, reply) => ctx.page(req, reply, V.toolsPage(await openTools(pool, req.session))));
  app.get("/tools/:slug", async (req: SlugReq, reply) => {
    const tool = (await openTools(pool, req.session)).find((t) => t.slug === req.params.slug);
    if (tool) return ctx.page(req, reply, V.toolPage(tool, { asset: ctx.asset, session: req.session, offline: tool.slug === youtubeAudio.slug && !ctx.metube.ready }));
    // 로그인이 끝난 운영자가 즐겨찾기로 들어온 경우
    if (!req.session && TOOLS.some((t) => t.perm && t.slug === req.params.slug)) return reply.redirect(`/auth/nuni/login?next=${encodeURIComponent(`/tools/${req.params.slug}`)}`, 303);
    return ctx.notFound(req, reply);
  });

  void app.register(async (api) => {
    const jobs = createToolJobs(cfg.port);
    api.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: MAX_TOOL_BYTES }, (_req, body, done) => done(null, body));
    // 본문을 받기 전에 출처와 빈자리를 확인한다. 느리게 보내며 자리를 차지하는 연결은 시간이 지나면 끊는다
    const gate = async (req: FastifyRequest, reply: FastifyReply) => {
      reply.header("cache-control", "no-store");
      if (req.headers.origin !== cfg.publicOrigin) throw new ToolError("화면을 새로 고친 뒤 다시 시도해 주세요.", 403);
      const leave = jobs.enter();
      const timer = setTimeout(() => req.raw.destroy(), jobs.timeoutMs + 15_000);
      reply.raw.once("close", () => {
        clearTimeout(timer);
        leave();
      });
    };
    api.setErrorHandler((e: Error & { statusCode?: number }, req, reply) => {
      const status = e.statusCode && e.statusCode >= 400 && (e.statusCode < 500 || e instanceof ToolError) ? e.statusCode : 500;
      if (status === 500) req.log.error({ err: e }, "tool");
      if (status === 413) reply.header("connection", "close");
      const error = status === 500 ? "파일을 처리하지 못했습니다." : status === 413 ? "파일이 너무 큽니다." : status === 429 ? "요청이 너무 많습니다. 1분 뒤에 다시 시도해 주세요." : e.message;
      return reply.code(status).send({ error });
    });
    // 파일 이름은 받지 않는다. 결과 이름은 브라우저가 원래 이름으로 붙인다
    api.post("/tools/:slug/run", { config: { anonymous: true, rateLimit: { max: 120, timeWindow: "1 minute" } }, onRequest: gate }, async (req, reply) => {
      const tool = (await openTools(pool)).find((t) => t.slug === (req.params as { slug: string }).slug);
      if (!tool?.server) throw new ToolError("없는 도구입니다.", 404);
      const { ext, ...options } = req.query as Record<string, unknown>;
      if (typeof ext !== "string" || !tool.accept.includes(ext)) throw new ToolError(`${tool.accept.join(", ")} 파일만 쓸 수 있습니다.`);
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new ToolError("빈 파일입니다.");
      const out = await jobs.run(tool, ext, req.body, readOptions(tool, options));
      return reply.type(out.type).header("content-disposition", `attachment; filename="result.${out.ext}"`).header("x-tool-ext", out.ext).send(Buffer.from(out.data));
    });
  });

  app.get("/admin/tools", release, async (req, reply) => ctx.page(req, reply, V.adminTools({ session: req.session!, states: await toolStates(pool), saved: "saved" in (req.query as object) })));
  app.post("/admin/tools", release, async (req, reply) => {
    const f = formOf(req);
    const on = new Set(list(f, "on"));
    // 화면에 놓인 순서대로 온다
    const slugs = [...new Set(list(f, "tool"))].filter((s) => TOOLS.some((t) => t.slug === s));
    await saveTools(pool, slugs.map((slug) => ({ slug, on: on.has(slug) })));
    await audit(pool, req.session!.userId, "tools.save");
    return reply.redirect("/admin/tools?saved=1", 303);
  });
}
