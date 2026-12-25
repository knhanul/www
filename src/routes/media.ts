// 이미지와 배포 파일. 공개된 글·서비스가 쓰는 것만 외부에 열고, 매번 다시 확인하게 해 공개 취소가 바로 반영된다.
import fs from "node:fs";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Ctx } from "../app.ts";
import { can, isStaff } from "../auth/permissions.ts";
import { PUBLIC } from "../content/posts.ts";
import { one } from "../db.ts";
import { isUuid } from "../lib/text.ts";
import { messagePage } from "../views/public.ts";

export function mediaRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, storage } = ctx;

  async function image(req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply, og: boolean) {
    const { id } = req.params;
    const a = isUuid(id)
      ? await one(
          pool,
          `SELECT sha256, EXISTS (SELECT 1 FROM asset_refs r LEFT JOIN posts p ON p.id = r.post_id LEFT JOIN items i ON i.id = r.item_id
                   WHERE r.asset_id = a.id AND ((${PUBLIC}) OR i.status = 'published')) AS open FROM assets a WHERE id = $1`,
          [id],
        )
      : null;
    if (!a || !(a.open || isStaff(req.session))) return ctx.notFound(req, reply);
    const etag = `"${a.sha256.slice(0, 32)}${og ? "-og" : ""}"`;
    reply.header("cache-control", a.open ? "no-cache" : "private, no-store").header("etag", etag);
    if (req.headers["if-none-match"] === etag) return reply.code(304).send();
    return reply.type(og ? "image/jpeg" : "image/webp").send(await storage.readImage(id, og));
  }
  app.get<{ Params: { id: string } }>("/media/:id", (req, reply) => image(req, reply, false));
  app.get<{ Params: { id: string } }>("/media/:id/og.jpg", (req, reply) => image(req, reply, true));

  app.get<{ Params: { id: string } }>("/downloads/file/:id", async (req, reply) => {
    const f = isUuid(req.params.id)
      ? await one(
          pool,
          `SELECT f.*, r.status AS release_status, i.status AS item_status FROM release_files f JOIN releases r ON r.id = f.release_id JOIN items i ON i.id = r.item_id WHERE f.id = $1`,
          [req.params.id],
        )
      : null;
    const open = f?.release_status === "published" && f.item_status === "published";
    if (!f || !(open || can(req.session, "release"))) {
      if (f && (f.release_status === "withdrawn" || f.release_status === "published")) {
        return ctx.page(req, reply.code(410), messagePage("배포를 멈춘 파일입니다", "다운로드 목록에서 받을 수 있는 버전을 확인해 주세요.", { href: "/downloads", label: "다운로드 목록" }));
      }
      return ctx.notFound(req, reply);
    }
    const stream = fs.createReadStream(storage.releasePath(f.id));
    await new Promise((ok, fail) => stream.once("open", ok).once("error", fail));
    return reply
      .header("cache-control", open ? "no-cache" : "private, no-store")
      .header("content-length", f.size)
      .header("content-disposition", `attachment; filename="${f.filename.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(f.filename)}`)
      .type("application/octet-stream")
      .send(stream);
  });
}
