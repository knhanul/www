// 서비스와 다운로드 프로그램, 배포 버전
import { one, rows, type Queryable, type Row } from "../db.ts";

export type Kind = "service" | "download";
export const KIND = {
  service: { label: "서비스", path: "/services" },
  download: { label: "다운로드", path: "/downloads" },
} as const;

export const itemPath = (i: Row): string => `${KIND[i.kind as Kind].path}/${encodeURIComponent(i.slug)}`;

export const publicItems = (db: Queryable, kind: Kind) =>
  rows(
    db,
    `SELECT i.*, r.version AS release_version, r.released_on FROM items i LEFT JOIN releases r ON r.id = i.current_release_id AND r.status = 'published'
      WHERE i.kind = $1 AND i.status = 'published' ORDER BY i.sort, i.created_at`,
    [kind],
  );

export const searchItems = (db: Queryable, q: string) => {
  const words = q.split(/\s+/).filter(Boolean).slice(0, 5).map((w) => `%${w.replace(/[\\%_]/g, "\\$&")}%`);
  return rows(db, `SELECT * FROM items WHERE status = 'published' AND (name || ' ' || tagline || ' ' || description) ILIKE ALL($1::text[]) ORDER BY kind DESC, sort LIMIT 10`, [words]);
};

export const getItem = (db: Queryable, kind: Kind, slug: string) => one(db, `SELECT * FROM items WHERE kind = $1 AND slug = $2`, [kind, slug]);
export const shotsOf = (db: Queryable, itemId: string) =>
  rows(db, `SELECT s.alt, a.id, a.width, a.height FROM item_shots s JOIN assets a ON a.id = s.asset_id WHERE s.item_id = $1 ORDER BY s.sort`, [itemId]);

export interface Release extends Row {
  files: Row[];
}
export async function releasesOf(db: Queryable, itemId: string, publicOnly: boolean): Promise<Release[]> {
  const list = await rows(db, `SELECT * FROM releases WHERE item_id = $1 ${publicOnly ? "AND status = 'published'" : ""} ORDER BY released_on DESC, created_at DESC`, [itemId]);
  const files = await rows(db, `SELECT * FROM release_files WHERE release_id = ANY($1::uuid[]) ORDER BY filename`, [list.map((r) => r.id)]);
  return list.map((r) => ({ ...r, files: files.filter((f) => f.release_id === r.id) }));
}
