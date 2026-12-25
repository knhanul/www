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
    // 새벽 예보라 저녁에는 맞지 않는 값. 포탈은 쓰지 않는다
    day: { max: { kind: "fcst", value: 2 }, min: { kind: "fcst", value: 0 } },
    part: "now",
  };
}

/** /api/rt/today 와 같은 모양. 지난 시각은 관측(obs), 남은 시각은 예보(fcst) */
export function sampleToday(station: string, name: string, now = Date.now()) {
  const text = kstText(now);
  const date = text.slice(0, 10);
  const hours = Array.from({ length: 24 }, (_, hour) => {
    const ta = hour === 0 ? 1 : hour === 23 ? -7 : -3.2;
    const past = hour <= Number(text.slice(11, 13));
    return { hour, time: `${date} ${String(hour).padStart(2, "0")}:00:00`, obs: past ? ta : null, fcst: past ? null : ta, base: { all: 0.1, r10: 20, r5: -20 } } as { hour: number; time: string; obs: number | null; fcst: number | null; base: object };
  });
  return { ok: true, now: text.slice(0, 16), date, station: { id: station, name }, hours };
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

/** /api/rt/similar 와 같은 모양 */
export const sampleSimilar = (station: string, name: string, now = Date.now()) => ({
  ok: true, station: { id: station, name }, day: "today", mode: "partial", date: kstText(now).slice(0, 10), hoursUsed: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  top: [{ date: "2012-12-19", score: 0.84, rmse: 0.84 }, { date: "2005-12-30", score: 0.91, rmse: 0.91 }],
});

/** /api/stats/highlights 와 같은 모양 */
export const sampleQuestions = (station: string) => ({
  ok: true, station: { station_id: station },
  cards: [
    { id: "warmer", q: "예전보다 더워졌을까?", delta: { available: true }, text: "1990년대와 견준 문장", deltaLong: { available: true }, textLong: "최근 2016~2025년 평균(13.7℃)이 1970~1979년 평균(11.9℃)보다 +1.7℃ 높습니다." },
    { id: "heat", q: "여름 폭염일은 늘었을까?", delta: { available: true }, text: "최근 2016~2025년 평균(17.6일)이 1990~1999년 평균(8.9일)보다 +8.7일 많습니다.", deltaLong: { available: false }, textLong: "비교할 자료가 부족합니다" },
    { id: "rainy", q: "비가 더 자주 올까?", delta: { available: false }, text: "비교할 자료가 부족합니다", deltaLong: { available: false }, textLong: "비교할 자료가 부족합니다" },
    { id: "range", q: "일교차가 커졌을까?", delta: { available: true }, text: "최근 2016~2025년 평균(8.9℃)이 1990~1999년 평균(8.5℃)보다 +0.4℃ 높습니다.", deltaLong: { available: false }, textLong: "" },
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
    const answers: Record<string, () => unknown> = { today: () => sampleToday(station, station), stories: () => sampleStories(station, station), "date-weather": sampleHistory, similar: () => sampleSimilar(station, station), highlights: () => sampleQuestions(station) };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify((answers[url.pathname.split("/").at(-1)!] ?? (() => sampleNow(station, station)))()));
  });
  await new Promise<void>((r) => server.listen(port, host, r));
  fake.url = `http://${host}:${(server.address() as { port: number }).port}`;
  return fake;
}
