// 홈 화면 구성: 블록 순서·노출 여부와 추천 글. 운영자가 바꾼 값은 settings 에 저장한다.
import { one, type Queryable, type Row } from "../db.ts";
import { publicItems, showcase, type ShowcaseEntry } from "./catalog.ts";
import { DEFAULT_STATION, STATIONS, type Weather, type WeatherSource } from "./weather.ts";
import { latestStories } from "./community.ts";
import { latestPublic, publicByIds, publicSeries, seriesPosts } from "./posts.ts";

/** 처음 순서. 글보다 웹서비스의 콘텐츠가 먼저 나온다 */
export const BLOCKS = {
  today: "날씨 요약과 스톡 바로가기",
  showcase: "서비스 대표 콘텐츠",
  services: "서비스",
  downloads: "다운로드",
  featured: "대표 글과 보조 글",
  latest: "최신 이야기",
  series: "연재 시리즈",
  community: "회원이 보내온 글",
} as const;
export type BlockKey = keyof typeof BLOCKS;
export interface HomeConfig {
  blocks: { key: BlockKey; on: boolean }[];
  /** 첫 번째가 대표 글, 나머지가 보조 글 */
  featured: string[];
  /** 날씨 요약을 보여 줄 지점 */
  station: string;
}
export const MAX_FEATURED = 4;
const TODAY_SLUGS = ["weather", "stock"];

export async function homeConfig(db: Queryable): Promise<HomeConfig> {
  const saved = (await one(db, `SELECT value FROM settings WHERE key = 'home'`))?.value as Partial<HomeConfig> | undefined;
  const blocks = (saved?.blocks ?? []).filter((b) => b.key in BLOCKS);
  for (const key of Object.keys(BLOCKS) as BlockKey[]) if (!blocks.some((b) => b.key === key)) blocks.push({ key, on: true });
  return { blocks, featured: saved?.featured ?? [], station: Object.hasOwn(STATIONS, saved?.station ?? "") ? saved!.station! : DEFAULT_STATION };
}

export const saveHome = (db: Queryable, v: HomeConfig) =>
  db.query(`INSERT INTO settings (key, value) VALUES ('home', $1) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now()`, [JSON.stringify(v)]);

export interface HomeData {
  order: BlockKey[];
  showcase: ShowcaseEntry[];
  featured: Row[];
  latest: Row[];
  today: Row[];
  weather: Weather | null;
  series: (Row & { posts: Row[] })[];
  services: Row[];
  downloads: Row[];
  community: Row[];
}

export async function homeData(db: Queryable, weather: WeatherSource): Promise<HomeData> {
  const cfg = await homeConfig(db);
  const on = new Set(cfg.blocks.filter((b) => b.on).map((b) => b.key));
  // 고른 글이 비공개가 되면 빠지고, 고른 글이 없으면 최근 글이 대표 글이 된다
  let featured: Row[] = [];
  if (on.has("featured")) {
    featured = await publicByIds(db, cfg.featured);
    if (!featured.length) featured = await latestPublic(db, 3);
  }
  const latest = on.has("latest") ? await latestPublic(db, 6, featured.map((p) => p.id)) : [];
  const series = on.has("series") ? (await publicSeries(db)).slice(0, 3) : [];
  const services = on.has("services") || on.has("today") || on.has("showcase") ? await publicItems(db, "service") : [];
  const today = on.has("today") ? services.filter((s) => TODAY_SLUGS.includes(s.slug)) : [];
  const [entries, now] = await Promise.all([on.has("showcase") ? showcase(services, weather, cfg.station) : [], today.some((s) => s.slug === "weather") ? weather.get(cfg.station) : null]);
  return {
    order: cfg.blocks.filter((b) => b.on).map((b) => b.key),
    showcase: entries,
    featured,
    latest,
    today,
    weather: now,
    series: await Promise.all(series.map(async (s) => ({ ...s, posts: (await seriesPosts(db, s.id)).slice(0, 4) }))),
    // 같은 서비스를 두 번 보여 주지 않는다
    services: on.has("services") ? services.filter((s) => !today.includes(s)) : [],
    downloads: on.has("downloads") ? await publicItems(db, "download") : [],
    community: on.has("community") ? await latestStories(db, 4) : [],
  };
}
