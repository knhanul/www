// 누니 모아에서 보낸 글: 한 번 복사해 포탈의 초안으로 만든다. 그 뒤로 모아 쪽 주소나 자료를 다시 찾지 않는다.
import crypto from "node:crypto";
import type pg from "pg";
import { permissionsOf, type Perm } from "../auth/permissions.ts";
import { isUniqueViolation, one, rows, tx, type Queryable, type Row } from "../db.ts";
import { mediaIds, withoutImage } from "../lib/markdown.ts";
import { memoToMarkdown } from "../lib/memo-html.ts";
import { isDocumentName, UploadError, type Storage } from "../lib/storage.ts";
import { parseTags, slugify } from "../lib/text.ts";
import { insertPost } from "./posts.ts";

export const MAX_FILES = 40;
/** 모아가 보내는 파일 하나의 최대 크기. 모아의 올리기 한도(25MB)보다 조금 크게 둔다 */
export const MAX_FILE_BYTES = 30 * 1024 * 1024;
const MAX_BODY = 200_000;

export class TransferError extends Error {
  readonly statusCode: number;
  readonly code: string;
  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

// ---------- 연결 키 ----------
const hashOf = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const PREFIX = "nuni_portal_";

/** 새 키를 만든다. 전에 만든 키는 바로 못 쓰게 된다 */
export async function issueKey(db: Queryable, userId: string): Promise<string> {
  const token = PREFIX + crypto.randomBytes(32).toString("base64url");
  await db.query(
    `INSERT INTO moa_keys (user_id, token_hash) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET token_hash = $2, created_at = now(), last_used_at = NULL`,
    [userId, hashOf(token)],
  );
  return token;
}

export interface Sender {
  userId: string;
  nickname: string | null;
  perms: Perm[];
}
export async function senderOf(db: Queryable, authorization: string | undefined): Promise<Sender | null> {
  const token = /^Bearer (\S{20,200})$/.exec(authorization ?? "")?.[1];
  if (!token?.startsWith(PREFIX)) return null;
  const u = await one(db, `UPDATE moa_keys k SET last_used_at = now() FROM users u WHERE u.id = k.user_id AND k.token_hash = $1 RETURNING u.id, u.nickname, u.brand_role, u.platform_admin`, [hashOf(token)]);
  return u && { userId: u.id, nickname: u.nickname, perms: permissionsOf(u.brand_role, u.platform_admin) };
}

// ---------- 전송 ----------
interface FileInput {
  ref: string;
  filename: string;
  mime: string;
  size: number;
  sha256: string;
}
export interface TransferInput {
  key: string;
  title: string;
  html: string;
  tags: string[];
  cover: string | null;
  files: FileInput[];
}

export function readTransfer(v: unknown): TransferInput {
  const bad = (m: string) => new TransferError(400, "invalid", m);
  if (!v || typeof v !== "object") throw bad("JSON 본문이 필요합니다.");
  const o = v as Record<string, unknown>;
  const text = (x: unknown, name: string, max: number, min = 1): string => {
    if (typeof x !== "string" || x.trim().length < min || x.length > max) throw bad(`${name} 값을 확인해 주세요.`);
    return x.replace(/\0/g, "").trim();
  };
  const array = (x: unknown, name: string, max: number): unknown[] => {
    if (x === undefined) return [];
    if (!Array.isArray(x) || x.length > max) throw bad(`${name} 값을 확인해 주세요.`);
    return x;
  };
  const files = array(o.files, "files", MAX_FILES).map((x): FileInput => {
    const f = (x ?? {}) as Record<string, unknown>;
    const sha256 = text(f.sha256, "files.sha256", 64, 64).toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha256) || !Number.isSafeInteger(f.size) || (f.size as number) < 0) throw bad("files 의 size 와 sha256 을 확인해 주세요.");
    const filename = text(f.filename, "files.filename", 255).split(/[/\\]/).pop()!.replace(/[\p{Cc}\p{Cf}<>:"|?*]/gu, "_").slice(-150) || "file";
    return { ref: text(f.ref, "files.ref", 100), filename, mime: typeof f.mime === "string" ? f.mime.toLowerCase() : "", size: f.size as number, sha256 };
  });
  if (new Set(files.map((f) => f.ref)).size !== files.length) throw bad("files 의 ref 가 겹칩니다.");
  const cover = o.cover === undefined || o.cover === null ? null : text(o.cover, "cover", 100);
  if (cover && !files.some((f) => f.ref === cover)) throw bad("cover 가 files 에 없습니다.");
  return {
    key: text(o.key, "key", 100, 8),
    title: text(o.title, "title", 1000).replace(/\s+/g, " ").slice(0, 150),
    html: text(o.html ?? "", "html", 1_500_000, 0),
    tags: array(o.tags, "tags", 50).map((t) => text(t, "tags", 520)),
    cover,
    files,
  };
}

export const transferFiles = (db: Queryable, transferId: string) => rows(db, `SELECT * FROM moa_files WHERE transfer_id = $1 ORDER BY sort`, [transferId]);

/** 같은 키로 다시 보내면 처음 만든 전송을 그대로 돌려준다 */
export async function startTransfer(pool: pg.Pool, sender: Sender, v: TransferInput): Promise<{ transfer: Row; created: boolean }> {
  const payloadHash = hashOf(JSON.stringify([v.title, v.html, v.tags, v.cover, v.files]));
  const existing = async () => {
    const t = await one(pool, `SELECT * FROM moa_transfers WHERE user_id = $1 AND key = $2`, [sender.userId, v.key]);
    if (!t) return null;
    if (t.payload_hash !== payloadHash) throw new TransferError(409, "key_reused", "같은 전송 키로 다른 내용을 보냈습니다. 새로 보내려면 새 키를 쓰세요.");
    if (!t.post_id) throw new TransferError(410, "deleted", "포탈에서 지운 글입니다. 다시 보내려면 새 키를 쓰세요.");
    return { transfer: t, created: false };
  };
  const found = await existing();
  if (found) return found;

  const ids = new Map(v.files.map((f) => [f.ref, crypto.randomUUID() as string]));
  const memo = memoToMarkdown(v.html, v.title, (ref) => ids.has(ref) ? `/media/${ids.get(ref)}` : undefined);
  const unknown = memo.images.filter((r) => !ids.has(r));
  if (unknown.length) throw new TransferError(422, "files_missing", `본문에 있는 이미지 ${unknown.length}개가 files 에 없습니다.`);
  const isImage = (f: FileInput) => memo.images.includes(f.ref) || f.ref === v.cover || /^image\/(?!svg)/.test(f.mime);
  // 본문에 넣지 않고 붙이기만 한 사진은 글 끝에 보여 준다
  const loose = v.files.filter((f) => isImage(f) && !memo.images.includes(f.ref) && f.ref !== v.cover);
  const body = [memo.body, ...loose.map((f) => `![](/media/${ids.get(f.ref)})`)].filter(Boolean).join("\n\n");
  if (body.length > MAX_BODY) throw new TransferError(413, "too_long", "본문이 너무 깁니다.");
  // 폴더를 겸하는 태그(생활/여행)는 개인 분류이므로 옮기지 않는다
  const folders = v.tags.filter((t) => t.includes("/"));
  const notes = [...memo.notes, ...(folders.length ? [`폴더 태그 ${folders.length}개를 뺐습니다.`] : [])];

  const slug = slugify(v.title);
  const taken = slug && (await one(pool, `SELECT 1 FROM posts WHERE slug = $1 UNION ALL SELECT 1 FROM post_slugs WHERE slug = $1`, [slug]));
  const unique = crypto.randomUUID().slice(0, 8);
  try {
    const transfer = await tx(pool, async (c) => {
      const t = await one(c, `INSERT INTO moa_transfers (user_id, key, payload_hash, title, notes) VALUES ($1, $2, $3, $4, $5) RETURNING *`, [sender.userId, v.key, payloadHash, v.title, notes]);
      const postId = await insertPost(c, sender.userId, {
        title: v.title, slug: !slug ? unique : taken ? `${slug}-${unique}` : slug, summary: "", body, coverId: null, categoryId: null, seriesId: null, seriesNo: null,
        authorName: sender.nickname?.slice(0, 40) || "누니", allowComments: true, tags: parseTags(v.tags.filter((x) => !x.includes("/")).join(",")), itemIds: [],
      });
      for (const [i, f] of v.files.entries()) {
        const image = isImage(f);
        const error = !image && !isDocumentName(f.filename) ? "포탈에 붙일 수 없는 형식입니다." : f.size > MAX_FILE_BYTES ? "파일이 너무 큽니다." : "";
        await c.query(
          `INSERT INTO moa_files (id, transfer_id, ref, kind, is_cover, filename, size, sha256, state, error, sort) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [ids.get(f.ref), t!.id, f.ref, image ? "image" : "file", f.ref === v.cover, f.filename, f.size, f.sha256, error ? "failed" : "waiting", error, i],
        );
      }
      return (await one(c, `UPDATE moa_transfers SET post_id = $2 WHERE id = $1 RETURNING *`, [t!.id, postId]))!;
    });
    return { transfer, created: true };
  } catch (e) {
    // 같은 요청이 거의 동시에 두 번 온 경우. 먼저 만든 쪽을 돌려준다
    const other = isUniqueViolation(e) ? await existing() : null;
    if (!other) throw e;
    return other;
  }
}

export async function transferOf(db: Queryable, sender: Sender, id: string): Promise<Row> {
  const t = await one(db, `SELECT * FROM moa_transfers WHERE id = $1 AND user_id = $2`, [id, sender.userId]);
  if (!t) throw new TransferError(404, "not_found", "전송을 찾을 수 없습니다.");
  if (!t.post_id) throw new TransferError(410, "deleted", "포탈에서 지운 글입니다. 다시 보내려면 새 키를 쓰세요.");
  return t;
}

/** 파일 하나를 받는다. 보낸 쪽이 알린 크기·검증값과 다르면 받지 않고 이유를 남긴다 */
export async function receiveFile(pool: pg.Pool, storage: Storage, transfer: Row, ref: string, data: Buffer): Promise<void> {
  const f = await one(pool, `SELECT * FROM moa_files WHERE transfer_id = $1 AND ref = $2`, [transfer.id, ref]);
  if (!f) throw new TransferError(404, "unknown_file", "이 전송에 없는 파일입니다.");
  if (f.state === "received") return;
  if (f.state === "excluded") throw new TransferError(409, "excluded", "작성자가 이 파일을 빼기로 했습니다.");
  let img: Awaited<ReturnType<Storage["saveImage"]>> | null = null;
  let doc: Awaited<ReturnType<Storage["saveDocument"]>> | null = null;
  try {
    if (data.length !== f.size || crypto.createHash("sha256").update(data).digest("hex") !== f.sha256) throw new UploadError("보내는 중에 파일이 손상되었습니다. 다시 보내 주세요.");
    if (f.kind === "image") img = await storage.saveImage(f.id, data);
    else doc = await storage.saveDocument(f.id, f.filename, data);
  } catch (e) {
    if (!(e instanceof UploadError)) throw e;
    await pool.query(`UPDATE moa_files SET state = 'failed', error = $2 WHERE id = $1 AND state IN ('waiting', 'failed')`, [f.id, e.message]);
    throw new TransferError(e.statusCode, "file_rejected", e.message);
  }
  const kept = await tx(pool, async (c) => {
    // 글 저장과 겹치지 않게 글을 먼저 잠근다
    const post = await one(c, `SELECT id, body, cover_id, status FROM posts WHERE id = $1 FOR UPDATE`, [transfer.post_id]);
    const u = post && (await c.query(`UPDATE moa_files SET state = 'received', error = '' WHERE id = $1 AND state IN ('waiting', 'failed')`, [f.id]));
    if (!post || !u?.rowCount) return Boolean(post && (await one(c, `SELECT 1 FROM moa_files WHERE id = $1 AND state = 'received'`, [f.id])));
    if (img) {
      await c.query(`INSERT INTO assets (id, owner_id, filename, mime, size, width, height, sha256) VALUES ($1, $2, $3, 'image/webp', $4, $5, $6, $7)`, [f.id, transfer.user_id, f.filename, img.size, img.width, img.height, img.sha256]);
      const cover = f.is_cover && !post.cover_id && post.status === "draft";
      if (cover) await c.query(`UPDATE posts SET cover_id = $2, version = version + 1 WHERE id = $1`, [post.id, f.id]);
      if (cover || mediaIds(post.body).includes(f.id)) await c.query(`INSERT INTO asset_refs (asset_id, post_id) VALUES ($1, $2)`, [f.id, post.id]);
    } else {
      await c.query(`INSERT INTO post_files (id, post_id, filename, size, sha256, sort) VALUES ($1, $2, $3, $4, $5, $6)`, [f.id, post.id, f.filename, doc!.size, doc!.sha256, f.sort]);
    }
    return true;
  });
  if (kept) return;
  await (f.kind === "image" ? storage.removeImage(f.id) : storage.removeDocument(f.id));
  throw new TransferError(410, "deleted", "그사이 글이나 파일이 빠졌습니다.");
}

/** 아직 못 받은 파일을 작성자가 빼기로 한다 */
export function excludeFile(pool: pg.Pool, postId: string, fileId: string): Promise<boolean> {
  return tx(pool, async (c) => {
    const post = await one(c, `SELECT body FROM posts WHERE id = $1 FOR UPDATE`, [postId]);
    const u = await c.query(
      `UPDATE moa_files f SET state = 'excluded' FROM moa_transfers t WHERE f.id = $1 AND t.id = f.transfer_id AND t.post_id = $2 AND f.state IN ('waiting', 'failed')`,
      [fileId, postId],
    );
    if (!post || !u.rowCount) return false;
    await c.query(`UPDATE posts SET body = $2, version = version + 1, updated_at = now() WHERE id = $1`, [postId, withoutImage(post.body, fileId)]);
    return true;
  });
}

/** 글이 어디서 왔고 무엇이 빠졌는지. 직접 쓴 글이면 null */
export async function originOf(db: Queryable, postId: string): Promise<{ notes: string[]; pending: Row[] } | null> {
  const t = await one(db, `SELECT id, notes FROM moa_transfers WHERE post_id = $1`, [postId]);
  return t && { notes: t.notes, pending: await rows(db, `SELECT * FROM moa_files WHERE transfer_id = $1 AND state IN ('waiting', 'failed') ORDER BY sort`, [t.id]) };
}

/** 어디에도 쓰지 않게 된, 모아에서 받은 이미지를 지운다. 글을 지운 직후와 하루 한 번 부른다 */
export async function sweepImages(pool: pg.Pool, storage: Storage, onlyDeletedPosts = false): Promise<number> {
  const gone = await rows(
    pool,
    `DELETE FROM assets a USING moa_files f JOIN moa_transfers t ON t.id = f.transfer_id
      WHERE f.id = a.id AND (t.post_id IS NULL OR (NOT $1 AND a.created_at < now() - interval '7 days'))
        AND NOT EXISTS (SELECT 1 FROM asset_refs r WHERE r.asset_id = a.id)
        AND NOT EXISTS (SELECT 1 FROM posts p WHERE p.cover_id = a.id)
        AND NOT EXISTS (SELECT 1 FROM items i WHERE i.icon_id = a.id)
        AND NOT EXISTS (SELECT 1 FROM item_shots s WHERE s.asset_id = a.id)
      RETURNING a.id`,
    [onlyDeletedPosts],
  );
  await Promise.all(gone.map((a) => storage.removeImage(a.id)));
  return gone.length;
}
