// AI 작업의 문지기. 서비스는 AI 를 부르기 전에 여기서 허락과 모델을 받고, 끝나면 결과를 알린다.
// 포탈은 AI 를 직접 부르지 않고 요청 내용도 받지 않는다. 약속은 docs/ai-gateway.md
import type pg from "pg";
import { one, rows, tx, type Queryable, type Row } from "../db.ts";
import { linkOf, type AuthState, type Report } from "./openclaw.ts";

/** 이 시간이 지나도 끝났다는 말이 없으면 실패로 본다 */
const RUN_TIMEOUT = "30 minutes";
/** 오늘과 이번 달은 한국 시간으로 센다. DB 연결의 시간대가 Asia/Seoul 이다 */
const TODAY = `date_trunc('day', now())`;
const MONTH = `date_trunc('month', now())`;

export const REASONS: Record<string, string> = {
  task_off: "작업이 꺼져 있음", audience: "허용된 용도가 아님", daily_limit: "하루 한도를 넘음", attempts: "다시 시도할 횟수를 다 씀", no_route: "쓸 모델을 정하지 않음", account_off: "계정이 꺼져 있음",
  disconnected: "연결이 끊김", auth: "인증이 필요함", quota: "제공자 사용량을 다 씀", paid_off: "유료 사용을 허용하지 않음", budget: "이번 달 예산이 모자람",
  rate_limit: "제공자가 요청을 제한함", billing: "제공자 결제 문제", timeout: "시간 초과", network: "연결 오류", refused: "AI 가 답을 거절함", other: "그 밖의 오류",
};
export const FAILURES = ["auth", "rate_limit", "billing", "timeout", "network", "refused", "other"] as const;

export type AccountState = { state: "disconnected" | "unknown" | AuthState; windows: NonNullable<Report["auth"]>[number]["windows"]; expiresAt: string | null };
/** 계정의 지금 인증 상태. 연결이 없거나 알려 주지 않으면 unknown(조회 불가) */
export function accountState(a: Row, c: Row | null | undefined): AccountState {
  const none = { windows: [], expiresAt: null };
  if (!c || !a.auth_provider) return { state: "unknown", ...none };
  if (linkOf(c) !== "ok") return { state: "disconnected", ...none };
  const auth = (c.report as Report).auth;
  if (!auth) return { state: "unknown", ...none };
  const found = auth.find((x) => x.id === a.auth_provider);
  return found ? { state: found.state, windows: found.windows, expiresAt: found.expiresAt } : { state: "missing", ...none };
}

/** 이 계정으로 지금 부를 수 없는 이유. 부를 수 있으면 null */
function blocker(task: Row, a: Row, c: Row | null, spent: number): string | null {
  if (!a.enabled) return "account_off";
  if (a.audience !== task.audience || (c && c.purpose !== task.audience)) return "audience";
  const s = accountState(a, c);
  if (s.state === "disconnected") return "disconnected";
  if (s.state === "expired" || s.state === "missing") return "auth";
  if (s.windows.some((w) => w.used >= 100 && (!w.resetAt || Date.parse(w.resetAt) > Date.now()))) return "quota";
  if (a.billing === "paid") {
    if (!task.allow_paid) return "paid_off";
    if (!(Number(task.call_cap) > 0) || spent + Number(task.call_cap) > Number(task.monthly_budget) + 1e-9) return "budget";
  }
  return null;
}

export type Started = { run: Row; provider: string } | { reason: string; tried: { model: string; reason: string }[] };

/** 한 요청을 시작하거나 다시 시도한다. 막으면 이유를 기록에 남긴다 */
export async function startRun(pool: pg.Pool, caller: Row, taskKey: string, request: string): Promise<Started | null> {
  return tx(pool, async (db) => {
    // 같은 작업은 한 번에 하나씩 확인해서 한도와 예산을 넘겨 시작하지 않게 한다
    const task = await one(db, `SELECT * FROM ai_tasks WHERE key = $1 FOR UPDATE`, [taskKey]);
    if (!task) return null;
    await expireRuns(db);
    const before = await rows(db, `SELECT r.*, a.provider FROM ai_runs r LEFT JOIN ai_accounts a ON a.id = r.account_id WHERE r.task_id = $1 AND r.connection_id = $2 AND r.request = $3 AND r.state <> 'blocked' ORDER BY r.attempt`, [task.id, caller.id, request]);
    const last = before.at(-1);
    // 응답을 못 받아 다시 보낸 요청에는 같은 답을 준다
    if (last?.state === "running" || last?.state === "done") return { run: last, provider: last.provider };
    const block = async (reason: string, tried: { model: string; reason: string }[] = []) => {
      await db.query(`INSERT INTO ai_runs (task_id, connection_id, request, attempt, state, reason, finished_at) VALUES ($1, $2, $3, $4, 'blocked', $5, now())`, [task.id, caller.id, request, before.length + 1, reason]);
      return { reason, tried };
    };
    if (!task.enabled) return block("task_off");
    if (caller.purpose !== task.audience) return block("audience");
    if (before.length >= task.max_attempts) return block("attempts");
    const use = (await one(db, `SELECT count(*) FILTER (WHERE state <> 'blocked' AND created_at >= ${TODAY}) AS today, coalesce(sum(cost), 0) AS spent FROM ai_runs WHERE task_id = $1 AND created_at >= ${MONTH}`, [task.id]))!;
    if (use.today >= task.daily_limit) return block("daily_limit");
    const routes = await rows(db, `SELECT r.pos, r.model, to_json(a) AS account, CASE WHEN c.id IS NOT NULL THEN to_json(c) END AS connection FROM ai_routes r JOIN ai_accounts a ON a.id = r.account_id LEFT JOIN ai_connections c ON c.id = a.connection_id WHERE r.task_id = $1 ORDER BY r.pos`, [task.id]);
    if (!routes.length) return block("no_route");
    // 이번 요청에서 덜 써 본 모델부터, 같으면 정해 둔 순서대로
    const used = (r: Row) => before.filter((b) => b.account_id === r.account.id && b.model === r.model).length;
    const tried: { model: string; reason: string }[] = [];
    for (const r of routes.sort((x, y) => used(x) - used(y) || x.pos - y.pos)) {
      const why = blocker(task, r.account, r.connection, Number(use.spent));
      if (why) {
        tried.push({ model: r.model, reason: why });
        continue;
      }
      const paid = r.account.billing === "paid";
      // 서비스 요청은 시도할 때마다 새 세션이다. 개인용은 그쪽의 기억 정책을 그대로 쓴다
      const run = await one(
        db,
        `INSERT INTO ai_runs (id, task_id, connection_id, request, attempt, account_id, model, paid, session, state, cost)
         SELECT u, $1, $2, $3, $4, $5, $6, $7, CASE WHEN $8 THEN 'nuni-' || u END, 'running', $9 FROM gen_random_uuid() u RETURNING *`,
        [task.id, caller.id, request, before.length + 1, r.account.id, r.model, paid, task.audience === "service", paid ? task.call_cap : 0],
      );
      return { run: run!, provider: r.account.provider };
    }
    return block(tried.at(-1)!.reason, tried);
  });
}

/** 끝난 결과를 적는다. 유료인데 금액을 모르면 잡아 둔 최대 금액을 쓴 것으로 본다 */
export async function finishRun(db: Queryable, caller: Row, id: string, r: { ok: boolean; reason: string; cost: number | null }): Promise<Row | null> {
  // 시간이 지나 실패로 본 실행도 뒤늦게 온 실제 결과로 고친다. 이미 다시 시도했으면 금액만 고친다
  const done = await one(
    db,
    `UPDATE ai_runs r SET state = CASE WHEN r.state = 'running' OR NOT EXISTS (SELECT 1 FROM ai_runs n WHERE n.task_id = r.task_id AND n.connection_id = r.connection_id AND n.request = r.request AND n.state <> 'blocked' AND n.attempt > r.attempt) THEN $3 ELSE r.state END,
       reason = CASE WHEN r.state = 'running' OR $3 = 'failed' THEN $4 ELSE '' END, cost = CASE WHEN r.paid THEN coalesce($5, r.cost) ELSE 0 END, finished_at = now()
      WHERE r.id = $1 AND r.connection_id = $2 AND (r.state = 'running' OR (r.state = 'failed' AND r.reason = 'timeout')) RETURNING *`,
    [id, caller.id, r.ok ? "done" : "failed", r.ok ? "" : r.reason, r.cost],
  );
  return done ?? one(db, `SELECT * FROM ai_runs WHERE id = $1 AND connection_id = $2 AND state <> 'blocked'`, [id, caller.id]);
}

export const expireRuns = (db: Queryable) => db.query(`UPDATE ai_runs SET state = 'failed', reason = 'timeout', finished_at = now() WHERE state = 'running' AND created_at < now() - interval '${RUN_TIMEOUT}'`);

/** 작업마다 오늘 쓴 횟수와 이번 달 금액 */
export const TASKS = `SELECT t.*, u.today, u.failed, u.blocked, u.spent FROM ai_tasks t CROSS JOIN LATERAL (
    SELECT count(*) FILTER (WHERE state <> 'blocked' AND created_at >= ${TODAY}) AS today, count(*) FILTER (WHERE state = 'failed' AND created_at >= ${TODAY}) AS failed,
      count(*) FILTER (WHERE state = 'blocked' AND created_at >= ${TODAY}) AS blocked, coalesce(sum(cost), 0)::float8 AS spent FROM ai_runs WHERE task_id = t.id AND created_at >= ${MONTH}) u`;

/** 할 일 화면의 한 줄 요약 */
export const aiSummary = async (db: Queryable): Promise<Row> =>
  (await one(db, `SELECT (SELECT count(*) FROM ai_connections WHERE last_seen_at IS NOT NULL) AS connections, (SELECT max(last_seen_at) FROM ai_connections) AS seen_at,
      (SELECT count(*) FROM ai_runs WHERE state = 'failed' AND created_at >= ${TODAY}) AS failed, (SELECT count(*) FROM ai_runs WHERE state = 'blocked' AND created_at >= ${TODAY}) AS blocked`))!;
