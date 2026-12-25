// 개발·테스트용 디스크 정리 에이전트. 실제 에이전트와 같은 모양으로 답하고 아무것도 지우지 않는다. 이름과 값은 예시다.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { DiskAction, DiskPlan, DiskRun, DiskStatus, ServerStatus } from "../src/ops/disk.ts";

const MB = 1024 ** 2;
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const DAY = 86400_000;

type Sample = { status: Omit<DiskStatus, "running" | "actions"> & { actions: Omit<DiskAction, "last">[] }; plans: Record<string, Pick<DiskPlan, "items" | "kept" | "notes">>; runs: DiskRun[]; server: Omit<ServerStatus, "disk" | "threshold" | "nas" | "measuredAt"> };

export function sampleDisk(now = Date.now()): Sample {
  const item = (label: string, detail: string, mb: number, daysAgo: number | null, selected = true) => ({ id: crypto.createHash("sha256").update(label).digest("hex").slice(0, 16), label, detail, bytes: Math.round(mb * MB), at: daysAgo === null ? null : iso(now - daysAgo * DAY), selected });
  const plans: Sample["plans"] = {
    "docker-images": {
      items: [...[4, 5, 6, 7].map((n) => item(`local/sample-app:v1.${20 - n}`, "local/sample-app", 44.1 + n, n)), item("local/sample-weather:rollback-20261212-very-long-tag-name-for-layout-check", "local/sample-weather", 5.4, 13)],
      kept: [{ label: "local/sample-app:v1.20", reason: "컨테이너가 사용 중", bytes: 46 * MB }, { label: "local/sample-app:v1.19", reason: "최신 3개", bytes: 45 * MB }, { label: "sample-db:16", reason: "외부에서 받은 이미지는 규칙에 없어 지우지 않음", bytes: 550 * MB }],
      notes: ["예상 용량은 이미지마다 혼자 쓰는 부분만 더한 값입니다."],
    },
    "build-cache": { items: [item("7일 넘게 쓰지 않은 빌드 캐시 39개", "최근에 쓴 캐시는 남깁니다", 782, null)], kept: [], notes: [] },
    backups: {
      items: [item("/example/backups/pre-a1b2c3d-20261224-144856", "NAS 로 옮김", 117, 1), item("/example/backups/pre-b2c3d4e-20261223-101013", "NAS 로 옮김", 78, 2)],
      kept: [{ label: "/example/backups/pre-c3d4e5f-20261225-094143", reason: "최근 5개", bytes: 125 * MB }],
      notes: ["NAS 에 복사하고 다시 읽어 내용이 같은지 확인한 뒤에 로컬 파일을 지웁니다.", "비밀값 파일은 NAS 로 보내지 않고 로컬에 남깁니다."],
    },
    "old-sources": { items: [item("/example/src-d4e5f60", "앱 소스", 55, 3), item("/example/app.prev-e5f6071", "이전 앱", 16, 9, false)], kept: [{ label: "/example/src-f607182", reason: "현재 버전", bytes: 55 * MB }], notes: [] },
    tmp: { items: [item("/tmp/sample-deploy.tar", "", 14.4, 8)], kept: [{ label: "/tmp", reason: "최근 7일 안에 바뀐 것", bytes: 1400 * MB }], notes: ["이 서버의 /tmp 는 메모리에 있습니다. 정리하면 디스크가 아니라 메모리가 늘어납니다."] },
    journal: { items: [], kept: [], notes: [] },
  };
  const titles: Record<string, [string, boolean, number]> = {
    "docker-images": ["Docker 미사용 이미지", false, 18500], "build-cache": ["Docker 빌드 캐시", true, 4100], backups: ["배포 전 백업", true, 1800], "old-sources": ["옛 배포 소스", false, 2220], tmp: ["임시 파일", true, 1430], journal: ["시스템 로그", true, 180],
  };
  const box = (name: string, health: string | null = "healthy", state = "running") => ({ name, state, health, status: state === "running" ? "Up 3 days" : "Exited (0) 2 weeks ago" });
  const commit = (c: string) => c.repeat(40);
  return {
    server: {
      bootedAt: iso(now - 21 * DAY),
      memory: { total: 3800 * MB, available: 1450 * MB, swapTotal: 2048 * MB, swapFree: 1800 * MB },
      services: {
        items: [
          { name: "sample-app", version: commit("a"), previous: commit("b"), deployedAt: iso(now - DAY), containers: [box("sample-app"), box("sample-app-worker", null)], images: [{ version: commit("a"), at: iso(now - DAY) }, { version: commit("b"), at: iso(now - 4 * DAY) }] },
          { name: "sample-db", version: null, previous: null, deployedAt: null, containers: [box("sample-db")], images: [] },
          { name: "sample-old-site", version: null, previous: null, deployedAt: null, containers: [box("sample-old-site", null, "exited")], images: [] },
          { name: "sample-weather", version: "c1d2e3f", previous: null, deployedAt: iso(now - 9 * DAY), containers: [box("sample-weather")], images: [] },
        ],
      },
      backups: {
        items: [
          { key: "sample-db-backup", title: "예시 DB", state: "ok", lastAt: iso(now - 0.4 * DAY), failedAt: null, nextAt: iso(now + 0.6 * DAY), bytes: 41 * MB, count: 7 },
          { key: "sample-files-backup", title: "예시 파일 (NAS)", state: "failed", lastAt: iso(now - 1.4 * DAY), failedAt: iso(now - 0.4 * DAY), nextAt: iso(now + 0.6 * DAY), bytes: null, count: null },
          { key: "sample-old-backup", title: "예시 옛 백업", state: "off", lastAt: iso(now - 70 * DAY), failedAt: null, nextAt: null, bytes: 310 * MB, count: 7 },
        ],
      },
    },
    status: {
      disk: { total: 71.6 * 1024 * MB, used: 48.6 * 1024 * MB, free: 23 * 1024 * MB, percent: 68 }, threshold: 75, autoEnabled: false, nas: { ok: true, free: 858 * 1024 * MB }, measuredAt: iso(now),
      actions: Object.entries(titles).map(([key, [title, auto, mb]]) => {
        const items = plans[key]!.items;
        return { key, title, auto, memory: key === "tmp", size: mb * MB, count: items.length, reclaimable: items.filter((i) => i.selected).reduce((s, i) => s + i.bytes, 0), notes: plans[key]!.notes };
      }),
    },
    plans,
    runs: [
      { id: "20261220-050000-ab12", action: "backups", title: "배포 전 백업", by: "n8n 자동", state: "partial", startedAt: iso(now - 5 * DAY), finishedAt: iso(now - 5 * DAY + 240_000), total: 2, freed: 96 * MB, message: "", items: [{ label: "/example/backups/pre-0a1b2c3-20261214-090000", bytes: 96 * MB, ok: true, message: "NAS example.tar" }, { label: "/example/backups/pre-1a2b3c4-20261213-090000", bytes: 0, ok: false, message: "미리보기 뒤에 바뀌어 건너뜀" }] },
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
    if (url === "/v1/server") return send(200, { ...sample.server, disk: sample.status.disk, threshold: sample.status.threshold, nas: sample.status.nas, measuredAt: iso() } satisfies ServerStatus);
    if (url === "/v1/runs" && req.method === "GET") return send(200, { runs: runs.map(({ items: _, ...r }) => r) });
    if (url.startsWith("/v1/runs/")) {
      const r = runs.find((x) => x.id === url.slice(9));
      return r ? send(200, r) : send(404, { error: "없는 기록입니다" });
    }
    if (url === "/v1/plans") {
      const p = sample.plans[body.action];
      if (!p) return send(409, { error: "없는 항목입니다" });
      const plan = { id: crypto.randomBytes(8).toString("hex"), action: body.action, title: sample.status.actions.find((a) => a.key === body.action)!.title, ...p, bytes: p.items.filter((i) => i.selected).reduce((s, i) => s + i.bytes, 0) };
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
