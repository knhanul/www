import crypto from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Config } from "../config.ts";
import { one, type Queryable } from "../db.ts";
import type { Perm } from "./permissions.ts";

export interface Session {
  tokenHash: string;
  userId: string;
  nickname: string | null;
  csrf: string;
  perms: Perm[];
  idToken: string | null;
}

const MEMBER_SECONDS = 14 * 24 * 3600;
// 역할은 로그인할 때 확인하므로, 관리 권한이 있는 세션은 짧게 두어 회수된 권한이 오래 남지 않게 한다
const STAFF_SECONDS = 8 * 3600;

const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
export const randomToken = () => crypto.randomBytes(32).toString("base64url");
export const sessionCookie = (cfg: Config) => (cfg.secure ? "__Host-nuni_www" : "nuni_www_dev");
export const cookieOptions = (cfg: Config) => ({ path: "/", httpOnly: true, secure: cfg.secure, sameSite: "lax" as const });

export async function createSession(db: Queryable, cfg: Config, reply: FastifyReply, userId: string, perms: Perm[], idToken: string) {
  const token = randomToken();
  const maxAge = perms.length ? STAFF_SECONDS : MEMBER_SECONDS;
  await db.query(
    `INSERT INTO sessions (token_hash, user_id, csrf, perms, id_token, expires_at) VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))`,
    [sha256(token), userId, randomToken(), perms, idToken, maxAge],
  );
  reply.setCookie(sessionCookie(cfg), token, { ...cookieOptions(cfg), maxAge });
}

export async function loadSession(db: Queryable, cfg: Config, req: FastifyRequest): Promise<Session | null> {
  const token = req.cookies[sessionCookie(cfg)];
  if (!token) return null;
  const r = await one(
    db,
    `SELECT s.token_hash, s.user_id, s.csrf, s.perms, s.id_token, u.nickname
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [sha256(token)],
  );
  return r && { tokenHash: r.token_hash, userId: r.user_id, nickname: r.nickname, csrf: r.csrf, perms: r.perms, idToken: r.id_token };
}

export async function deleteSessionByToken(db: Queryable, token: string | undefined) {
  if (token) await db.query(`DELETE FROM sessions WHERE token_hash = $1`, [sha256(token)]);
}

export function safeEqual(a: unknown, b: string): boolean {
  if (typeof a !== "string") return false;
  const x = Buffer.from(sha256(a));
  return crypto.timingSafeEqual(x, Buffer.from(sha256(b)));
}
