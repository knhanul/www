// 관리 화면: 서비스·다운로드 등록과 배포 버전
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Readable } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Ctx } from "../app.ts";
import { highlightsOf, itemPath, KIND, MAX_HIGHLIGHTS, parseHighlights, releasesOf, shotsOf, type Kind } from "../content/catalog.ts";
import { homeConfig } from "../content/home.ts";
import { postsOfItem } from "../content/posts.ts";
import { audit, isUniqueViolation, one, rows, tx, type Queryable, type Row } from "../db.ts";
import { ArchiveError, type Place } from "../lib/archive.ts";
import { foreignImages, mediaIds } from "../lib/markdown.ts";
import { fileKind, normalizeVersion, primaryFirst, shouldReplace, versionInName } from "../lib/release-name.ts";
import { RELEASE_EXTENSIONS, UploadError } from "../lib/storage.ts";
import { fileSize, isDate, isUuid, slugify } from "../lib/text.ts";
import * as A from "../views/admin.ts";
import { itemPage, messagePage } from "../views/public.ts";
import { need } from "./admin.ts";
import { formOf, link, list, pick, str, uuid, int, type Form } from "./forms.ts";

/** 올린 뒤에도 서버에 남겨 둘 공간 */
const KEEP_FREE = 2 * 1024 ** 3;
const VERSION_RULE = /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/;
const TRI = ["unknown", "yes", "no"] as const;

export function adminItemRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, storage, archive } = ctx;
  const release = { preHandler: need(ctx, "release") };
  const deny = (req: FastifyRequest, reply: FastifyReply, title: string, text: string, href: string) => ctx.page(req, reply.code(409), messagePage(title, text, { href, label: "돌아가기" }));

  /** 관리 주소. 공개 주소와 같은 이름을 쓴다: /admin/services, /admin/downloads */
  const adminPath = (kind: Kind) => `/admin${KIND[kind].path}`;
  const itemById = async (id: string) => (isUuid(id) ? one(pool, `SELECT * FROM items WHERE id = $1`, [id]) : null);
  const releaseById = async (id: string) =>
    isUuid(id) ? one(pool, `SELECT r.*, i.name, i.slug, i.kind, i.current_release_id FROM releases r JOIN items i ON i.id = r.item_id WHERE r.id = $1`, [id]) : null;
  const editPath = (i: Row) => `/admin/items/${i.id}`;

  async function readItem(f: Form, kind: Kind, id: string | null) {
    const errors: string[] = [];
    const name = str(f, "name", 60);
    if (!name) errors.push("이름을 입력해 주세요.");
    const v: Row = {
      slug: slugify(str(f, "slug", 60) || name) || crypto.randomUUID().slice(0, 8),
      name,
      tagline: str(f, "tagline", 120),
      description: str(f, "description", 20_000),
      icon_id: uuid(f, "icon_id"),
      access_note: str(f, "access_note", 200),
      contact_url: link(f, "contact_url", "문의 주소", errors),
      admin_note: str(f, "admin_note", 1000),
      ...(kind === "service"
        ? {
            highlights: str(f, "highlights", 4000),
            public_url: link(f, "public_url", "서비스 주소", errors),
            install_url: link(f, "install_url", "설치 진입 주소", errors),
            mobile_support: pick(f, "mobile_support", TRI),
            pwa_support: pick(f, "pwa_support", TRI),
          }
        : { os: str(f, "os", 100), install_guide: str(f, "install_guide", 10_000), terms: str(f, "terms", 10_000) }),
    };
    const { list: highlights, bad } = parseHighlights(v.highlights ?? "", "");
    if (bad.length) errors.push(`대표 콘텐츠는 제목으로 시작하고, 주소는 https:// 로 적어 주세요: ${bad[0]!.slice(0, 60)}`);
    if (highlights.length > MAX_HIGHLIGHTS) errors.push(`대표 콘텐츠는 ${MAX_HIGHLIGHTS}개까지 적을 수 있습니다.`);
    // 캡처 화면은 id 와 설명이 같은 순서로 온다
    const alts = Array.isArray(f.shot_alt) ? f.shot_alt : [f.shot_alt];
    const shots = list(f, "shot_id").map((sid, i) => ({ id: sid, alt: String(alts[i] ?? "").trim().slice(0, 200) })).filter((s) => isUuid(s.id));
    if (shots.some((s) => !s.alt)) errors.push("화면 이미지마다 설명을 적어 주세요.");
    const texts = [v.description, v.install_guide ?? "", v.terms ?? ""] as string[];
    if (texts.some((t) => foreignImages(t).length)) errors.push("포탈에 올리지 않은 이미지가 본문에 있습니다.");
    const used = [...new Set([...texts.flatMap(mediaIds), ...shots.map((s) => s.id), ...(v.icon_id ? [v.icon_id] : [])])];
    const have = await rows(pool, `SELECT id FROM assets WHERE id = ANY($1::uuid[])`, [used]);
    if (have.length !== used.length) errors.push("찾을 수 없는 이미지가 있습니다. 다시 올려 주세요.");
    if (await one(pool, `SELECT 1 FROM items WHERE kind = $1 AND slug = $2 AND id IS DISTINCT FROM $3`, [kind, v.slug, id])) errors.push(`주소 ‘${v.slug}’은(는) 이미 쓰고 있습니다.`);
    return { v, shots, used, errors };
  }
  async function saveImages(c: Queryable, id: string, shots: { id: string; alt: string }[], used: string[]) {
    await c.query(`DELETE FROM item_shots WHERE item_id = $1`, [id]);
    for (const [i, s] of shots.entries()) await c.query(`INSERT INTO item_shots (item_id, asset_id, alt, sort) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [id, s.id, s.alt, i]);
    await c.query(`DELETE FROM asset_refs WHERE item_id = $1`, [id]);
    await c.query(`INSERT INTO asset_refs (asset_id, item_id) SELECT unnest($2::uuid[]), $1`, [id, used]);
  }

  for (const kind of ["service", "download"] as Kind[]) {
    const base = adminPath(kind);
    app.get(base, release, async (req, reply) => {
      const items = await rows(pool, `SELECT i.*, r.version AS release_version FROM items i LEFT JOIN releases r ON r.id = i.current_release_id WHERE kind = $1 ORDER BY i.sort, i.created_at`, [kind]);
      return ctx.page(req, reply, A.itemList({ session: req.session!, kind, items }));
    });
    app.post(`${base}/order`, release, async (req, reply) => {
      const ids = list(formOf(req), "id").filter(isUuid);
      await pool.query(`UPDATE items SET sort = array_position($1::uuid[], id) WHERE id = ANY($1::uuid[]) AND kind = $2`, [ids, kind]);
      await audit(pool, req.session!.userId, "item.order", kind);
      return reply.redirect(base, 303);
    });
    app.get(`${base}/new`, release, async (req, reply) => ctx.page(req, reply, A.itemForm({ session: req.session!, kind, item: {}, shots: [], releases: [] })));
    app.post(`${base}/new`, release, async (req, reply) => {
      const { v, shots, used, errors } = await readItem(formOf(req), kind, null);
      if (!errors.length) {
        try {
          const id = await tx(pool, async (c) => {
            const cols = Object.keys(v);
            const r = await one(
              c,
              `INSERT INTO items (kind, sort, ${cols.join(", ")}) VALUES ($1, (SELECT coalesce(max(sort), 0) + 1 FROM items WHERE kind = $1), ${cols.map((_, i) => `$${i + 2}`).join(", ")}) RETURNING id`,
              [kind, ...Object.values(v)],
            );
            await saveImages(c, r!.id, shots, used);
            return r!.id as string;
          });
          await audit(pool, req.session!.userId, "item.create", id, { name: v.name });
          return reply.redirect(`/admin/items/${id}?saved=1`, 303);
        } catch (e) {
          if (!isUniqueViolation(e)) throw e;
          errors.push("같은 주소가 방금 만들어졌습니다. 주소를 바꿔 주세요.");
        }
      }
      return ctx.page(req, reply.code(422), A.itemForm({ session: req.session!, kind, item: v, shots, releases: [], errors }));
    });
  }

  app.get<{ Params: { id: string } }>("/admin/items/:id", release, async (req, reply) => {
    const item = await itemById(req.params.id);
    if (!item) return ctx.notFound(req, reply);
    const [shots, releases] = await Promise.all([shotsOf(pool, item.id), releasesOf(pool, item.id, false)]);
    const q = req.query as Form;
    return ctx.page(req, reply, A.itemForm({ session: req.session!, kind: item.kind, item, shots, releases, saved: "saved" in q }));
  });
  app.post<{ Params: { id: string } }>("/admin/items/:id", release, async (req, reply) => {
    const item = await itemById(req.params.id);
    if (!item) return ctx.notFound(req, reply);
    const f = formOf(req);
    const { v, shots, used, errors } = await readItem(f, item.kind, item.id);
    if (item.status === "published" && item.kind === "service" && !v.public_url) errors.push("공개 중인 서비스에는 주소가 필요합니다.");
    if (!errors.length) {
      const cols = Object.keys(v);
      const ok = await tx(pool, async (c) => {
        const r = await c.query(`UPDATE items SET ${cols.map((k, i) => `${k} = $${i + 3}`).join(", ")}, version = version + 1, updated_at = now() WHERE id = $1 AND version = $2`, [
          item.id,
          int(f, "version") ?? 0,
          ...Object.values(v),
        ]);
        if (r.rowCount) await saveImages(c, item.id, shots, used);
        return Boolean(r.rowCount);
      });
      if (ok) {
        await audit(pool, req.session!.userId, "item.update", item.id, { name: v.name });
        return reply.redirect(`${editPath(item)}?saved=1`, 303);
      }
      errors.push("다른 창에서 먼저 저장했습니다. 새로 고친 뒤 다시 저장해 주세요.");
    }
    return ctx.page(req, reply.code(422), A.itemForm({ session: req.session!, kind: item.kind, item: { ...item, ...v, version: int(f, "version") }, shots, releases: await releasesOf(pool, item.id, false), errors }));
  });

  app.get<{ Params: { id: string } }>("/admin/items/:id/preview", release, async (req, reply) => {
    const item = await itemById(req.params.id);
    if (!item) return ctx.notFound(req, reply);
    const [shots, posts, releases] = await Promise.all([shotsOf(pool, item.id), postsOfItem(pool, item.id), releasesOf(pool, item.id, true)]);
    return ctx.page(req, reply, { ...itemPage({ item, shots, posts, releases, highlights: await highlightsOf(item, ctx.weather, (await homeConfig(pool)).station), preview: A.itemPreviewBar(req.session!, item) }), admin: adminPath(item.kind) });
  });

  app.post<{ Params: { id: string } }>("/admin/items/:id/status", release, async (req, reply) => {
    const item = await itemById(req.params.id);
    if (!item) return ctx.notFound(req, reply);
    const publish = str(formOf(req), "to") === "published";
    if (publish && item.kind === "service" && !item.public_url) return deny(req, reply, "서비스 주소가 없습니다", "확인한 https 주소를 저장한 뒤 공개해 주세요.", editPath(item));
    await pool.query(`UPDATE items SET status = $2, version = version + 1, updated_at = now() WHERE id = $1`, [item.id, publish ? "published" : "hidden"]);
    await audit(pool, req.session!.userId, publish ? "item.publish" : "item.hide", item.id, { name: item.name });
    return reply.redirect(publish ? itemPath(item) : adminPath(item.kind), 303);
  });
  app.post<{ Params: { id: string } }>("/admin/items/:id/delete", release, async (req, reply) => {
    const item = await itemById(req.params.id);
    if (!item) return ctx.notFound(req, reply);
    if (item.status === "published") return deny(req, reply, "공개 중에는 지울 수 없습니다", "먼저 공개를 멈춰 주세요.", editPath(item));
    if (await one(pool, `SELECT 1 FROM releases WHERE item_id = $1`, [item.id])) return deny(req, reply, "등록한 버전이 있습니다", "배포 기록을 남기기 위해, 버전이 있는 프로그램은 지우지 않고 비공개로 둡니다.", editPath(item));
    await pool.query(`DELETE FROM items WHERE id = $1`, [item.id]);
    await audit(pool, req.session!.userId, "item.delete", item.id, { name: item.name });
    return reply.redirect(adminPath(item.kind), 303);
  });

  // ---------- 버전 ----------
  app.post<{ Params: { id: string } }>("/admin/items/:id/releases", release, async (req, reply) => {
    const item = await itemById(req.params.id);
    if (item?.kind !== "download") return ctx.notFound(req, reply);
    const f = formOf(req);
    const version = str(f, "version", 40);
    const day = str(f, "released_on", 10);
    if (!VERSION_RULE.test(version) || !isDate(day)) return deny(req, reply, "버전을 확인해 주세요", "버전은 1.2.0 처럼 영문·숫자로, 배포일은 날짜로 입력해 주세요.", editPath(item));
    try {
      const r = await one(pool, `INSERT INTO releases (item_id, version, released_on, changelog) VALUES ($1, $2, $3, $4) RETURNING id`, [item.id, version, day, str(f, "changelog", 20_000)]);
      await audit(pool, req.session!.userId, "release.create", r!.id, { name: item.name, version });
      return reply.redirect(`/admin/releases/${r!.id}`, 303);
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      return deny(req, reply, "이미 있는 버전입니다", `${version} 버전이 등록되어 있습니다.`, editPath(item));
    }
  });

  app.get<{ Params: { id: string } }>("/admin/releases/:id", release, async (req, reply) => {
    const r = await releaseById(req.params.id);
    if (!r) return ctx.notFound(req, reply);
    const files = await rows(pool, `SELECT * FROM release_files WHERE release_id = $1 ORDER BY filename`, [r.id]);
    return ctx.page(req, reply, A.releasePage({ session: req.session!, release: r, files: primaryFirst(files as (Row & { filename: string; is_primary: boolean })[]), error: str(req.query as Form, "error", 20) }));
  });

  app.post<{ Params: { id: string } }>("/admin/releases/:id", release, async (req, reply) => {
    const r = await releaseById(req.params.id);
    if (!r) return ctx.notFound(req, reply);
    const day = str(formOf(req), "released_on", 10);
    await pool.query(`UPDATE releases SET changelog = $2, released_on = $3 WHERE id = $1`, [r.id, str(formOf(req), "changelog", 20_000), isDate(day) ? day : r.released_on]);
    await audit(pool, req.session!.userId, "release.update", r.id, { name: r.name, version: r.version });
    return reply.redirect(`/admin/releases/${r.id}`, 303);
  });

  // 상태 이동: 초안 → 검토 → 공개 → 배포 중지 → (다시) 검토
  const MOVES: Record<string, { from: string[]; to: string }> = {
    review: { from: ["draft", "withdrawn"], to: "review" },
    back: { from: ["review"], to: "draft" },
    publish: { from: ["review"], to: "published" },
    withdraw: { from: ["published"], to: "withdrawn" },
    current: { from: ["published"], to: "published" },
  };
  /** 크기 제한은 없지만, 서버 디스크를 다 채워 다른 서비스까지 멈추게 하지는 않는다. 둘 수 있으면 빈 문자열 */
  async function noRoom(need: number): Promise<string> {
    const free = await storage.freeBytes();
    return free - need >= KEEP_FREE ? "" : `서버 디스크가 부족합니다. 파일은 ${fileSize(need)}인데 지금 받을 수 있는 크기는 ${fileSize(Math.max(0, free - KEEP_FREE))}입니다. 쓰지 않는 버전의 배포를 중지하거나 디스크를 정리한 뒤 다시 올려 주세요.`;
  }
  /** 배포를 멈춘 버전은 보관소의 원본이 온전할 때만 서버의 사본을 지운다 */
  async function dropCopies(id: string) {
    if (!archive.enabled) return;
    for (const f of await rows(pool, `SELECT * FROM release_files WHERE release_id = $1 AND archive_path IS NOT NULL`, [id])) {
      if (!(await archive.intact(f.archive_path, f.size, f.sha256))) continue;
      if (await one(pool, `SELECT 1 FROM releases WHERE id = $1 AND status = 'withdrawn'`, [id])) await storage.removeRelease(f.id);
    }
  }
  app.post<{ Params: { id: string } }>("/admin/releases/:id/status", release, async (req, reply) => {
    const r = await releaseById(req.params.id);
    const action = str(formOf(req), "action", 20);
    const move = Object.hasOwn(MOVES, action) ? MOVES[action]! : null;
    if (!r || !move) return ctx.notFound(req, reply);
    const back = (error = "") => reply.redirect(`/admin/releases/${r.id}${error && `?error=${error}`}`, 303);
    if (!move.from.includes(r.status)) return back("state");

    if (action === "review" || action === "publish") {
      const files = await rows(pool, `SELECT * FROM release_files WHERE release_id = $1`, [r.id]);
      if (!files.length) return back("nofile");
      if (action === "publish") {
        for (const f of files) {
          try {
            // 공개하는 파일은 서버의 사본과 보관소의 원본을 모두 갖춘다
            if (f.archive_path && archive.enabled && !fs.existsSync(storage.releasePath(f.id))) {
              if (await noRoom(f.size)) return back("space");
              await archive.fetch(f.archive_path, storage.releasePath(f.id), f.size, f.sha256);
            }
            if (!f.archive_path && archive.enabled && (await storage.verifyRelease(f.id, f.size, f.sha256))) {
              const at = await archive.store(f.id, storage.releasePath(f.id), { program: r.slug, version: r.version, filename: f.filename }, f.size, f.sha256);
              await pool.query(`UPDATE release_files SET archive_path = $2 WHERE id = $1`, [f.id, at]);
            }
          } catch (e) {
            if (!(e instanceof ArchiveError)) throw e;
            return back("archive");
          }
          if (!(await storage.verifyRelease(f.id, f.size, f.sha256))) {
            await audit(pool, req.session!.userId, "release.verify_failed", r.id, { name: r.name, version: r.version, file: f.filename });
            return back("verify");
          }
        }
      }
    }
    const moved = await tx(pool, async (c) => {
      const u = await c.query(`UPDATE releases SET status = $3, published_at = CASE WHEN $3 = 'published' THEN coalesce(published_at, now()) ELSE published_at END WHERE id = $1 AND status = $2`, [r.id, r.status, move.to]);
      if (!u.rowCount) return false;
      if (action === "publish") await c.query(`UPDATE release_files SET verified_at = now() WHERE release_id = $1`, [r.id]);
      // 새로 공개한 버전이 기본이 된다. 다만 지금 기본인 정식 버전보다 낮거나 시험판이면 그대로 둔다. 중지하면 기본 버전을 비우고, 이전 버전으로는 관리자가 직접 되돌린다.
      const now = action === "publish" ? await one(c, `SELECT r.version FROM items i JOIN releases r ON r.id = i.current_release_id WHERE i.id = $1 FOR UPDATE OF i`, [r.item_id]) : null;
      if (action === "current" || (action === "publish" && shouldReplace(now?.version ?? null, r.version))) await c.query(`UPDATE items SET current_release_id = $2, updated_at = now() WHERE id = $1`, [r.item_id, r.id]);
      if (action === "withdraw") await c.query(`UPDATE items SET current_release_id = NULL, updated_at = now() WHERE id = $1 AND current_release_id = $2`, [r.item_id, r.id]);
      return true;
    });
    if (!moved) return back("state");
    await audit(pool, req.session!.userId, `release.${action}`, r.id, { name: r.name, version: r.version });
    if (action === "withdraw") void dropCopies(r.id).catch((e: Error) => req.log.warn(`could not drop withdrawn copies: ${e.message}`));
    return back();
  });

  app.post<{ Params: { id: string } }>("/admin/releases/:id/delete", release, async (req, reply) => {
    const r = await releaseById(req.params.id);
    if (!r) return ctx.notFound(req, reply);
    // 한 번이라도 공개한 버전은 기록으로 남긴다
    if (r.published_at) return deny(req, reply, "공개했던 버전은 지울 수 없습니다", "배포 기록을 남기기 위해 배포 중지 상태로 둡니다.", `/admin/releases/${r.id}`);
    const files = await rows(pool, `DELETE FROM release_files WHERE release_id = $1 RETURNING id, archive_path`, [r.id]);
    await pool.query(`DELETE FROM releases WHERE id = $1`, [r.id]);
    for (const f of files) await discard(f.id, f.archive_path);
    await audit(pool, req.session!.userId, "release.delete", r.id, { name: r.name, version: r.version });
    return reply.redirect(`/admin/items/${r.item_id}`, 303);
  });

  /** 파일을 확인해 서버에 받고 보관소에 원본을 둔다. 보관소에 못 두면 아무것도 남기지 않는다 */
  async function receive(req: FastifyRequest, id: string, place: Place, expected = "") {
    const need = Number(req.headers["content-length"] ?? NaN);
    if (!Number.isSafeInteger(need)) throw new UploadError("파일 크기를 알 수 없어 받지 않았습니다.", 411);
    const lack = await noRoom(need);
    if (lack) throw new UploadError(lack, 409);
    const saved = await storage.saveRelease(id, place.filename, req.body as Readable, expected);
    const key = String((req.query as Form).upload ?? "");
    try {
      const step = (stage: string, done: number) => void (isUuid(key) && steps.set(key, { stage, done, total: saved.size }));
      return { ...saved, at: await archive.store(id, storage.releasePath(id), place, saved.size, saved.sha256, step) };
    } catch (e) {
      await storage.removeRelease(id);
      throw e;
    } finally {
      steps.delete(key);
    }
  }
  /** 다 받은 파일을 NAS 에 옮기고 확인하는 동안의 진행. 화면이 올릴 때 정한 번호로 물어본다 */
  const steps = new Map<string, { stage: string; done: number; total: number }>();
  app.get<{ Params: { key: string } }>("/admin/uploads/:key", release, async (req, reply) => reply.header("cache-control", "no-store").send(steps.get(req.params.key) ?? {}));
  const discard = async (id: string, at: string | null) => {
    await storage.removeRelease(id);
    await archive.remove(at);
  };

  // ---------- 여러 파일 한꺼번에 올리기 ----------
  const NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._+()-]*$/u;
  const NAME_RULE = "파일 이름에는 글자, 숫자, 공백, . _ + - ( ) 만 쓸 수 있습니다.";
  const programById = async (id: string) => (isUuid(id) ? one(pool, `SELECT id, name, slug FROM items WHERE id = $1 AND kind = 'download'`, [id]) : null);
  /** 그 버전에 이 파일을 넣을 수 없는 이유. 넣을 수 있으면 빈 문자열 */
  async function blocked(db: Queryable, itemId: string, version: string, filename: string): Promise<string> {
    const r = await one(db, `SELECT r.status, EXISTS (SELECT 1 FROM release_files f WHERE f.release_id = r.id AND f.filename = $3) AS has FROM releases r WHERE r.item_id = $1 AND r.version = $2`, [itemId, version, filename]);
    if (r && r.status !== "draft") return `${version} 버전은 초안이 아니어서 파일을 더할 수 없습니다.`;
    return r?.has ? `${version} 버전에 같은 이름의 파일이 있습니다.` : "";
  }

  /** 올리기 전에 이름만 보고 버전과 종류를 알려 준다 */
  app.post<{ Params: { id: string } }>("/admin/items/:id/analyze", release, async (req, reply) => {
    const item = await programById(req.params.id);
    if (!item) return reply.code(404).send({ error: "프로그램을 찾을 수 없습니다." });
    const names = ((req.body as { names?: unknown } | null)?.names ?? []) as unknown;
    if (!Array.isArray(names) || names.length > 30 || names.some((n) => typeof n !== "string")) return reply.code(422).send({ error: "한 번에 30개까지 올릴 수 있습니다." });
    const files = [];
    for (const raw of names as string[]) {
      const name = raw.normalize("NFC").trim();
      const version = versionInName(name) ?? "";
      const usable = RELEASE_EXTENSIONS.includes(path.extname(name).toLowerCase());
      const error = !usable ? `올릴 수 없는 형식입니다. (${RELEASE_EXTENSIONS.join(", ")})` : !NAME.test(name) || name.length > 150 ? NAME_RULE : "";
      files.push({ name, version, kind: usable ? fileKind(name).label : "", error, warning: !error && version ? await blocked(pool, item.id, version, name) : "" });
    }
    return { files };
  });

  // 배포 파일은 메모리에 올리지 않고 스트림으로 받는다
  void app.register(async (scope) => {
    scope.addContentTypeParser("application/octet-stream", (_req, payload, done) => done(null, payload));
    /** 파일을 확인해 저장하고, 고른 버전의 초안에 넣는다. 버전이 없으면 초안을 만든다 */
    scope.post<{ Params: { id: string } }>("/admin/items/:id/files", { ...release, bodyLimit: Number.MAX_SAFE_INTEGER }, async (req, reply) => {
      const item = await programById(req.params.id);
      if (!item) return reply.code(404).send({ error: "프로그램을 찾을 수 없습니다." });
      const q = req.query as Form;
      const filename = str(q, "name", 150).normalize("NFC");
      const version = normalizeVersion(str(q, "version", 40));
      if (!VERSION_RULE.test(version)) return reply.code(422).send({ error: "버전은 1.2.0 처럼 영문·숫자로 적어 주세요." });
      if (!NAME.test(filename)) return reply.code(422).send({ error: NAME_RULE });
      const why = await blocked(pool, item.id, version, filename);
      if (why) return reply.code(409).send({ error: why });
      const id = crypto.randomUUID();
      const { size, sha256, at } = await receive(req, id, { program: item.slug, version, filename });
      try {
        const releaseId = await tx(pool, async (c) => {
          const made = await one(c, `INSERT INTO releases (item_id, version, released_on) VALUES ($1, $2, (now() AT TIME ZONE 'Asia/Seoul')::date) ON CONFLICT (item_id, version) DO NOTHING RETURNING id`, [item.id, version]);
          // 받는 동안 상태가 바뀌었으면 넣지 않는다
          const r = await one(c, `SELECT id FROM releases WHERE item_id = $1 AND version = $2 FOR UPDATE`, [item.id, version]);
          const now = await blocked(c, item.id, version, filename);
          if (!r || now) throw Object.assign(new Error(now || "버전 상태가 바뀌어 파일을 넣지 않았습니다."), { statusCode: 409 });
          await c.query(`INSERT INTO release_files (id, release_id, filename, size, sha256, archive_path) VALUES ($1, $2, $3, $4, $5, $6)`, [id, r.id, filename, size, sha256, at]);
          if (made) await audit(c, req.session!.userId, "release.create", r.id, { name: item.name, version });
          await audit(c, req.session!.userId, "release.file_add", r.id, { name: item.name, version, file: filename, sha256 });
          return r.id as string;
        });
        return { id, release: releaseId, version, size, sha256 };
      } catch (e) {
        await discard(id, at);
        throw e;
      }
    });
    scope.post<{ Params: { id: string } }>("/admin/releases/:id/files", { ...release, bodyLimit: Number.MAX_SAFE_INTEGER }, async (req, reply) => {
      const r = await releaseById(req.params.id);
      if (!r) return reply.code(404).send({ error: "버전을 찾을 수 없습니다." });
      if (r.status !== "draft") return reply.code(409).send({ error: "초안 상태에서만 파일을 바꿀 수 있습니다." });
      const q = req.query as Form;
      const filename = str(q, "name", 150);
      if (!NAME.test(filename)) return reply.code(422).send({ error: NAME_RULE });
      if (await one(pool, `SELECT 1 FROM release_files WHERE release_id = $1 AND filename = $2`, [r.id, filename])) return reply.code(409).send({ error: "같은 이름의 파일이 있습니다. 먼저 지워 주세요." });
      const id = crypto.randomUUID();
      const { size, sha256, at } = await receive(req, id, { program: r.slug, version: r.version, filename }, str(q, "sha256", 64));
      try {
        // 받는 동안 상태가 바뀌었으면 넣지 않는다
        const ins = await pool.query(`INSERT INTO release_files (id, release_id, filename, size, sha256, archive_path) SELECT $1, id, $3, $4, $5, $6 FROM releases WHERE id = $2 AND status = 'draft'`, [id, r.id, filename, size, sha256, at]);
        if (!ins.rowCount) throw Object.assign(new Error("버전 상태가 바뀌어 파일을 넣지 않았습니다."), { statusCode: 409 });
      } catch (e) {
        await discard(id, at);
        throw e;
      }
      await audit(pool, req.session!.userId, "release.file_add", r.id, { name: r.name, version: r.version, file: filename, sha256 });
      return { id, size, sha256 };
    });
  });
  /** 방문자에게 가장 크게 보여 줄 파일 */
  app.post<{ Params: { id: string; file: string } }>("/admin/releases/:id/files/:file/primary", release, async (req, reply) => {
    const r = await releaseById(req.params.id);
    if (!r || !isUuid(req.params.file)) return ctx.notFound(req, reply);
    const name = await tx(pool, async (c) => {
      await c.query(`SELECT 1 FROM releases WHERE id = $1 FOR UPDATE`, [r.id]);
      const f = await one(c, `SELECT filename FROM release_files WHERE id = $1 AND release_id = $2`, [req.params.file, r.id]);
      if (!f) return null;
      await c.query(`UPDATE release_files SET is_primary = false WHERE release_id = $1 AND is_primary`, [r.id]);
      await c.query(`UPDATE release_files SET is_primary = true WHERE id = $1`, [req.params.file]);
      return f.filename as string;
    });
    if (name === null) return ctx.notFound(req, reply);
    await audit(pool, req.session!.userId, "release.primary", r.id, { name: r.name, version: r.version, file: name });
    return reply.redirect(`/admin/releases/${r.id}`, 303);
  });
  app.post<{ Params: { id: string; file: string } }>("/admin/releases/:id/files/:file/delete", release, async (req, reply) => {
    const r = await releaseById(req.params.id);
    if (!r || !isUuid(req.params.file)) return ctx.notFound(req, reply);
    if (r.status !== "draft") return reply.redirect(`/admin/releases/${r.id}?error=state`, 303);
    const d = await one(pool, `DELETE FROM release_files WHERE id = $1 AND release_id = $2 RETURNING archive_path`, [req.params.file, r.id]);
    if (d) await discard(req.params.file, d.archive_path);
    await audit(pool, req.session!.userId, "release.file_delete", r.id, { name: r.name, version: r.version });
    return reply.redirect(`/admin/releases/${r.id}`, 303);
  });
}
