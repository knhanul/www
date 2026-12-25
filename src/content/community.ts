// 회원 글, 댓글, 신고. 외부에 보이는 조회는 모두 state = 'public' 만 읽고, 그 상태는 review() 와 setComment() 만 만든다.
import type pg from "pg";
import { one, rows, tx, type Queryable, type Row } from "../db.ts";
import { mediaIds } from "../lib/markdown.ts";
import type { Storage } from "../lib/storage.ts";
import { like, PAGE_SIZE, PUBLIC } from "./posts.ts";

export const KINDS = {
  story: { label: "써 본 이야기", hint: "어떻게 썼는지, 무엇이 좋았고 아쉬웠는지 적어 주세요." },
  question: { label: "질문", hint: "하려던 일과 막힌 곳을 적으면 답하기 쉽습니다." },
  bug: { label: "오류 신고", hint: "무엇을 했을 때 어떻게 되었는지, 쓰는 기기와 프로그램 버전을 적어 주세요." },
  idea: { label: "개선 의견", hint: "지금 불편한 점과 바라는 모습을 적어 주세요." },
} as const;
export type ContributionKind = keyof typeof KINDS;
export const REASONS = { spam: "광고·도배", abuse: "욕설·비방", privacy: "개인정보 노출", rights: "저작권 침해", other: "그 밖의 이유" } as const;
export type Reason = keyof typeof REASONS;

export const MAX_TITLE = 100;
export const MAX_BODY = 20_000;
export const MAX_COMMENT = 2000;
export const MAX_MEMBER_IMAGES = 10;
const MAX_PENDING = 10;
const MAX_PENDING_COMMENTS = 30;
const MAX_DAILY_IMAGES = 40;

const nameOf = (t: string) => `CASE WHEN ${t}.author_id IS NULL THEN '탈퇴한 회원' ELSE coalesce(nullif(u.nickname, ''), '회원') END AS author`;
const SELECT = `SELECT c.*, ${nameOf("c")}, i.name AS item_name, i.kind AS item_kind, i.slug AS item_slug, (i.status = 'published') IS TRUE AS item_public,
  (SELECT count(*) FROM comments m WHERE m.contribution_id = c.id AND m.state = 'public') AS comments
  FROM contributions c LEFT JOIN users u ON u.id = c.author_id LEFT JOIN items i ON i.id = c.item_id`;

// ---------- 회원 글 ----------
export const getContribution = (db: Queryable, id: string) => one(db, `${SELECT} WHERE c.id = $1`, [id]);
export async function publicContributions(db: Queryable, kind: ContributionKind | null, page: number): Promise<{ list: Row[]; total: number }> {
  const [n, list] = await Promise.all([
    one(db, `SELECT count(*) AS n FROM contributions WHERE state = 'public' AND ($1::text IS NULL OR kind = $1)`, [kind]),
    rows(db, `${SELECT} WHERE c.state = 'public' AND ($1::text IS NULL OR c.kind = $1) ORDER BY c.published_at DESC, c.id LIMIT ${PAGE_SIZE} OFFSET $2`, [kind, (page - 1) * PAGE_SIZE]),
  ]);
  return { list, total: n!.n };
}
/** 홈에는 써 본 이야기만 올린다 */
export const latestStories = (db: Queryable, limit: number) => rows(db, `${SELECT} WHERE c.state = 'public' AND c.kind = 'story' ORDER BY c.published_at DESC, c.id LIMIT $1`, [limit]);
export function searchContributions(db: Queryable, q: string): Promise<Row[]> {
  const words = q.split(/\s+/).filter(Boolean).slice(0, 5).map(like);
  return rows(db, `${SELECT} WHERE c.state = 'public' AND (SELECT bool_and(c.title ILIKE w OR c.body ILIKE w) FROM unnest($1::text[]) w) ORDER BY c.published_at DESC LIMIT 10`, [words]);
}
export const contributionsOf = (db: Queryable, userId: string) => rows(db, `${SELECT} WHERE c.author_id = $1 ORDER BY c.updated_at DESC LIMIT 100`, [userId]);

export interface ContributionInput {
  kind: ContributionKind;
  itemId: string | null;
  title: string;
  body: string;
  isPrivate: boolean;
}
const saveRefs = async (c: Queryable, id: string, body: string) => {
  await c.query(`DELETE FROM asset_refs WHERE contribution_id = $1`, [id]);
  await c.query(`INSERT INTO asset_refs (asset_id, contribution_id) SELECT id, $1 FROM assets WHERE id = ANY($2::uuid[])`, [id, mediaIds(body)]);
};

/** 본문의 이미지가 모두 이 사람이 회원 글에 올린 것인지. 남의 비공개 이미지를 끌어다 공개하지 못하게 한다 */
export async function ownsImages(db: Queryable, userId: string, body: string): Promise<boolean> {
  const ids = mediaIds(body);
  return !ids.length || (await one(db, `SELECT count(*) AS n FROM assets WHERE id = ANY($1::uuid[]) AND owner_id = $2 AND by_member`, [ids, userId]))!.n === ids.length;
}

/** 새 글의 ID. 검토를 기다리는 글이 너무 많으면 null. 같은 글을 두 번 보내면 처음 글을 돌려준다 */
export function createContribution(pool: pg.Pool, userId: string, v: ContributionInput): Promise<string | null> {
  return tx(pool, async (c) => {
    await c.query(`SELECT 1 FROM users WHERE id = $1 FOR UPDATE`, [userId]); // 같은 사람의 동시 요청을 차례로
    const same = await one(c, `SELECT id FROM contributions WHERE author_id = $1 AND state = 'pending' AND kind = $2 AND title = $3 AND body = $4 AND is_private = $5`, [userId, v.kind, v.title, v.body, v.isPrivate]);
    if (same) return same.id as string;
    if ((await one(c, `SELECT count(*) AS n FROM contributions WHERE author_id = $1 AND state = 'pending'`, [userId]))!.n >= MAX_PENDING) return null;
    const r = await one(c, `INSERT INTO contributions (kind, item_id, title, body, is_private, author_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [v.kind, v.itemId, v.title, v.body, v.isPrivate, userId]);
    await saveRefs(c, r!.id, v.body);
    return r!.id as string;
  });
}

/** 글쓴이가 고친다. 어떤 상태였든 다시 검토를 받는다. 그 사이 글이 바뀌었으면 false */
export function editContribution(pool: pg.Pool, userId: string, id: string, version: number, v: ContributionInput): Promise<boolean> {
  return tx(pool, async (c) => {
    const r = await one(
      c,
      `UPDATE contributions SET kind = $4, item_id = $5, title = $6, body = $7, is_private = $8, state = 'pending', version = version + 1, updated_at = now()
        WHERE id = $1 AND author_id = $2 AND version = $3 RETURNING id`,
      [id, userId, version, v.kind, v.itemId, v.title, v.body, v.isPrivate],
    );
    if (r) await saveRefs(c, id, v.body);
    return Boolean(r);
  });
}
/** userId 를 주면 그 사람의 글일 때만 지운다 */
export const deleteContribution = (db: Queryable, id: string, userId: string | null) => one(db, `DELETE FROM contributions WHERE id = $1 AND ($2::uuid IS NULL OR author_id = $2) RETURNING title`, [id, userId]);

export type ReviewAction = "publish" | "close" | "return" | "hide";
/** 검토자가 본 version 에만 적용한다. 보는 사이 글쓴이가 고쳤으면 false */
export async function review(db: Queryable, id: string, version: number, action: ReviewAction, text: { answer: string; note: string }): Promise<boolean> {
  const set = {
    publish: `state = 'public', published_at = coalesce(published_at, now()), answer = $3, return_note = ''`,
    close: `state = 'closed', answer = $3, return_note = ''`,
    return: `state = 'returned', return_note = $3`,
    hide: `state = 'hidden', return_note = $3`,
  }[action];
  const from = { publish: `NOT is_private`, close: `state <> 'public'`, return: `state <> 'public'`, hide: `state = 'public'` }[action];
  const r = await one(db, `UPDATE contributions SET ${set}, version = version + 1 WHERE id = $1 AND version = $2 AND ${from} RETURNING id`, [id, version, action === "publish" || action === "close" ? text.answer : text.note]);
  return Boolean(r);
}

/** 신고를 확인하고 내린다 */
export const hideContribution = (db: Queryable, id: string) =>
  db.query(`UPDATE contributions SET state = 'hidden', return_note = '신고를 확인하고 공개를 멈췄습니다.', version = version + 1 WHERE id = $1 AND state = 'public'`, [id]);

// ---------- 회원이 올린 이미지 ----------
export const mayUploadImage = async (db: Queryable, userId: string): Promise<boolean> =>
  (await one(db, `SELECT count(*) AS n FROM assets WHERE owner_id = $1 AND by_member AND created_at > now() - interval '1 day'`, [userId]))!.n < MAX_DAILY_IMAGES;

/** 어느 글에도 쓰이지 않는 회원 이미지를 지운다. 쓰던 글이 있을 수 있으므로 사흘을 기다린다. only 를 주면 그 이미지만 바로 지운다 */
export async function sweepMemberImages(db: Queryable, storage: Storage, only?: string[]): Promise<number> {
  const gone = await rows(
    db,
    `DELETE FROM assets a WHERE a.by_member AND (a.id = ANY($1::uuid[]) OR ($1::uuid[] IS NULL AND a.created_at < now() - interval '3 days'))
        AND NOT EXISTS (SELECT 1 FROM asset_refs r WHERE r.asset_id = a.id)
        AND NOT EXISTS (SELECT 1 FROM posts p WHERE p.cover_id = a.id)
        AND NOT EXISTS (SELECT 1 FROM items i WHERE i.icon_id = a.id)
        AND NOT EXISTS (SELECT 1 FROM item_shots s WHERE s.asset_id = a.id)
      RETURNING a.id`,
    [only ?? null],
  );
  await Promise.all(gone.map((a) => storage.removeImage(a.id)));
  return gone.length;
}

// ---------- 댓글 ----------
export type TargetKind = "post" | "contribution";
const COLUMN: Record<TargetKind, string> = { post: "post_id", contribution: "contribution_id" };

/** 공개된 댓글과 내가 쓴 댓글 */
export const commentsOn = (db: Queryable, kind: TargetKind, id: string, viewer: string | null) =>
  rows(
    db,
    `SELECT m.id, m.body, m.state, m.by_operator, m.created_at, m.author_id, (m.author_id = $2) IS TRUE AS mine, ${nameOf("m")} FROM comments m LEFT JOIN users u ON u.id = m.author_id
      WHERE m.${COLUMN[kind]} = $1 AND (m.state = 'public' OR m.author_id = $2) ORDER BY m.created_at, m.id LIMIT 500`,
    [id, viewer],
  );

/** 댓글을 받을 수 있는 공개된 글의 주소 조각. 없으면 null */
export const commentTarget = (db: Queryable, kind: TargetKind, id: string) =>
  kind === "post"
    ? one(db, `SELECT p.id, p.slug FROM posts p WHERE p.id = $1 AND ${PUBLIC} AND p.allow_comments`, [id])
    : one(db, `SELECT id FROM contributions WHERE id = $1 AND state = 'public'`, [id]);

/** 운영자의 댓글은 바로 공개하고, 회원의 댓글은 검토를 기다린다. 대기 중인 댓글이 너무 많으면 null */
export function addComment(pool: pg.Pool, userId: string, operator: boolean, kind: TargetKind, id: string, body: string): Promise<string | null> {
  return tx(pool, async (c) => {
    await c.query(`SELECT 1 FROM users WHERE id = $1 FOR UPDATE`, [userId]);
    const same = await one(c, `SELECT id FROM comments WHERE author_id = $1 AND ${COLUMN[kind]} = $2 AND body = $3 AND created_at > now() - interval '5 minutes'`, [userId, id, body]);
    if (same) return same.id as string;
    if ((await one(c, `SELECT count(*) AS n FROM comments WHERE author_id = $1 AND state = 'pending'`, [userId]))!.n >= MAX_PENDING_COMMENTS) return null;
    const r = await one(c, `INSERT INTO comments (${COLUMN[kind]}, author_id, by_operator, body, state) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [id, userId, operator, body, operator ? "public" : "pending"]);
    return r!.id as string;
  });
}
export const deleteComment = (db: Queryable, id: string, userId: string) => one(db, `DELETE FROM comments WHERE id = $1 AND author_id = $2 RETURNING post_id, contribution_id`, [id, userId]);
export const setComment = (db: Queryable, id: string, state: "public" | "hidden") => one(db, `UPDATE comments SET state = $2 WHERE id = $1 RETURNING id`, [id, state]);

const COMMENT = `SELECT m.*, ${nameOf("m")}, coalesce(p.title, c.title) AS target_title, p.slug AS post_slug, (${PUBLIC}) IS TRUE AS post_public, c.state AS contribution_state
  FROM comments m LEFT JOIN users u ON u.id = m.author_id LEFT JOIN posts p ON p.id = m.post_id LEFT JOIN contributions c ON c.id = m.contribution_id`;
export const getComment = (db: Queryable, id: string) => one(db, `${COMMENT} WHERE m.id = $1`, [id]);
export const commentsOf = (db: Queryable, userId: string) => rows(db, `${COMMENT} WHERE m.author_id = $1 ORDER BY m.created_at DESC LIMIT 100`, [userId]);

/** 신고할 수 있는, 지금 외부에 보이는 댓글인지 */
export const isCommentPublic = (m: Row | null): boolean => m?.state === "public" && (m.post_id ? m.post_public : m.contribution_state === "public");

// ---------- 신고 ----------
export type ReportKind = "contribution" | "comment";
const REPORT_COLUMN: Record<ReportKind, string> = { contribution: "contribution_id", comment: "comment_id" };
/** 이미 처리한 대상을 같은 사람이 다시 신고하면 새 신고로 연다 */
export const addReport = (db: Queryable, userId: string, kind: ReportKind, id: string, reason: Reason, detail: string) =>
  db.query(
    `INSERT INTO reports (${REPORT_COLUMN[kind]}, reporter_id, reason, detail) VALUES ($1, $2, $3, $4)
     ON CONFLICT (reporter_id, ${REPORT_COLUMN[kind]}) DO UPDATE SET reason = $3, detail = $4, resolved_at = NULL, created_at = now()`,
    [id, userId, reason, detail],
  );
export const resolveReports = (db: Queryable, kind: ReportKind, id: string) => db.query(`UPDATE reports SET resolved_at = now() WHERE ${REPORT_COLUMN[kind]} = $1 AND resolved_at IS NULL`, [id]);

/** 대상마다 한 줄로 묶은 처리 전 신고 */
export const openReports = (db: Queryable) =>
  rows(
    db,
    `SELECT r.contribution_id, r.comment_id, c.title, c.state AS contribution_state, m.body AS comment_body, m.state AS comment_state, count(*) AS n, min(r.created_at) AS first_at,
            json_agg(json_build_object('reason', r.reason, 'detail', r.detail) ORDER BY r.created_at) AS reasons
       FROM reports r LEFT JOIN contributions c ON c.id = r.contribution_id LEFT JOIN comments m ON m.id = r.comment_id
      WHERE r.resolved_at IS NULL GROUP BY r.contribution_id, r.comment_id, c.id, m.id ORDER BY first_at LIMIT 100`,
  );

// ---------- 검토 목록 ----------
export const reviewList = (db: Queryable, state: string) => rows(db, `${SELECT} WHERE ($1 = '' OR c.state = $1) ORDER BY CASE WHEN c.state = 'pending' THEN 0 ELSE 1 END, CASE WHEN c.state = 'pending' THEN c.updated_at END, c.updated_at DESC LIMIT 200`, [state]);
export const reviewComments = (db: Queryable, state: string) => rows(db, `${COMMENT} WHERE ($1 = '' OR m.state = $1) ORDER BY CASE WHEN m.state = 'pending' THEN 0 ELSE 1 END, CASE WHEN m.state = 'pending' THEN m.created_at END, m.created_at DESC LIMIT 200`, [state]);
export const waiting = async (db: Queryable): Promise<{ contributions: number; comments: number; reports: number }> =>
  (await one(
    db,
    `SELECT (SELECT count(*) FROM contributions WHERE state = 'pending') AS contributions, (SELECT count(*) FROM comments WHERE state = 'pending') AS comments,
            (SELECT count(DISTINCT coalesce(contribution_id, comment_id)) FROM reports WHERE resolved_at IS NULL) AS reports`,
  )) as { contributions: number; comments: number; reports: number };
