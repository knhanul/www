// 서버의 디스크 정리 에이전트와 통신한다. 포탈은 유닉스 소켓으로 정해진 요청만 보내고,
// 무엇을 지울 수 있는지는 에이전트가 정한다. 약속은 docs/disk-agent.md
import http from "node:http";

export interface DiskAction {
  key: string;
  title: string;
  auto: boolean;
  /** /tmp 처럼 디스크가 아니라 메모리에 있는 항목 */
  memory: boolean;
  size?: number;
  count?: number;
  reclaimable?: number;
  notes?: string[];
  error?: string;
  last: { id: string; at: string; freed: number; state: RunState } | null;
}
export type RunState = "running" | "done" | "partial" | "failed";
export interface DiskRun {
  id: string;
  action: string;
  title: string;
  by: string;
  state: RunState;
  startedAt: string;
  finishedAt: string | null;
  total: number;
  freed: number;
  message: string;
  items?: { label: string; bytes: number; ok: boolean; message: string }[];
}
export interface DiskStatus {
  disk: { total: number; used: number; free: number; percent: number };
  threshold: number;
  autoEnabled: boolean;
  nas: { ok: boolean; free?: number; error?: string };
  measuredAt: string;
  actions: DiskAction[];
  running: DiskRun | null;
}
export interface DiskPlan {
  id: string;
  action: string;
  title: string;
  items: { id: string; label: string; detail: string; at: string | null; bytes: number; selected: boolean }[];
  kept: { label: string; reason: string; bytes: number }[];
  notes: string[];
  bytes: number;
}

export interface ServerService {
  name: string;
  version: string | null;
  previous: string | null;
  deployedAt: string | null;
  containers: { name: string; state: string; health: string | null; status: string }[];
  /** 서버에 남아 있어 되돌릴 수 있는 이미지 */
  images: { version: string; at: string }[];
}
export type BackupState = "ok" | "late" | "failed" | "running" | "waiting" | "off";
export interface ServerBackup {
  key: string;
  title: string;
  state: BackupState;
  lastAt: string | null;
  failedAt: string | null;
  nextAt: string | null;
  bytes: number | null;
  count: number | null;
}
/** 한 부분을 읽지 못하면 error 에 이유가 있고 items 는 비어 있다 */
interface Part<T> {
  items: T[];
  error?: string;
}
export interface ServerStatus {
  measuredAt: string;
  bootedAt: string;
  disk: DiskStatus["disk"];
  threshold: number;
  nas: DiskStatus["nas"];
  memory: { total: number; available: number; swapTotal: number; swapFree: number };
  services: Part<ServerService>;
  backups: Part<ServerBackup>;
}

/** 에이전트가 이유를 적어 거절했거나(409) 연결되지 않았다(503) */
export class DiskError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const MAX_REPLY = 8 * 1024 * 1024;

export type DiskAgent = ReturnType<typeof createDiskAgent>;

export function createDiskAgent(socketPath: string | null) {
  function call<T>(method: "GET" | "POST", path: string, body?: object, timeout = 60_000): Promise<T> {
    return new Promise<T>((ok, fail) => {
      if (!socketPath) return fail(new DiskError(503, "정리 에이전트가 설정되지 않았습니다."));
      const data = body && JSON.stringify(body);
      const down = () => fail(new DiskError(503, "정리 에이전트가 응답하지 않습니다."));
      const req = http.request({ socketPath, method, path, headers: data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}, signal: AbortSignal.timeout(timeout) }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => ((size += c.length) > MAX_REPLY ? req.destroy() : chunks.push(c)));
        res.on("error", down);
        res.on("close", () => {
          if (!res.complete) return down();
          try {
            const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            if (res.statusCode! < 300) ok(v as T);
            else fail(new DiskError(res.statusCode === 409 || res.statusCode === 404 ? res.statusCode : 502, String(v.error ?? "정리 에이전트에서 오류가 났습니다.")));
          } catch {
            down();
          }
        });
      });
      req.on("error", down);
      req.end(data);
    });
  }
  return {
    enabled: socketPath !== null,
    status: (fresh = false, timeout?: number) => call<DiskStatus>("GET", `/v1/status${fresh ? "?fresh=1" : ""}`, undefined, timeout),
    /** 서비스 버전, 컨테이너, 예약 백업. 옛 에이전트는 이 주소를 몰라 404 로 답한다 */
    server: () => call<ServerStatus>("GET", "/v1/server", undefined, 20_000),
    runs: async () => (await call<{ runs: DiskRun[] }>("GET", "/v1/runs")).runs,
    run: (id: string) => call<DiskRun>("GET", `/v1/runs/${id}`),
    plan: (action: string) => call<DiskPlan>("POST", "/v1/plans", { action }),
    apply: (plan: string, items: string[], by: string) => call<DiskRun>("POST", "/v1/runs", { plan, items, by }),
    /** NAS 로 옮기는 시간까지 기다린다 */
    auto: (by: string) => call<{ ok: boolean; results: object[]; disk: object }>("POST", "/v1/auto", { by }, 3600_000),
  };
}
