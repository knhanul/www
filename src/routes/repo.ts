// 누니 저장소에서 프로그램 가져오기: 고른 버전을 포탈에 복사해 비공개 초안으로 둔다. 공개는 기존 검토 순서를 따른다.
import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Ctx } from "../app.ts";
import { RepoError, type RepoProgram } from "../content/repo.ts";
import { audit, isUniqueViolation, one, rows, tx, type Row } from "../db.ts";
import { UploadError } from "../lib/storage.ts";
import { isUuid, slugify } from "../lib/text.ts";
import * as V from "../views/repo.ts";
import { need } from "./admin.ts";
import { formOf, list, str } from "./forms.ts";

const BASE = "/admin/downloads/repo";
const plain = (s: string) => s.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export function repoRoutes(app: FastifyInstance, ctx: Ctx) {
  const { repo, pool, storage, cfg } = ctx;
  const release = { preHandler: need(ctx, "release") };

  async function show(req: FastifyRequest, reply: FastifyReply, error = "", known: RepoProgram[] | null = null) {
    let programs = known;
    let status = error ? 409 : 200;
    if (!programs) {
      try {
        programs = await repo.programs();
      } catch (e) {
        if (!(e instanceof RepoError)) throw e;
        error ||= e.message;
        status = repo.enabled ? 502 : 200;
      }
    }
    const items = await rows(pool, `SELECT id, name, slug FROM items WHERE kind = 'download' ORDER BY sort, created_at`);
    const have = await rows(pool, `SELECT f.sha256, r.id, r.item_id, r.version FROM release_files f JOIN releases r ON r.id = f.release_id`);
    const bySha = new Map<string, Row>(have.map((h) => [h.sha256, h]));
    const views = (programs ?? []).map((program) => {
      const seen = program.releases.flatMap((r) => r.files).map((f) => bySha.get(f.sha256)).find(Boolean);
      const names = [plain(program.name), plain(program.slug)].filter(Boolean);
      const target = seen?.item_id ?? items.find((i) => names.includes(plain(i.name)) || names.includes(plain(i.slug)))?.id ?? "";
      return { program, target: String(target), imported: new Map(program.releases.flatMap((r) => { const h = r.files.map((f) => bySha.get(f.sha256)).find(Boolean); return h ? [[r.id, String(h.id)] as [number, string]] : []; })) };
    });
    return ctx.page(req, reply.code(status), V.repoPage({ session: req.session!, enabled: repo.enabled, loaded: programs !== null, programs: views, items, error, maxBytes: cfg.maxReleaseBytes }));
  }

  app.get(BASE, release, (req, reply) => show(req, reply));

  app.post(BASE, release, async (req, reply) => {
    const f = formOf(req);
    const to = str(f, "item", 40);
    const picked = new Set(list(f, "file").map(Number));
    let programs: RepoProgram[] | null = null;
    const saved: string[] = [];
    try {
      // 이름과 검증값은 화면이 아니라 저장소가 지금 알려 주는 값을 쓴다
      programs = await repo.programs();
      const program = programs.find((p) => p.releases.some((r) => r.id === Number(str(f, "release", 20))));
      const source = program?.releases.find((r) => r.id === Number(str(f, "release", 20)));
      if (!program || !source) return show(req, reply, "저장소에서 그 버전을 찾지 못했습니다. 목록을 다시 확인해 주세요.", programs);
      const files = source.files.filter((x) => picked.has(x.id) && x.supported);
      if (!files.length) return show(req, reply, "가져올 설치 파일을 하나 이상 골라 주세요.", programs);
      if (new Set(files.map((x) => x.name)).size !== files.length) return show(req, reply, "이름이 같은 파일은 함께 가져올 수 없습니다.", programs);
      const item = isUuid(to) ? await one(pool, `SELECT id, name FROM items WHERE id = $1 AND kind = 'download'`, [to]) : null;
      if (!item && to !== "new") return show(req, reply, "어느 프로그램에 넣을지 골라 주세요.", programs);
      const duplicate = `${item?.name ?? program.name}에 ${source.version} 버전이 이미 있습니다. 새로 받으려면 그 초안을 먼저 지워 주세요.`;
      if (item && (await one(pool, `SELECT 1 FROM releases WHERE item_id = $1 AND version = $2`, [item.id, source.version]))) return show(req, reply, duplicate, programs);

      const got: { id: string; name: string; size: number; sha256: string }[] = [];
      for (const x of files) {
        const id = crypto.randomUUID();
        got.push({ id, name: x.name, ...(await storage.saveRelease(id, x.name, await repo.file(x.id), cfg.maxReleaseBytes, x.sha256)) });
        saved.push(id);
      }
      let releaseId: string;
      try {
        releaseId = await tx(pool, async (c) => {
          let itemId = item?.id as string | undefined;
          if (!itemId) {
            const base = slugify(program.slug) || slugify(program.name) || `program-${program.id}`;
            const slug = (await one(c, `SELECT 1 FROM items WHERE kind = 'download' AND slug = $1`, [base])) ? `${base.slice(0, 70)}-${crypto.randomUUID().slice(0, 6)}` : base;
            const made = await one(
              c,
              `INSERT INTO items (kind, slug, name, description, os, sort) VALUES ('download', $1, $2, $3, $4, (SELECT coalesce(max(sort), 0) + 1 FROM items WHERE kind = 'download')) RETURNING id`,
              [slug, program.name, program.description, program.platforms.join(", ").slice(0, 100)],
            );
            itemId = made!.id as string;
            await audit(c, req.session!.userId, "item.create", itemId, { name: program.name });
          }
          const r = await one(c, `INSERT INTO releases (item_id, version, released_on, changelog) VALUES ($1, $2, $3, $4) RETURNING id`, [itemId, source.version, source.day, source.notes]);
          for (const g of got) await c.query(`INSERT INTO release_files (id, release_id, filename, size, sha256) VALUES ($1, $2, $3, $4, $5)`, [g.id, r!.id, g.name, g.size, g.sha256]);
          await audit(c, req.session!.userId, "release.import", r!.id, { name: item?.name ?? program.name, version: source.version });
          return r!.id as string;
        });
      } catch (e) {
        throw isUniqueViolation(e) ? new RepoError(duplicate) : e;
      }
      saved.length = 0;
      return reply.redirect(`/admin/releases/${releaseId}`, 303);
    } catch (e) {
      if (e instanceof RepoError || e instanceof UploadError) return show(req, reply, e.message, programs);
      // 받는 도중 연결이 끊긴 경우
      if (e instanceof Error && /terminated|aborted|timeout/i.test(`${e.name} ${e.message}`)) return show(req, reply, "파일을 받다가 연결이 끊겼습니다. 다시 시도해 주세요.", programs);
      throw e;
    } finally {
      await Promise.all(saved.map((id) => storage.removeRelease(id)));
    }
  });
}
