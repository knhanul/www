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
    const station = new URL(req.url!, "http://x").searchParams.get("station") ?? "";
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(sampleNow(station, station)));
  });
  await new Promise<void>((r) => server.listen(port, host, r));
  fake.url = `http://${host}:${(server.address() as { port: number }).port}`;
  return fake;
}
