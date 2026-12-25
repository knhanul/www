// 서버 상태를 5분마다 읽어 문제를 알림으로 남기고, 서비스 버전이 바뀌면 배포 이력에 적는다. 서버에는 읽기 요청만 보낸다.
import type pg from "pg";
import { rows, tx, type Queryable } from "../db.ts";
import { fileSize, kst } from "../lib/text.ts";
import { expireRuns } from "./ai.ts";
import { AI_PARTS, aiProblems, expireCommands } from "./openclaw.ts";
import { DiskError, type DiskAgent, type DiskRun, type ServerStatus } from "./disk.ts";

const EVERY = 5 * 60_000;
/** 에이전트를 새로 설치하는 짧은 시간에는 알리지 않는다 */
const DOWN_AFTER = 4 * 60_000;

export interface Problem {
  /** ‘부분:이름’. 부분을 읽지 못한 날에는 그 부분의 알림을 풀지 않는다 */
  key: string;
  title: string;
  detail: string;
  /** 같은 문제가 새로 일어나면 바뀌는 값 */
  mark: string;
}

/** 지금 있는 문제와, 이번에 읽어서 확인한 부분 */
export function problemsOf(s: ServerStatus, runs: DiskRun[]): { problems: Problem[]; checked: string[] } {
  const problems: Problem[] = [];
  const checked = ["agent", "disk", "nas", "part", "clean"];
  const add = (key: string, title: string, detail: string, mark = "") => problems.push({ key, title, detail, mark });
  if (s.disk.percent >= s.threshold) add("disk:usage", `디스크 사용률이 기준 ${s.threshold}%를 넘었습니다`, `지금 ${s.disk.percent}%, ${fileSize(s.disk.free)} 남음`);
  if (!s.nas.ok) add("nas:mount", "NAS에 연결되지 않습니다", s.nas.error ?? "");
  if (s.services.error) add("part:services", "서비스 상태를 읽지 못했습니다", s.services.error);
  else {
    checked.push("container");
    for (const g of s.services.items) {
      for (const c of g.containers) {
        const why = c.state === "restarting" ? "계속 다시 시작하고 있습니다" : c.state === "dead" ? "멈춘 채 남아 있습니다" : c.health === "unhealthy" ? "상태 검사에 실패했습니다" : "";
        if (why) add(`container:${c.name}`, `${c.name} 이상`, `컨테이너가 ${why}.`);
      }
    }
  }
  if (s.backups.error) add("part:backups", "백업 상태를 읽지 못했습니다", s.backups.error);
  else {
    checked.push("backup");
    for (const b of s.backups.items) {
      const last = b.lastAt ? `마지막 성공 ${kst(b.lastAt)}` : "성공한 기록 없음";
      if (b.state === "failed") add(`backup:${b.key}`, `${b.title} 백업 실패`, `${b.failedAt ? `${kst(b.failedAt)}에 실패, ` : ""}${last}`, b.failedAt ?? "");
      if (b.state === "late") add(`backup:${b.key}`, `${b.title} 백업이 늦어지고 있습니다`, last, b.lastAt ?? "");
    }
  }
  // 정리 항목마다 가장 최근 실행만 본다
  const seen = new Set<string>();
  for (const r of runs) {
    if (r.state === "running" || seen.has(r.action)) continue;
    seen.add(r.action);
    if (r.state !== "done") add(`clean:${r.action}`, `${r.title} 정리가 ${r.state === "failed" ? "실패했습니다" : "일부만 끝났습니다"}`, r.message || `${kst(r.startedAt)} 실행`, r.id);
  }
  return { problems, checked };
}

export async function syncAlerts(db: Queryable, problems: Problem[], checked: string[]) {
  for (const p of problems) {
    await db.query(
      `INSERT INTO ops_alerts (key, title, detail, mark) VALUES ($1, $2, $3, $4)
       ON CONFLICT (key) WHERE resolved_at IS NULL DO UPDATE SET title = $2, detail = $3, mark = $4, seen_at = now(),
         acked_at = CASE WHEN ops_alerts.mark = $4 THEN ops_alerts.acked_at END, acked_by = CASE WHEN ops_alerts.mark = $4 THEN ops_alerts.acked_by END`,
      [p.key, p.title, p.detail, p.mark],
    );
  }
  await db.query(`UPDATE ops_alerts SET resolved_at = now() WHERE resolved_at IS NULL AND split_part(key, ':', 1) = ANY($1::text[]) AND key <> ALL($2::text[])`, [checked, problems.map((p) => p.key)]);
}

async function recordDeploys(db: Queryable, s: ServerStatus) {
  for (const g of s.services.items) {
    if (!g.version || !g.deployedAt) continue;
    await db.query(
      `INSERT INTO deploys (service, version, deployed_at) SELECT $1::text, $2::text, $3::timestamptz
        WHERE $2 IS DISTINCT FROM (SELECT version FROM deploys WHERE service = $1 ORDER BY id DESC LIMIT 1)`,
      [g.name, g.version, g.deployedAt],
    );
  }
}

export type Monitor = ReturnType<typeof createMonitor>;

export function createMonitor(pool: pg.Pool, disk: DiskAgent, warn: (m: string) => void) {
  let timer: NodeJS.Timeout | null = null;
  let running: Promise<ServerStatus> | null = null;
  let checkedAt: Date | null = null;
  let downSince = 0;

  async function read(): Promise<ServerStatus> {
    let status: ServerStatus;
    let runs: DiskRun[];
    try {
      [status, runs] = await Promise.all([disk.server(), disk.runs()]);
    } catch (e) {
      checkedAt = null;
      // 404 는 서버 현황을 모르는 옛 에이전트다. 고장이 아니므로 화면에서만 알린다
      if (disk.enabled && e instanceof DiskError && e.status !== 404) {
        downSince ||= Date.now();
        if (Date.now() - downSince >= DOWN_AFTER) await syncAlerts(pool, [{ key: "agent:down", title: "서버 에이전트가 응답하지 않습니다", detail: "디스크, 백업, 서비스 상태를 확인하지 못하고 있습니다.", mark: "" }], []);
      }
      throw e;
    }
    downSince = 0;
    const { problems, checked } = problemsOf(status, runs);
    await tx(pool, async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('nuni-www-monitor'))`);
      await syncAlerts(c, problems, checked);
      await recordDeploys(c, status);
    });
    checkedAt = new Date();
    return status;
  }
  /** 화면과 예약 확인이 겹치면 한 번만 읽는다 */
  const check = () => (running ??= read().finally(() => (running = null)));
  /** AI 연결은 상대가 보내 온 마지막 상태로 확인한다 */
  const checkAi = () =>
    tx(pool, async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('nuni-www-monitor'))`);
      await expireRuns(c);
      await expireCommands(c);
      await syncAlerts(c, aiProblems(await rows(c, `SELECT * FROM ai_connections WHERE last_seen_at IS NOT NULL ORDER BY id`)), AI_PARTS);
    });
  let runningAi: Promise<void> | null = null;
  const tick = () => {
    if (disk.enabled) void check().catch((e: Error) => warn(`server check failed: ${e.message}`));
    runningAi = checkAi().catch((e: Error) => warn(`ai check failed: ${e.message}`));
  };
  return {
    check,
    checkAi,
    /** 마지막으로 성공한 확인. 가장 최근 확인이 실패했으면 null */
    checkedAt: () => checkedAt,
    alerts: () => rows(pool, `SELECT * FROM ops_alerts WHERE resolved_at IS NULL OR resolved_at > now() - interval '30 days' ORDER BY resolved_at IS NOT NULL, acked_at IS NOT NULL, coalesce(resolved_at, opened_at) DESC LIMIT 100`),
    start() {
      if (timer) return;
      timer = setInterval(tick, EVERY);
      timer.unref();
      tick();
    },
    async stop() {
      if (timer) clearInterval(timer);
      await running?.catch(() => {});
      await runningAi;
    },
  };
}
