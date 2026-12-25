// 글 조회와 저장. 외부에 보이는 조회는 모두 PUBLIC 조건을 거친다.
import type pg from "pg";
import { one, rows, tx, type Queryable, type Row } from "../db.ts";
import { mediaIds } from "../lib/markdown.ts";

export const PUBLIC = `p.status = 'published' AND p.published_at <= now()`;
const CARD = `p.id, p.slug, p.title, p.summary, p.body, p.cover_id, p.author_name, p.published_at, p.updated_at, p.status, p.series_no,
  a.width AS cover_w, a.height AS cover_h, c.name AS category, c.slug AS category_slug`;
const FROM = `FROM posts p LEFT JOIN assets a ON a.id = p.cover_id LEFT JOIN categories c ON c.id = p.category_id`;
export const PAGE_SIZE = 10;

export const like = (q: string) => `%${q.replace(/[\\%_]/g, "\\$&")}%`;

export interface ListFilter {
  category?: string;
  tag?: string;
  q?: string;
  page?: number;
}

export async function listPublic(db: Queryable, f: ListFilter): Promise<{ posts: Row[]; total: number }> {
  const where = [PUBLIC];
  const params: unknown[] = [];
  const add = (sql: (n: string) => string, v: unknown) => {
    params.push(v);
    where.push(sql(`$${params.length}`));
  };
  if (f.category) add((n) => `c.slug = ${n}`, f.category);
  if (f.tag) add((n) => `EXISTS (SELECT 1 FROM post_tags t WHERE t.post_id = p.id AND t.tag = ${n})`, f.tag);
  for (const word of (f.q ?? "").split(/\s+/).filter(Boolean).slice(0, 5)) {
    add((n) => `(p.title ILIKE ${n} OR p.summary ILIKE ${n} OR p.body ILIKE ${n} OR EXISTS (SELECT 1 FROM post_tags t WHERE t.post_id = p.id AND t.tag ILIKE ${n}))`, like(word));
  }
  const cond = where.join(" AND ");
  const total = (await one(db, `SELECT count(*) AS n ${FROM} WHERE ${cond}`, params))!.n as number;
  const posts = await rows(db, `SELECT ${CARD} ${FROM} WHERE ${cond} ORDER BY p.published_at DESC, p.id LIMIT ${PAGE_SIZE} OFFSET ${((f.page ?? 1) - 1) * PAGE_SIZE}`, params);
  return { posts, total };
}

export const latestPublic = (db: Queryable, limit: number, exclude: string[] = []) =>
  rows(db, `SELECT ${CARD} ${FROM} WHERE ${PUBLIC} AND NOT (p.id = ANY($2::uuid[])) ORDER BY p.published_at DESC, p.id LIMIT $1`, [limit, exclude]);

export const publicByIds = (db: Queryable, ids: string[]) =>
  rows(db, `SELECT ${CARD} ${FROM} WHERE ${PUBLIC} AND p.id = ANY($1::uuid[]) ORDER BY array_position($1::uuid[], p.id)`, [ids]);

export async function getPost(db: Queryable, by: "id" | "slug", value: string): Promise<Row | null> {
  return one(
    db,
    `SELECT p.*, a.width AS cover_w, a.height AS cover_h, c.name AS category, c.slug AS category_slug,
            (${PUBLIC}) IS TRUE AS is_public,
            coalesce((SELECT array_agg(tag ORDER BY tag) FROM post_tags WHERE post_id = p.id), '{}') AS tags,
            coalesce((SELECT array_agg(item_id) FROM post_items WHERE post_id = p.id), '{}') AS item_ids
     ${FROM} WHERE p.${by} = $1`,
    [value],
  );
}

/** 공개했던 예전 주소 → 지금 주소 */
export async function movedTo(db: Queryable, slug: string): Promise<string | null> {
  return (await one(db, `SELECT p.slug FROM post_slugs s JOIN posts p ON p.id = s.post_id WHERE s.slug = $1 AND ${PUBLIC}`, [slug]))?.slug ?? null;
}

export const seriesPosts = (db: Queryable, seriesId: number) =>
  rows(db, `SELECT p.id, p.slug, p.title, p.series_no, p.published_at ${FROM} WHERE ${PUBLIC} AND p.series_id = $1 ORDER BY p.series_no NULLS LAST, p.published_at`, [seriesId]);

/** 시리즈가 아닌 글에서 이어 볼 글: 바로 앞에 쓴 글, 없으면 가장 최근 글 */
export async function nextToRead(db: Queryable, post: Row): Promise<Row | null> {
  return one(
    db,
    `SELECT ${CARD} ${FROM} WHERE ${PUBLIC} AND p.id <> $1 ORDER BY (p.published_at <= $2) DESC, p.published_at DESC LIMIT 1`,
    [post.id, post.published_at ?? new Date()],
  );
}

export const publicSeries = (db: Queryable) =>
  rows(
    db,
    `SELECT s.*, count(p.id) AS n, max(p.published_at) AS last_at FROM series s JOIN posts p ON p.series_id = s.id AND ${PUBLIC}
      WHERE s.is_public GROUP BY s.id ORDER BY s.sort, s.id`,
  );

/** 글과 연결된 공개 서비스·다운로드 */
export const itemsOfPost = (db: Queryable, postId: string) =>
  rows(db, `SELECT i.* FROM post_items pi JOIN items i ON i.id = pi.item_id WHERE pi.post_id = $1 AND i.status = 'published' ORDER BY i.kind DESC, i.sort`, [postId]);
export const postsOfItem = (db: Queryable, itemId: string) =>
  rows(db, `SELECT ${CARD} ${FROM} JOIN post_items pi ON pi.post_id = p.id WHERE pi.item_id = $1 AND ${PUBLIC} ORDER BY p.published_at DESC LIMIT 10`, [itemId]);

export interface PostInput {
  title: string;
  slug: string;
  summary: string;
  body: string;
  coverId: string | null;
  categoryId: number | null;
  seriesId: number | null;
  seriesNo: number | null;
  authorName: string;
  allowComments: boolean;
  tags: string[];
  itemIds: string[];
}

export class ConflictError extends Error {}

async function saveRelations(c: Queryable, id: string, v: PostInput) {
  await c.query(`DELETE FROM post_tags WHERE post_id = $1`, [id]);
  await c.query(`INSERT INTO post_tags (post_id, tag) SELECT $1, unnest($2::text[])`, [id, v.tags]);
  await c.query(`DELETE FROM post_items WHERE post_id = $1`, [id]);
  await c.query(`INSERT INTO post_items (post_id, item_id) SELECT $1, id FROM items WHERE id = ANY($2::uuid[])`, [id, v.itemIds]);
  await c.query(`DELETE FROM asset_refs WHERE post_id = $1`, [id]);
  await c.query(`INSERT INTO asset_refs (asset_id, post_id) SELECT id, $1 FROM assets WHERE id = ANY($2::uuid[])`, [id, [...mediaIds(v.body), ...(v.coverId ? [v.coverId] : [])]]);
}

export async function insertPost(c: Queryable, userId: string, v: PostInput): Promise<string> {
  const r = await one(
    c,
    `INSERT INTO posts (slug, title, summary, body, cover_id, category_id, series_id, series_no, author_id, author_name, allow_comments)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [v.slug, v.title, v.summary, v.body, v.coverId, v.categoryId, v.seriesId, v.seriesNo, userId, v.authorName, v.allowComments],
  );
  await saveRelations(c, r!.id, v);
  return r!.id as string;
}
export const createPost = (pool: pg.Pool, userId: string, v: PostInput): Promise<string> => tx(pool, (c) => insertPost(c, userId, v));

/** version 이 다르면 다른 곳에서 먼저 저장한 것이므로 덮어쓰지 않는다 */
export function updatePost(pool: pg.Pool, id: string, version: number, v: PostInput): Promise<void> {
  return tx(pool, async (c) => {
    const prev = await one(c, `SELECT slug, status FROM posts WHERE id = $1 AND version = $2 FOR UPDATE`, [id, version]);
    if (!prev) throw new ConflictError("version");
    await c.query(
      `UPDATE posts SET slug = $2, title = $3, summary = $4, body = $5, cover_id = $6, category_id = $7, series_id = $8, series_no = $9,
              author_name = $10, allow_comments = $11, version = version + 1, updated_at = now() WHERE id = $1`,
      [id, v.slug, v.title, v.summary, v.body, v.coverId, v.categoryId, v.seriesId, v.seriesNo, v.authorName, v.allowComments],
    );
    await c.query(`DELETE FROM post_slugs WHERE slug = $1`, [v.slug]);
    if (prev.slug !== v.slug && prev.status !== "draft") await c.query(`INSERT INTO post_slugs (slug, post_id) VALUES ($1, $2)`, [prev.slug, id]);
    await saveRelations(c, id, v);
  });
}
