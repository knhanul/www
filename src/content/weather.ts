// 홈에 보여 줄 날씨 요약. ‘이야기가 있는 날씨’의 공개 조회 API 를 서버가 읽어 온다.
// 날씨 서비스가 느리거나 멈춰도 홈은 기다리지 않고, 오래된 관측은 지금 날씨처럼 보여 주지 않는다.
export const STATIONS: Record<string, string> = { "108": "서울", "112": "인천", "119": "수원", "133": "대전", "143": "대구", "156": "광주", "159": "부산", "184": "제주" };
export const DEFAULT_STATION = "108";

export interface DayRange {
  min: number;
  max: number;
}

export interface Weather {
  station: string;
  /** 관측 시각 */
  at: Date;
  temp: number;
  rain: string | null;
  /** 오늘 0~23시의 최저·최고. 지난 시각은 관측, 남은 시각은 예보. 모르면 null */
  range: DayRange | null;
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
    range: null,
    diff: number(compare?.diff, -60, 60),
  };
  return isCurrent(w, now) ? w : null;
}
const isCurrent = (w: Weather, now: number) => now - w.at.getTime() < MAX_AGE_MS && w.at.getTime() < now + 10 * 60_000 && day(w.at.getTime()) === day(now);

/**
 * 오늘의 시간별 기온에서 최저·최고를 구한다. 서비스의 day.min·day.max 는 새벽과 낮에 발표된 예보라 저녁이면 실제와 어긋난다.
 * 지난 관측 하나가 빠진 것은 앞뒤 시각이 있으면 넘어가고, 더 비어 있으면 최저·최고를 알 수 없는 것으로 본다.
 */
export function readRange(body: any, station: string, now: number): DayRange | null {
  if (body?.ok !== true || String(body.station?.id) !== station || body.date !== day(now) || !Array.isArray(body.hours) || body.hours.length !== 24) return null;
  const temps: (number | null)[] = body.hours.map((h: any, i: number) => (h?.hour === i ? number(h.obs, -60, 60) ?? number(h.fcst, -60, 60) : null));
  const known = temps.filter((v) => v !== null);
  if (known.length < 23 || temps[0] === null || temps[23] === null) return null;
  return { min: Math.min(...known), max: Math.max(...known) };
}

/** ‘이야기가 있는 날씨’가 만든 이야기 한 편. 문장은 고치지 않고 그대로 쓴다 */
export interface WeatherStory {
  title: string;
  text: string;
  /** 관측인지 예보인지와 기준 시각 */
  note: string;
}

const line = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null);

/** 오늘의 이야기. 세 시간이 지났거나 어제 만든 것은 쓰지 않는다 */
export function readStories(body: any, station: string, now: number): WeatherStory[] | null {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/.exec(String(body?.now));
  if (body?.ok !== true || String(body.station?.id) !== station || !m || !Array.isArray(body.stories)) return null;
  const at = Date.parse(`${m[1]}T${m[2]}:00+09:00`);
  if (!(now - at < 3 * 3600_000 && at < now + 10 * 60_000) || day(at) !== day(now)) return null;
  return body.stories.flatMap((s: any) => {
    const title = line(s?.title, 120);
    const text = line(s?.text, 500);
    return title && text ? [{ title, text, note: `${s.kind === "예보" || s.kind === "관측" ? `기상청 ${s.kind}, ` : ""}${m[2]} 기준` }] : [];
  }).slice(0, 4);
}

/** 오늘과 같은 날짜의 지난 기록 */
export function readOnThisDay(body: any, station: string, now: number): WeatherStory[] | null {
  if (body?.ok === false || !Array.isArray(body?.stories)) return null;
  const list = body.stories.filter((s: any) => line(s?.text, 500));
  const s = list.find((x: any) => x.id === "D-extremes") ?? list[0];
  const [, month, date] = day(now).split("-").map(Number);
  return s ? [{ title: `${month}월 ${date}일, ${STATIONS[station]}의 지난 날씨`, text: s.text.trim(), note: "기상청 관측, 1970년부터" }] : [];
}

/** 오늘과 기온 흐름이 가장 닮은 지난날. 이른 새벽처럼 비교할 시각이 모자라면 서비스가 찾지 않는다 */
export function readSimilar(body: any, station: string, now: number): WeatherStory[] | null {
  if (typeof body?.ok !== "boolean" || String(body.station?.id) !== station || body.date !== day(now)) return null;
  const best = body.top?.[0];
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(best?.date));
  const last = number(body.hoursUsed?.at?.(-1), 0, 23);
  const gap = number(best?.rmse, 0, 30);
  if (!body.ok || !m || last === null || gap === null) return [];
  return [{ title: `오늘과 닮은 날은 ${m[1]}년 ${Number(m[2])}월 ${Number(m[3])}일`, text: `오늘 0시부터 ${last}시까지의 기온 흐름이 가장 비슷했던 날입니다. 같은 시각의 기온 차이는 ${gap}℃ 안팎입니다.`, note: `기상청 관측, ${STATIONS[station]}` }];
}

/** 관측 통계로 답하는 질문. 앱과 같이 가장 오래된 기준 연대와 견준 문장을 먼저 쓰고, 자료가 모자란 질문은 뺀다 */
export function readQuestions(body: any, station: string): WeatherStory[] | null {
  if (body?.ok !== true || String(body.station?.station_id) !== station || !Array.isArray(body.cards)) return null;
  return body.cards.flatMap((c: any) => {
    const title = line(c?.q, 120);
    const text = c?.deltaLong?.available === true ? line(c.textLong, 500) : c?.delta?.available === true ? line(c.text, 500) : null;
    return title && text ? [{ title, text, note: `기상청 관측, ${STATIONS[station]}` }] : [];
  }).slice(0, 3);
}

export type WeatherSource = ReturnType<typeof createWeather>;

export function createWeather(baseUrl: string | null, log: (m: string) => void = () => {}) {
  /** 처음 한 번만 잠깐 기다리고, 그 뒤로는 가진 값을 보여 주면서 뒤에서 새로 받는다 */
  function remember<T>(what: string, path: (station: string) => string, read: (body: any, station: string, now: number) => T | null, refreshMs: number, current: (v: T, now: number, readAt: number) => boolean) {
    const cache = new Map<string, { value: T | null; readAt: number; nextAt: number; pending: Promise<void> | null }>();
    async function load(station: string): Promise<T | null> {
      const res = await fetch(`${baseUrl}${path(station)}`, { headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return read(await res.json(), station, Date.now());
    }
    return async (station: string): Promise<T | null> => {
      if (!baseUrl || !Object.hasOwn(STATIONS, station)) return null;
      const known = cache.get(station);
      const entry = known ?? { value: null, readAt: 0, nextAt: 0, pending: null };
      if (!known) cache.set(station, entry);
      const usable = () => entry.value !== null && current(entry.value, Date.now(), entry.readAt);
      // 날짜가 바뀌어 못 쓰게 된 값은 새로고침 시각 전이라도 다시 받는다
      if (!entry.pending && (Date.now() >= entry.nextAt || (entry.value !== null && !usable()))) {
        entry.pending = load(station)
          .then((v) => {
            if (v !== null) Object.assign(entry, { value: v, readAt: Date.now() });
            else if (!usable()) entry.value = null;
            entry.nextAt = Date.now() + (v !== null ? refreshMs : RETRY_MS);
          })
          .catch((err: Error) => {
            if (!usable()) entry.value = null;
            entry.nextAt = Date.now() + RETRY_MS;
            log(`weather ${what} failed: ${err.message}`);
          })
          .finally(() => (entry.pending = null));
      }
      if (!known && entry.pending) await Promise.race([entry.pending, new Promise((r) => setTimeout(r, FIRST_WAIT_MS))]);
      return usable() ? entry.value : null;
    };
  }
  const sameDay = (now: number, readAt: number) => day(now) === day(readAt);
  const summary = remember("summary", (id) => `/api/rt/now?station=${id}`, readWeather, REFRESH_MS, isCurrent);
  const range = remember("today", (id) => `/api/rt/today?station=${id}`, readRange, REFRESH_MS, (_v, now, readAt) => sameDay(now, readAt) && now - readAt < MAX_AGE_MS);
  const stories = remember("stories", (id) => `/api/rt/stories?station=${id}`, readStories, REFRESH_MS, (_v, now, readAt) => sameDay(now, readAt) && now - readAt < MAX_AGE_MS);
  const onThisDay = remember(
    "history",
    (id) => {
      const [, m, d] = day(Date.now()).split("-").map(Number);
      return `/api/stats/date-weather?stn=${id}&cal=solar&m=${m}&d=${d}&period=all&part=daily`;
    },
    readOnThisDay,
    6 * 3600_000,
    (_v, now, readAt) => sameDay(now, readAt),
  );
  const similar = remember("similar", (id) => `/api/rt/similar?station=${id}&day=today`, readSimilar, 30 * 60_000, (_v, now, readAt) => sameDay(now, readAt) && now - readAt < MAX_AGE_MS);
  const questions = remember("questions", (id) => `/api/stats/highlights?station=${id}`, readQuestions, 6 * 3600_000, (_v, now, readAt) => sameDay(now, readAt));
  return {
    /** 지금 날씨와 오늘의 최저·최고. 두 응답의 시각이 조금 달라도 지금 기온은 늘 그 사이에 있게 한다 */
    async get(station: string): Promise<Weather | null> {
      const [w, r] = await Promise.all([summary(station), range(station)]);
      return w && { ...w, range: r && { min: Math.min(r.min, w.temp), max: Math.max(r.max, w.temp) } };
    },
    /** 오늘의 이야기, 닮은 날, 같은 날짜의 지난 기록, 질문으로 보는 날씨. 받지 못한 쪽은 빠진다 */
    async stories(station: string): Promise<WeatherStory[]> {
      const parts = await Promise.all([stories(station), similar(station), onThisDay(station), questions(station)]);
      return parts.flatMap((p) => p ?? []);
    },
  };
}
