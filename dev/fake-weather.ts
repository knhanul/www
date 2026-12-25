// 개발·테스트용 날씨 서버. ‘이야기가 있는 날씨’의 /api/rt/now 와 같은 모양으로 답한다. 값은 예시다.
import http from "node:http";

const kstText = (ms: number) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 19).replace("T", " ");

export function sampleNow(station: string, name: string, now = Date.now()) {
  // 관측은 정시마다 나온다. 자정 직후에도 오늘 관측으로 남게 지금 시각의 정시를 쓴다
  const time = `${kstText(now).slice(0, 13)}:00:00`;
  return {
    ok: true,
    station: { id: station, name },
    current: {
      time, kind: "obs", source: "기상청 초단기실황(격자)", freshness: { state: "fresh", ageMin: 20, text: "최신" },
      values: { ta: -3.2, hm: 61, rn1: 0, ws: 2.1, vec: 310, windDir: "북서풍", pty: "눈날림" as unknown },
      compare: { ta: [{ id: "all", diff: -1.8 }, { id: "r10", diff: -2.4 }, { id: "r5", diff: -2.9 }] },
    },
    day: { max: { kind: "fcst", value: 1 as number | null }, min: { kind: "fcst", value: -7 as number | null } },
    part: "now",
  };
}

/** /api/rt/stories 와 같은 모양 */
export function sampleStories(station: string, name: string, now = Date.now()) {
  return {
    ok: true, station: { id: station, name }, now: kstText(now).slice(0, 16),
    stories: [
      { title: "내일 아침, 이맘때보다 상당히 쌀쌀해요", text: "내일 최저 -13℃ 예보 — 같은 시기 최저기온 평균 -4.9℃보다 8.1℃ 낮아요. 과거 자료 838개 중 낮은 쪽 3.3%.", kind: "예보" },
      { title: "오늘은 낮과 밤 기온 차가 작아요", text: "일교차 2℃(최고 2℃, 최저 0℃ 예보) — 이맘때 평균 7.7℃보다 작아요.", kind: "예보" },
      { title: "최근 5년 이맘때 이 시각은 장기 평균보다 서늘했어요", text: "최근 5년 평균이 1990년 이후 평균보다 낮아요.", kind: "관측" },
    ] as { title: unknown; text: unknown; kind: string }[],
  };
}

/** /api/stats/date-weather 와 같은 모양 */
export const sampleHistory = () => ({
  ok: true,
  stories: [
    { id: "D-rain", text: "1970~2025년 중 자료가 있는 56개 해에서, 이날 비나 눈이 온 해는 10번이었습니다." },
    { id: "D-extremes", text: "가장 더웠던 해는 2006년(최고 12.6℃), 가장 추웠던 해는 1973년(최저 -14.5℃)입니다." },
  ],
});

export async function startFakeWeather(port = 0, host = "127.0.0.1") {
  const fake = {
    url: "",
    requests: [] as string[],
    /** 테스트: 응답을 바꾼다 */
    respond: null as ((req: http.IncomingMessage, res: http.ServerResponse) => void) | null,
    close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
  };
  const server = http.createServer((req, res) => {
    fake.requests.push(req.url!);
    if (fake.respond) return fake.respond(req, res);
    const url = new URL(req.url!, "http://x");
    const station = url.searchParams.get("station") ?? "";
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(url.pathname.endsWith("/stories") ? sampleStories(station, station) : url.pathname.endsWith("/date-weather") ? sampleHistory() : sampleNow(station, station)));
  });
  await new Promise<void>((r) => server.listen(port, host, r));
  fake.url = `http://${host}:${(server.address() as { port: number }).port}`;
  return fake;
}
