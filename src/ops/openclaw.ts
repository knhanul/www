// OpenClaw 연결: 그 컴퓨터의 연결 프로그램이 상태를 보내고, 관리자가 누른 명령을 받아 간다.
// 포탈은 OpenClaw 에 직접 접속하지 않으며 운영자 토큰이나 AI 키를 받지 않는다. 약속은 docs/ai-gateway.md
import crypto from "node:crypto";
import { one, rows, type Queryable, type Row } from "../db.ts";
import { redact } from "../content/ops.ts";
import { kst } from "../lib/text.ts";
import type { Problem } from "./monitor.ts";

const MINUTE = 60_000;
/** 연결 프로그램은 1분마다 묻는다 */
export const OFFLINE_AFTER = 5 * MINUTE;
/** 상태는 5분마다 온다. 이보다 오래되면 지금 상태로 보지 않는다 */
export const STALE_AFTER = 15 * MINUTE;
/** 이 시간이 지나도록 가져가지 않은 명령은 버린다. 한참 뒤에 갑자기 실행되지 않게 한다 */
const COMMAND_TTL = "10 minutes";

export const ACTIONS = {
  "gateway.restart": { label: "다시 시작", effect: "진행 중인 답변이 끝나기를 최대 5분 기다린 뒤 OpenClaw 를 다시 시작합니다. 그동안 새 메시지에 답하지 못합니다. 대화 기억은 지우지 않습니다.", job: false },
  "cron.run": { label: "지금 실행", effect: "예약 시각을 기다리지 않고 이 작업을 한 번 실행합니다. AI 사용량이 들고, 작업에 따라 메시지가 실제로 전송될 수 있습니다.", job: true },
  "cron.disable": { label: "끄기", effect: "다시 켤 때까지 예약 시각이 되어도 이 작업을 실행하지 않습니다.", job: true },
  "cron.enable": { label: "켜기", effect: "다음 예약 시각부터 이 작업을 다시 실행합니다.", job: true },
} as const;
export type Action = keyof typeof ACTIONS;
export const isAction = (s: string): s is Action => Object.hasOwn(ACTIONS, s);

export type AuthState = "ok" | "static" | "expiring" | "expired" | "missing";
export interface Report {
  version: string;
  gateway: boolean;
  session: { dmScope: string; groupScope: string; scope: string; reset: string } | null;
  model: { primary: string; fallbacks: string[] } | null;
  /** null 이면 읽지 못했다 */
  auth: { id: string; state: AuthState; expiresAt: string | null; windows: { label: string; used: number; resetAt: string | null }[] }[] | null;
  jobs: { id: string; name: string; enabled: boolean; state: string; schedule: string; nextAt: string | null; lastAt: string | null; error: string; failures: number }[] | null;
  /** 그 컴퓨터의 설정에서 허락한 명령. 비어 있으면 조회만 한다 */
  actions: Action[];
  errors: string[];
}

const obj = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const text = (v: unknown, max: number) => (typeof v === "string" ? redact(v.replace(/[\0-\x1f]+/g, " ").trim()).slice(0, max) : "");
const list = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
const time = (v: unknown): string | null => {
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
const AUTH: AuthState[] = ["ok", "static", "expiring", "expired", "missing"];
const JOB = ["ok", "error", "running", "skipped", "idle", "disabled"];

/** 아는 값만 골라 담는다. 모르는 필드는 저장하지 않는다 */
export function readReport(v: unknown): Report {
  const r = obj(v);
  const s = obj(r.session);
  const m = obj(r.model);
  return {
    version: text(r.version, 40),
    gateway: r.gateway === true,
    session: r.session ? { dmScope: text(s.dmScope, 40), groupScope: text(s.groupScope, 40), scope: text(s.scope, 40), reset: text(s.reset, 80) } : null,
    model: r.model ? { primary: text(m.primary, 120), fallbacks: list(m.fallbacks, 10).map((x) => text(x, 120)).filter(Boolean) } : null,
    auth: Array.isArray(r.auth)
      ? list(r.auth, 40).map(obj).filter((a) => text(a.id, 60) && AUTH.includes(a.state)).map((a) => ({
          id: text(a.id, 60),
          state: a.state,
          expiresAt: time(a.expiresAt),
          windows: list(a.windows, 6).map(obj).filter((w) => Number.isFinite(w.used)).map((w) => ({ label: text(w.label, 40), used: Math.min(100, Math.max(0, Math.round(w.used))), resetAt: time(w.resetAt) })),
        }))
      : null,
    jobs: Array.isArray(r.jobs)
      ? list(r.jobs, 200).map(obj).filter((j) => /^[\w-]{1,80}$/.test(j.id)).map((j) => ({
          id: j.id, name: text(j.name, 100) || "이름 없음", enabled: j.enabled === true, state: JOB.includes(j.state) ? j.state : "idle", schedule: text(j.schedule, 80),
          nextAt: time(j.nextAt), lastAt: time(j.lastAt), error: text(j.error, 300), failures: Number.isInteger(j.failures) ? Math.max(0, Math.min(9999, j.failures)) : 0,
        }))
      : null,
    actions: list(r.actions, 10).filter((a): a is Action => typeof a === "string" && isAction(a)),
    errors: list(r.errors, 10).map((e) => text(e, 200)).filter(Boolean),
  };
}

// ---------- 연결 ----------
const PREFIX = "nuni_ai_";
const hashOf = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

/** 새 키를 만든다. 전에 만든 키는 바로 못 쓰게 된다 */
export async function issueAiKey(db: Queryable, id: number): Promise<string | null> {
  const token = PREFIX + crypto.randomBytes(32).toString("base64url");
  return (await db.query(`UPDATE ai_connections SET key_hash = $2 WHERE id = $1`, [id, hashOf(token)])).rowCount ? token : null;
}
export async function callerOf(db: Queryable, authorization: string | undefined): Promise<Row | null> {
  const token = /^Bearer (\S{20,200})$/.exec(authorization ?? "")?.[1];
  return token?.startsWith(PREFIX) ? one(db, `SELECT id, name, purpose FROM ai_connections WHERE key_hash = $1`, [hashOf(token)]) : null;
}

export type Link = "none" | "waiting" | "offline" | "stale" | "down" | "ok";
/** none: 키 없음, waiting: 한 번도 안 옴, offline: 끊김, stale: 상태가 오래됨, down: 프로그램은 살아 있지만 OpenClaw 가 멈춤 */
export function linkOf(c: Row, now = Date.now()): Link {
  if (!c.last_seen_at) return c.key_hash ? "waiting" : "none";
  if (now - new Date(c.last_seen_at).getTime() > OFFLINE_AFTER) return "offline";
  if (!c.reported_at || now - new Date(c.reported_at).getTime() > STALE_AFTER) return "stale";
  return (c.report as Report).gateway ? "ok" : "down";
}

/** 여러 사람의 대화가 한 세션에 섞이는 설정인지. 읽지 못했으면 null */
export function sharesContext(r: Report | null): boolean | null {
  if (!r?.session) return null;
  return r.session.scope === "global" || !["per-peer", "per-channel-peer", "per-account-channel-peer"].includes(r.session.dmScope) || r.session.groupScope === "main";
}

// ---------- 연결 프로그램이 부르는 것 ----------
export async function checkIn(db: Queryable, id: number, body: Row): Promise<{ id: string; action: string; target: string }[]> {
  await db.query(`UPDATE ai_connections SET last_seen_at = now() WHERE id = $1`, [id]);
  if (body.report) await db.query(`UPDATE ai_connections SET report = $2, reported_at = now() WHERE id = $1`, [id, JSON.stringify(readReport(body.report))]);
  for (const r of list(body.results, 20).map(obj)) {
    if (typeof r.id !== "string") continue;
    await db.query(`UPDATE ai_commands SET state = $3, message = $4, finished_at = now() WHERE id::text = $2 AND connection_id = $1 AND state IN ('sent', 'unknown')`, [id, r.id, r.ok === true ? "done" : "failed", text(r.message, 300)]);
  }
  await expireCommands(db);
  // 한 번 건넨 명령은 다시 건네지 않는다
  return rows(db, `UPDATE ai_commands SET state = 'sent', sent_at = now() WHERE connection_id = $1 AND state = 'queued' RETURNING id, action, target`, [id]) as Promise<{ id: string; action: string; target: string }[]>;
}
export async function expireCommands(db: Queryable) {
  await db.query(`UPDATE ai_commands SET state = 'expired', finished_at = now() WHERE state = 'queued' AND created_at < now() - interval '${COMMAND_TTL}'`);
  await db.query(`UPDATE ai_commands SET state = 'unknown', finished_at = now() WHERE state = 'sent' AND sent_at < now() - interval '${COMMAND_TTL}'`);
}

/** 지금 이 명령을 보낼 수 있으면 대상 이름을, 아니면 이유를 돌려준다 */
export function commandTarget(c: Row, action: string, target: string): { label: string } | { error: string } {
  if (!isAction(action)) return { error: "허용하지 않는 명령입니다." };
  const link = linkOf(c);
  // OpenClaw 가 멈춰 있을 때는 다시 시작만 뜻이 있다
  if (link !== "ok" && !(link === "down" && action === "gateway.restart")) return { error: "지금 연결되어 있지 않아 명령을 보낼 수 없습니다." };
  const r = c.report as Report;
  if (!r.actions.includes(action)) return { error: "그 컴퓨터의 설정에서 허락하지 않은 명령입니다." };
  if (!ACTIONS[action].job) return target ? { error: "대상이 올바르지 않습니다." } : { label: c.name };
  const job = r.jobs?.find((j) => j.id === target);
  if (!job) return { error: "그 예약 작업이 지금은 없습니다." };
  if (action !== "cron.run" && job.enabled === (action === "cron.enable")) return { error: `이미 ${job.enabled ? "켜져" : "꺼져"} 있습니다.` };
  return { label: job.name };
}

// ---------- 알림 ----------
export const AI_PARTS = ["ai-link", "ai-auth", "ai-job", "ai-session"];
/** 끊긴 동안에는 마지막으로 받은 상태의 문제를 그대로 남겨 둔다 */
export function aiProblems(connections: Row[], now = Date.now()): Problem[] {
  const out: Problem[] = [];
  for (const c of connections) {
    const r = c.report as Report | null;
    const link = linkOf(c, now);
    const add = (key: string, title: string, detail: string, mark = "") => out.push({ key: `${key}:${c.id}`, title: `${c.name}: ${title}`, detail, mark });
    if (link === "offline" || link === "stale") add("ai-link", "연결이 끊겼습니다", `마지막 연결 ${kst(c.last_seen_at)}`);
    if (link === "down") add("ai-link", "OpenClaw 가 응답하지 않습니다", r?.errors[0] ?? "");
    if (!r) continue;
    if (c.purpose === "service" && sharesContext(r)) add("ai-session", "사용자끼리 대화가 섞일 수 있습니다", "서비스용인데 여러 사람이 한 세션을 쓰는 설정입니다. session.dmScope 를 per-channel-peer 로 바꿔 주세요.");
    for (const a of r.auth ?? []) {
      if (a.state === "expired" || a.state === "missing") out.push({ key: `ai-auth:${c.id}:${a.id}`, title: `${c.name}: ${a.id} 로그인이 필요합니다`, detail: a.state === "expired" ? "인증이 끝났습니다." : "쓰도록 정한 모델인데 인증이 없습니다.", mark: a.state });
      if (a.state === "expiring") out.push({ key: `ai-auth:${c.id}:${a.id}`, title: `${c.name}: ${a.id} 인증이 곧 끝납니다`, detail: a.expiresAt ? `${kst(a.expiresAt)}까지` : "", mark: a.state });
    }
    for (const j of r.jobs ?? []) if (j.enabled && j.state === "error") out.push({ key: `ai-job:${c.id}:${j.id}`, title: `${c.name}: 예약 작업 ‘${j.name}’ 실패`, detail: j.error, mark: j.lastAt ?? "" });
  }
  return out;
}
