// 서비스와 다운로드 프로그램, 배포 버전
import { one, rows, type Queryable, type Row } from "../db.ts";
import { compareVersions, primaryFirst } from "../lib/release-name.ts";
import { httpsUrl } from "../lib/text.ts";
import type { WeatherSource } from "./weather.ts";

export type Kind = "service" | "download";
export const KIND = {
  service: { label: "서비스", path: "/services" },
  download: { label: "다운로드", path: "/downloads" },
} as const;

export const itemPath = (i: Row): string => `${KIND[i.kind as Kind].path}/${encodeURIComponent(i.slug)}`;

export const publicItems = (db: Queryable, kind: Kind) =>
  rows(
    db,
    `SELECT i.*, r.version AS release_version, r.released_on FROM items i LEFT JOIN releases r ON r.id = i.current_release_id AND r.status = 'published'
      WHERE i.kind = $1 AND i.status = 'published' ORDER BY i.sort, i.created_at`,
    [kind],
  );

export const searchItems = (db: Queryable, q: string) => {
  const words = q.split(/\s+/).filter(Boolean).slice(0, 5).map((w) => `%${w.replace(/[\\%_]/g, "\\$&")}%`);
  return rows(db, `SELECT * FROM items WHERE status = 'published' AND (name || ' ' || tagline || ' ' || description || ' ' || highlights) ILIKE ALL($1::text[]) ORDER BY kind DESC, sort LIMIT 10`, [words]);
};

export const getItem = (db: Queryable, kind: Kind, slug: string) => one(db, `SELECT * FROM items WHERE kind = $1 AND slug = $2`, [kind, slug]);
export const shotsOf = (db: Queryable, itemId: string) =>
  rows(db, `SELECT s.alt, a.id, a.width, a.height FROM item_shots s JOIN assets a ON a.id = s.asset_id WHERE s.item_id = $1 ORDER BY s.sort`, [itemId]);

export interface Highlight {
  title: string;
  text: string;
  href: string;
  note?: string;
}
export const MAX_HIGHLIGHTS = 6;

/** 한 줄에 하나씩 ‘제목 | 설명 | 주소(선택) | 덧붙임(선택)’. 주소가 없으면 서비스를 연다. bad 는 https 가 아닌 주소가 든 줄 */
export function parseHighlights(text: string, fallback: string): { list: Highlight[]; bad: string[] } {
  const bad: string[] = [];
  const list = text.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
    const [title = "", body = "", url = "", note = ""] = l.split("|").map((x) => x.trim());
    const href = url && httpsUrl(url);
    if (!title || (url && !href)) bad.push(l);
    return { title, text: body, href: href || fallback, note };
  });
  return { list, bad };
}

export interface ShowcaseEntry {
  item: Row;
  highlights: Highlight[];
}

/** 서비스가 실제로 가진 대표 콘텐츠. 날씨는 지금 이야기를 받아 오고, 나머지는 운영자가 적은 것을 쓴다 */
export async function highlightsOf(item: Row, weather: WeatherSource, station: string): Promise<Highlight[]> {
  const own = parseHighlights(item.highlights, item.public_url || itemPath(item)).list;
  if (item.seed_key !== "service:weather" || !item.public_url) return own;
  const href = new URL(`?tab=story&stn=${station}`, item.public_url).href;
  return [...(await weather.stories(station)).map((s) => ({ ...s, href })), ...own];
}

export async function showcase(services: Row[], weather: WeatherSource, station: string): Promise<ShowcaseEntry[]> {
  const all = await Promise.all(services.map(async (item) => ({ item, highlights: await highlightsOf(item, weather, station) })));
  return all.filter((e) => e.highlights.length > 0);
}

export interface Release extends Row {
  files: Row[];
}
export async function releasesOf(db: Queryable, itemId: string, publicOnly: boolean): Promise<Release[]> {
  const list = await rows(db, `SELECT * FROM releases WHERE item_id = $1 ${publicOnly ? "AND status = 'published'" : ""} ORDER BY released_on DESC, created_at DESC`, [itemId]);
  const files = await rows(db, `SELECT * FROM release_files WHERE release_id = ANY($1::uuid[]) ORDER BY filename`, [list.map((r) => r.id)]);
  // 같은 날 올린 버전은 높은 것부터
  list.sort((a, b) => (a.released_on === b.released_on ? (compareVersions(b.version, a.version) ?? 0) : 0));
  return list.map((r) => ({ ...r, files: primaryFirst(files.filter((f) => f.release_id === r.id) as (Row & { filename: string; is_primary: boolean })[]) }));
}
