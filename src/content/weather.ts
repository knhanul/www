// 홈에 보여 줄 날씨 요약. ‘이야기가 있는 날씨’의 공개 조회 API 를 서버가 읽어 온다.
// 날씨 서비스가 느리거나 멈춰도 홈은 기다리지 않고, 오래된 관측은 지금 날씨처럼 보여 주지 않는다.
export const STATIONS: Record<string, string> = { "108": "서울", "112": "인천", "119": "수원", "133": "대전", "143": "대구", "156": "광주", "159": "부산", "184": "제주" };
export const DEFAULT_STATION = "108";

export interface Weather {
  station: string;
  /** 관측 시각 */
  at: Date;
  temp: number;
  rain: string | null;
  max: number | null;
  min: number | null;
  /** 최근 10년 같은 시기·같은 시각 평균과의 차이 */
  diff: number | null;
}

const REFRESH_MS = 5 * 60_000;
const RETRY_MS = 60_000;
/** 관측은 한 시간마다 나온다. 두 시간이 넘은 값은 보여 주지 않는다 */
const MAX_AGE_MS = 2 * 3600_000;
const FIRST_WAIT_MS = 1200;

const number = (v: unknown, min: number, max: number): number | null => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : null);
const day = (ms: number) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);

/** 응답에서 확인한 값만 꺼낸다. 관측이 없거나 오래됐으면 null */
export function readWeather(body: any, station: string, now: number): Weather | null {
  const cur = body?.current;
  if (body?.ok !== true || String(body.station?.id) !== station || cur?.kind !== "obs" || cur.freshness?.state !== "fresh") return null;
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}):\d{2}$/.exec(String(cur.time));
  const at = m && new Date(`${m[1]}T${m[2]}:00+09:00`);
  const temp = number(cur.values?.ta, -60, 60);
  if (!at || Number.isNaN(at.getTime()) || temp === null) return null;
  const rain = cur.values.pty;
  const compare = Array.isArray(cur.compare?.ta) ? cur.compare.ta.find((c: any) => c?.id === "r10") : null;
  const w: Weather = {
    station: STATIONS[station]!,
    at,
    temp,
    rain: typeof rain === "string" && rain !== "없음" && /^[가-힣/]{1,10}$/.test(rain) ? rain : null,
    max: number(body.day?.max?.value, -60, 60),
    min: number(body.day?.min?.value, -60, 60),
    diff: number(compare?.diff, -60, 60),
  };
  return isCurrent(w, now) ? w : null;
}
const isCurrent = (w: Weather, now: number) => now - w.at.getTime() < MAX_AGE_MS && w.at.getTime() < now + 10 * 60_000 && day(w.at.getTime()) === day(now);

export type WeatherSource = ReturnType<typeof createWeather>;

export function createWeather(baseUrl: string | null, log: (m: string) => void = () => {}) {
  const cache = new Map<string, { value: Weather | null; nextAt: number; pending: Promise<void> | null }>();

  async function load(station: string): Promise<Weather | null> {
    const res = await fetch(`${baseUrl}/api/rt/now?station=${station}`, { headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return readWeather(await res.json(), station, Date.now());
  }
  return {
    async get(station: string): Promise<Weather | null> {
      if (!baseUrl || !Object.hasOwn(STATIONS, station)) return null;
      let e = cache.get(station);
      const first = !e;
      if (!e) cache.set(station, (e = { value: null, nextAt: 0, pending: null }));
      const entry = e;
      if (!entry.pending && Date.now() >= entry.nextAt) {
        entry.pending = load(station)
          .then((v) => {
            if (v) entry.value = v;
            entry.nextAt = Date.now() + (v ? REFRESH_MS : RETRY_MS);
          })
          .catch((err: Error) => {
            entry.nextAt = Date.now() + RETRY_MS;
            log(`weather summary failed: ${err.message}`);
          })
          .finally(() => (entry.pending = null));
      }
      // 처음 한 번만 잠깐 기다리고, 그 뒤로는 가진 값을 보여 주면서 뒤에서 새로 받는다
      if (first && entry.pending) await Promise.race([entry.pending, new Promise((r) => setTimeout(r, FIRST_WAIT_MS))]);
      return entry.value && isCurrent(entry.value, Date.now()) ? entry.value : null;
    },
  };
}
