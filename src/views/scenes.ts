// 화면에 쓰는 그림. 서비스와 프로그램마다 하나씩 두고, 홈의 날씨 타일만 지금 관측에 맞는 그림을 고른다.
import type { Weather } from "../content/weather.ts";
import type { Row } from "../db.ts";
import { html, type Html } from "../lib/html.ts";
import { kst } from "../lib/text.ts";

/** 처음 넣은 항목의 이름(seed_key)에 맞춘다. 운영자가 주소나 이름을 바꿔도 그림은 그대로다 */
const SCENES: Record<string, string> = {
  "service:weather": "weather-day",
  "service:stock": "chart",
  "service:gildam-studio": "trail",
  "service:pops": "music",
  "service:moa": "memo",
  "download:nuni-studio": "timeline",
  "download:pdf-compare": "compare",
  "download:nunu-player": "player",
};

/** 비와 눈은 관측에 있을 때만 그린다. 관측이 없으면 낮과 밤만 나눈다 */
export function weatherScene(w: Weather | null, now = new Date()): string {
  if (w?.rain?.includes("눈")) return "weather-snow";
  if (w?.rain) return "weather-rain";
  const hour = Number(kst(now).slice(11, 13));
  return hour >= 6 && hour < 19 ? "weather-day" : "weather-night";
}

export const sceneOf = (i: Row): string | null => SCENES[i.seed_key] ?? null;

/** 뜻이 없는 그림이라 대체 글은 비운다 */
export const scene = (name: string, eager = false): Html =>
  html`<img class="scene" src="/assets/scenes/${name}.svg" alt="" width="1200" height="700"${!eager && html` loading="lazy"`}>`;
