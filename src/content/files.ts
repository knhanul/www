// 글에 붙은 문서와, 공개하기 전에 글의 파일이 모두 온전한지 확인하기
import crypto from "node:crypto";
import { one, rows, type Queryable, type Row } from "../db.ts";
import type { Storage } from "../lib/storage.ts";

export const MAX_POST_FILES = 40;
export const filesOf = (db: Queryable, postId: string) => rows(db, `SELECT * FROM post_files WHERE post_id = $1 ORDER BY sort, created_at`, [postId]);

export async function addFile(db: Queryable, storage: Storage, postId: string, filename: string, data: Buffer): Promise<string> {
  const id = crypto.randomUUID();
  const { size, sha256 } = await storage.saveDocument(id, filename, data);
  try {
    await db.query(`INSERT INTO post_files (id, post_id, filename, size, sha256, sort) VALUES ($1, $2, $3, $4, $5, (SELECT coalesce(max(sort), 0) + 1 FROM post_files WHERE post_id = $2))`, [id, postId, filename, size, sha256]);
  } catch (e) {
    await storage.removeDocument(id);
    throw e;
  }
  return id;
}
export async function removeFile(db: Queryable, storage: Storage, postId: string, id: string): Promise<Row | null> {
  const f = await one(db, `DELETE FROM post_files WHERE id = $1 AND post_id = $2 RETURNING *`, [id, postId]);
  if (f) await storage.removeDocument(id);
  return f;
}

/** 저장소에서 사라졌거나 바뀐 파일 이름 */
export async function brokenFiles(db: Queryable, storage: Storage, postId: string): Promise<string[]> {
  const [images, files] = await Promise.all([
    rows(db, `SELECT DISTINCT a.id, a.filename, a.sha256 FROM asset_refs r JOIN assets a ON a.id = r.asset_id WHERE r.post_id = $1`, [postId]),
    filesOf(db, postId),
  ]);
  const broken: string[] = [];
  for (const a of images) if (!(await storage.imageIntact(a.id, a.sha256))) broken.push(a.filename);
  for (const f of files) if (!(await storage.documentIntact(f.id, f.sha256))) broken.push(f.filename);
  return broken;
}
