// 개발·테스트용 디스크 정리 에이전트. 실제 에이전트와 같은 모양으로 답하고 아무것도 지우지 않는다. 이름과 값은 예시다.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { DiskAction, DiskPlan, DiskRun, DiskStatus } from "../src/ops/disk.ts";

const MB = 1024 ** 2;
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const DAY = 86400_000;
const MOVES = new Set(["backups", "stock-daily"]);

type Sample = { status: Omit<DiskStatus, "running" | "actions"> & { actions: Omit<DiskAction, "last">[] }; plans: Record<string, Pick<DiskPlan, "items" | "kept" | "notes">>; runs: DiskRun[] };

export function sampleDisk(now = Date.now()): Sample {
  const item = (label: string, detail: string, mb: number, daysAgo: number | null, selected = true) => ({ id: crypto.createHash("sha256").update(label).digest("hex").slice(0, 16), label, detail, bytes: Math.round(mb * MB), at: daysAgo === null ? null : iso(now - daysAgo * DAY), selected });
  const plans: Sample["plans"] = {
    "docker-images": {
      items: [...[4, 5, 6, 7].map((n) => item(`local/sample-app:v1.${20 - n}`, "local/sample-app", 44.1 + n, n)), item("local/sample-weather:rollback-20261212-very-long-tag-name-for-layout-check", "local/sample-weather", 5.4, 13)],
      kept: [{ label: "local/sample-app:v1.20", reason: "컨테이너가 사용 중", bytes: 46 * MB }, { label: "local/sample-app:v1.19", reason: "되돌리기용", bytes: 45 * MB }, { label: "local/sample-tool:v2", reason: "compose 파일에 지정됨", bytes: 30 * MB }],
      notes: ["예상 용량은 이미지마다 혼자 쓰는 부분만 더한 값입니다."],
    },
    "build-cache": { items: [item("최근에 쓴 3GB 를 뺀 나머지 빌드 캐시", "오래 안 쓴 것부터 지웁니다", 1028, null)], kept: [{ label: "빌드 캐시", reason: "최근에 쓴 3GB 까지", bytes: 3072 * MB }], notes: ["캐시를 지우면 다음 빌드가 한 번 느려집니다."] },
    "tool-images": {
      items: [item("sample/browser-tests:v1.0", "외부에서 받은 이미지", 3300, 40, false), item("sample-db:16 (/example/bin/dump.sh)", "서버 스크립트에 이름이 나옴", 524, 60, false)],
      kept: [{ label: "sample-proxy:2", reason: "컨테이너가 사용 중", bytes: 52 * MB }],
      notes: ["어떤 컨테이너와 compose 파일도 쓰지 않는 이미지입니다. 직접 고른 것만 지우고 자동 정리에는 넣지 않습니다."],
    },
    "build-volumes": {
      items: [item("buildx_buildkit_sample-build0_state", "어느 컨테이너와 빌더도 쓰지 않는 buildx 저장 공간", 3080, 1, false)],
      kept: [],
      notes: ["buildx 빌더를 만들고 남은 저장 공간입니다. 직접 고른 것만 지우고 자동 정리에는 넣지 않습니다.", "지우면 그 빌더로 다음에 빌드할 때 처음부터 다시 만들어 느려집니다."],
    },
    backups: {
      items: [item("/example/backups/pre-a1b2c3d-20261224-144856", "sample-app", 117, 1), item("/example/backups/pre-b2c3d4e-20261223-101013", "sample-app", 78, 2), item("/example/weather/20261220-101013-before", "sample-weather", 12, 5)],
      kept: [{ label: "/example/backups/pre-c3d4e5f-20261225-094143", reason: "서비스마다 최근 5개", bytes: 125 * MB }],
      notes: ["NAS 에 복사하고 다시 읽어 내용이 같은지 확인한 뒤에 로컬 파일을 지웁니다.", "비밀값 파일은 NAS 로 보내지 않고 로컬에 남깁니다."],
    },
    "stock-daily": {
      items: [item("/example/db/sample-20261218T030000.db", "매일 백업", 26, 7), item("/example/db/pre-change-sample.db", "작업 전 사본", 2027, 5, false)],
      kept: [{ label: "/example/db/sample-20261225T030000.db", reason: "매일 백업 최근 7개", bytes: 130 * MB }],
      notes: ["작업 전 사본(pre-*)은 매일 백업이 아니라서 선택하지 않은 상태로 보여 줍니다."],
    },
    "old-sources": { items: [item("/example/src-d4e5f60", "앱 소스", 55, 3), item("/example/app.prev-e5f6071", "이전 앱", 16, 9, false)], kept: [{ label: "/example/src-f607182", reason: "현재 버전", bytes: 55 * MB }], notes: [] },
    tmp: { items: [item("/tmp/sample-deploy.tar", "", 14.4, 8)], kept: [{ label: "/tmp", reason: "최근 7일 안에 바뀐 것", bytes: 1400 * MB }], notes: ["이 서버의 /tmp 는 메모리에 있습니다. 정리하면 디스크가 아니라 메모리가 늘어납니다."] },
    journal: { items: [], kept: [], notes: [] },
  };
  const titles: Record<string, [string, boolean, number]> = {
    "docker-images": ["Docker 미사용 이미지", false, 18500], "build-cache": ["Docker 빌드 캐시", true, 4100], "tool-images": ["안 쓰는 도구 이미지", false, 3876], "build-volumes": ["안 쓰는 빌드 저장 공간", false, 3080], backups: ["배포·작업 전 백업", true, 1800], "stock-daily": ["스톡 운영 DB 백업", false, 5300], "old-sources": ["옛 배포 소스", false, 2220], tmp: ["임시 파일", true, 1430], journal: ["시스템 로그", true, 180],
  };
  return {
    status: {
      disk: { total: 71.6 * 1024 * MB, used: 48.6 * 1024 * MB, free: 23 * 1024 * MB, percent: 68 }, swap: { total: 2048 * MB, used: 1900 * MB }, threshold: 75, autoEnabled: false, nas: { ok: true, free: 858 * 1024 * MB }, measuredAt: iso(now),
      info: [{ label: "maps 게시 안 된 지도", bytes: 3600 * MB, count: 5, note: "maps 관리 화면에서 게시·삭제" }],
      actions: Object.entries(titles).map(([key, [title, auto, mb]]) => {
        const items = plans[key]!.items;
        return { key, title, auto, memory: key === "tmp", moves: MOVES.has(key), size: mb * MB, count: items.length, reclaimable: items.filter((i) => i.selected).reduce((s, i) => s + i.bytes, 0), notes: plans[key]!.notes };
      }),
    },
    plans,
    runs: [
      { id: "20261220-050000-ab12", action: "backups", title: "배포·작업 전 백업", by: "n8n 자동", state: "partial", startedAt: iso(now - 5 * DAY), finishedAt: iso(now - 5 * DAY + 240_000), total: 2, freed: 96 * MB, message: "", items: [{ label: "/example/backups/pre-0a1b2c3-20261214-090000", bytes: 96 * MB, ok: true, message: "NAS example.tar" }, { label: "/example/backups/pre-1a2b3c4-20261213-090000", bytes: 0, ok: false, message: "미리보기 뒤에 바뀌어 건너뜀" }] },
    ],
  };
}

export async function startFakeDiskAgent(sample = sampleDisk()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuni-disk-"));
  const plans = new Map<string, DiskPlan>();
  const fake = {
    socket: path.join(dir, "agent.sock"),
    sample,
    requests: [] as { method: string; url: string; body: any }[],
    /** 테스트: 응답을 바꾼다 */
    respond: null as ((res: http.ServerResponse) => void) | null,
    close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => (fs.rmSync(dir, { recursive: true, force: true }), r())))),
  };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    fake.requests.push({ method: req.method!, url: req.url!, body });
    if (fake.respond) return fake.respond(res);
    const send = (status: number, v: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(v));
    const { runs } = sample;
    const url = req.url!.split("?")[0]!;
    if (url === "/v1/status") {
      const last = (key: string) => runs.find((r) => r.action === key && r.state !== "running");
      return send(200, { ...sample.status, running: runs.find((r) => r.state === "running") ?? null, actions: sample.status.actions.map((a) => { const r = last(a.key); return { ...a, last: r ? { id: r.id, at: r.finishedAt, freed: r.freed, state: r.state } : null }; }) });
    }
    if (url === "/v1/runs" && req.method === "GET") return send(200, { runs: runs.map(({ items: _, ...r }) => r) });
    if (url.startsWith("/v1/runs/")) {
      const r = runs.find((x) => x.id === url.slice(9));
      return r ? send(200, r) : send(404, { error: "없는 기록입니다" });
    }
    if (url === "/v1/plans") {
      const p = sample.plans[body.action];
      if (!p) return send(409, { error: "없는 항목입니다" });
      const plan = { id: crypto.randomBytes(8).toString("hex"), action: body.action, title: sample.status.actions.find((a) => a.key === body.action)!.title, moves: MOVES.has(body.action), ...p, bytes: p.items.filter((i) => i.selected).reduce((s, i) => s + i.bytes, 0) };
      plans.set(plan.id, plan);
      return send(200, plan);
    }
    if (url === "/v1/runs") {
      const p = plans.get(body.plan);
      if (!p) return send(409, { error: "미리보기가 끝났거나 이미 실행했습니다. 다시 미리보기 해 주세요" });
      plans.delete(body.plan);
      const items = p.items.filter((i) => body.items.includes(i.id)).map((i) => ({ label: i.label, bytes: i.bytes, ok: true, message: "" }));
      const now = new Date(Date.now() + 9 * 3600_000).toISOString();
      const run: DiskRun = { id: `${now.slice(0, 10).replaceAll("-", "")}-${now.slice(11, 19).replaceAll(":", "")}-${crypto.randomBytes(2).toString("hex")}`, action: p.action, title: p.title, by: body.by, state: "done", startedAt: iso(), finishedAt: iso(), total: items.length, freed: items.reduce((s, i) => s + i.bytes, 0), message: "", items };
      runs.unshift(run);
      return send(202, run);
    }
    if (url === "/v1/auto") return sample.status.autoEnabled ? send(200, { ok: true, results: [], disk: sample.status.disk }) : send(409, { error: "자동 정리가 꺼져 있습니다" });
    return send(404, { error: "없는 주소입니다" });
  });
  await new Promise<void>((r) => server.listen(fake.socket, r));
  return fake;
}
