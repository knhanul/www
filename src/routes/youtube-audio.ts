// 유튜브 음원 추출: 작업을 맡기고, 진행 상태를 알려 주고, 결과를 한 번 보낸 뒤 지운다.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Ctx } from "../app.ts";
import { can } from "../auth/permissions.ts";
import { audit } from "../db.ts";
import { youtubeId } from "../ops/metube.ts";
import { openTools } from "../tools/index.ts";
import { readOptions, ToolError } from "../tools/types.ts";
import { youtubeAudio as tool } from "../tools/youtube-audio.ts";

const TYPES: Record<string, string> = { mp3: "audio/mpeg", m4a: "audio/mp4" };
type JobReq = FastifyRequest<{ Params: { id: string } }>;

export function youtubeAudioRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, metube } = ctx;
  void app.register(async (api) => {
    api.addHook("preHandler", async (req: FastifyRequest, reply: FastifyReply) => {
      reply.header("cache-control", "private, no-store");
      if (!req.session) throw new ToolError("로그인이 끝났습니다. 다시 로그인해 주세요.", 401);
      if (!can(req.session, tool.perm!)) throw new ToolError("이 도구를 쓸 권한이 없습니다.", 403);
      if (!(await openTools(pool, req.session)).includes(tool)) throw new ToolError("없는 도구입니다.", 404);
    });
    api.setErrorHandler((e: Error & { statusCode?: number }, req, reply) => {
      const known = e instanceof ToolError || (e.statusCode && e.statusCode < 500);
      if (!known) req.log.error({ err: e }, "youtube-audio");
      return reply.code(known ? e.statusCode! : 500).send({ error: e instanceof ToolError ? e.message : "처리하지 못했습니다. 잠시 뒤에 다시 시도해 주세요." });
    });

    api.post(`/tools/${tool.slug}/jobs`, async (req, reply) => {
      const { link, ...options } = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const video = typeof link === "string" ? youtubeId(link) : null;
      if (!video) throw new ToolError("유튜브 영상 주소가 아닙니다.");
      const o = readOptions(tool, options);
      const id = await metube.start(req.session!.userId, `https://www.youtube.com/watch?v=${video}`, { format: o.format!, quality: o.format === "mp3" ? o.quality! : "best" });
      await audit(pool, req.session!.userId, "tools.youtube-audio");
      return reply.code(202).send({ id });
    });
    api.get(`/tools/${tool.slug}/jobs/:id`, async (req: JobReq) => metube.state(req.params.id, req.session!.userId));
    api.delete(`/tools/${tool.slug}/jobs/:id`, async (req: JobReq, reply) => {
      await metube.cancel(req.params.id, req.session!.userId);
      return reply.code(204).send();
    });
    api.get(`/tools/${tool.slug}/jobs/:id/file`, async (req: JobReq, reply) => {
      const f = await metube.file(req.params.id, req.session!.userId);
      if (f.size) reply.header("content-length", f.size);
      // 이름은 브라우저가 영상 제목으로 붙인다
      return reply.type(TYPES[f.ext] ?? "application/octet-stream").header("content-disposition", `attachment; filename="audio.${f.ext}"`).header("x-tool-ext", f.ext).send(f.stream);
    });
  });
}
