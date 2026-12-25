// 개발·테스트용 OpenClaw 상태. 연결 프로그램이 보내는 것과 같은 모양이며 이름과 값은 예시다.
import type { Report } from "../src/ops/openclaw.ts";

export function sampleReport(now = Date.now(), over: Partial<Report> = {}): Report {
  const at = (h: number) => new Date(now + h * 3600_000).toISOString();
  return {
    version: "2026.12.21", gateway: true,
    session: { scope: "per-sender", dmScope: "main", groupScope: "per-group", reset: "" },
    model: { primary: "xai/example-model", fallbacks: ["google/example-model-with-a-long-name-preview"] },
    auth: [
      { id: "xai", state: "ok", expiresAt: null, windows: [{ label: "Weekly", used: 35, resetAt: at(60) }] },
      { id: "openai", state: "expiring", expiresAt: at(20), windows: [{ label: "5h", used: 80, resetAt: at(2) }, { label: "Week", used: 41, resetAt: at(90) }] },
      { id: "google", state: "static", expiresAt: null, windows: [] },
    ],
    jobs: [
      { id: "job-morning", name: "아침 요약", enabled: true, state: "ok", schedule: "0 7 * * * (Asia/Seoul)", nextAt: at(10), lastAt: at(-14), error: "", failures: 0 },
      { id: "job-weekly", name: "한 주 정리를 모아 보내는 이름이 조금 긴 예약 작업", enabled: true, state: "error", schedule: "0 21 * * 0 (Asia/Seoul)", nextAt: at(50), lastAt: at(-30), error: "All models failed (2): xai/example-model: Connection error. (timeout)", failures: 3 },
      { id: "job-old", name: "쓰지 않는 작업", enabled: false, state: "disabled", schedule: "6시간마다", nextAt: null, lastAt: null, error: "", failures: 0 },
    ],
    actions: ["gateway.restart", "cron.run", "cron.disable", "cron.enable"],
    errors: [],
    ...over,
  };
}
