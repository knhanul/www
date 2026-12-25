// 누니 모아가 부르는 API. 브라우저 세션이 아니라 사용자가 만든 연결 키로 확인한다. 약속은 docs/moa-publish.md
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Ctx } from "../app.ts";
import { MAX_FILE_BYTES, readTransfer, receiveFile, senderOf, startTransfer, sweepImages, TransferError, transferFiles, transferOf, type Sender } from "../content/moa.ts";
import { audit, one, tx, type Row } from "../db.ts";
import { isUuid } from "../lib/text.ts";

declare module "fastify" {
  interface FastifyRequest {
    sender: Sender | null;
  }
  interface FastifyContextConfig {
    /** 세션·CSRF 대신 연결 키로 확인하는 경로 */
    keyAuth?: boolean;
  }
}

export function moaRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, storage, cfg } = ctx;
  app.decorateRequest("sender", null);

  void app.register(async (api) => {
    api.setErrorHandler((e: Error & { statusCode?: number; code?: string }, req, reply) => {
      const status = e.statusCode && e.statusCode >= 400 && e.statusCode < 500 ? e.statusCode : 500;
      if (status === 500) req.log.error({ err: e }, "moa api");
      if (status === 413) reply.header("connection", "close");
      const code = e instanceof TransferError ? e.code : status === 500 ? "server" : status === 413 ? "too_large" : status === 429 ? "too_many" : "invalid";
      return reply.code(status).send({ error: code, message: status === 500 ? "처리하지 못했습니다. 잠시 후 다시 보내 주세요." : e.message });
    });
    // 본문을 읽기 전에 키부터 확인한다
    api.addHook("onRequest", async (req, reply) => {
      reply.header("cache-control", "no-store");
      req.sender = await senderOf(pool, req.headers.authorization);
      if (!req.sender) throw new TransferError(401, "key", "연결 키가 올바르지 않습니다. 포탈에서 새 키를 만들어 주세요.");
      if (!req.sender.perms.includes("write")) throw new TransferError(403, "permission", "포탈에 글을 쓸 권한이 없습니다.");
    });
    api.addContentTypeParser("application/octet-stream", { parseAs: "buffer" }, (_req, body, done) => done(null, body));

    const config = { keyAuth: true, rateLimit: { max: 240, timeWindow: "1 minute" } };
    type IdReq = FastifyRequest<{ Params: { id: string } }>;
    const load = (req: IdReq) => {
      if (!isUuid(req.params.id)) throw new TransferError(404, "not_found", "전송을 찾을 수 없습니다.");
      return transferOf(pool, req.sender!, req.params.id);
    };
    async function receipt(t: Row) {
      const files = await transferFiles(pool, t.id);
      return {
        id: t.id,
        ready: files.every((f) => f.state === "received" || f.state === "excluded"),
        editUrl: `${cfg.publicOrigin}/admin/posts/${t.post_id}`,
        notes: t.notes,
        files: files.map((f) => ({ ref: f.ref, filename: f.filename, state: f.state, ...(f.error ? { error: f.error } : {}) })),
      };
    }

    api.get("/me", { config }, async (req) => ({ nickname: req.sender!.nickname }));
    api.post("/transfers", { config, bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => {
      const { transfer, created } = await startTransfer(pool, req.sender!, readTransfer(req.body));
      if (created) await audit(pool, req.sender!.userId, "moa.receive", transfer.post_id, { title: transfer.title });
      return reply.code(created ? 201 : 200).send(await receipt(transfer));
    });
    api.get<{ Params: { id: string } }>("/transfers/:id", { config }, async (req) => receipt(await load(req)));
    api.put<{ Params: { id: string; ref: string } }>("/transfers/:id/files/:ref", { config, bodyLimit: MAX_FILE_BYTES }, async (req: FastifyRequest<{ Params: { id: string; ref: string } }>, _reply: FastifyReply) => {
      const t = await load(req);
      if (!Buffer.isBuffer(req.body)) throw new TransferError(415, "invalid", "파일은 application/octet-stream 으로 보내 주세요.");
      await receiveFile(pool, storage, t, req.params.ref, req.body);
      return receipt(t);
    });
    // 보내다 만 전송만 거둘 수 있다. 다 받은 뒤의 초안은 포탈의 글이므로 모아가 지우지 못한다
    api.delete<{ Params: { id: string } }>("/transfers/:id", { config }, async (req) => {
      const t = await load(req);
      const files = await tx(pool, async (c) => {
        const post = await one(c, `SELECT status FROM posts WHERE id = $1 FOR UPDATE`, [t.post_id]);
        const pending = await one(c, `SELECT 1 FROM moa_files WHERE transfer_id = $1 AND state IN ('waiting', 'failed')`, [t.id]);
        if (post?.status !== "draft" || !pending) throw new TransferError(409, "finished", "이미 포탈로 옮긴 글입니다. 포탈에서 지워 주세요.");
        const r = await c.query(`DELETE FROM post_files WHERE post_id = $1 RETURNING id`, [t.post_id]);
        await c.query(`DELETE FROM posts WHERE id = $1`, [t.post_id]);
        return r.rows;
      });
      await Promise.all(files.map((f) => storage.removeDocument(f.id)));
      await sweepImages(pool, storage, true);
      await audit(pool, req.sender!.userId, "moa.cancel", t.post_id, { title: t.title });
      return { cancelled: true };
    });
  }, { prefix: "/api/moa" });
}
