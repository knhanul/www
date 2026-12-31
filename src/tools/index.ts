// 도구 목록. 한 줄을 더하거나 빼면 도구 화면과 관리 화면에 함께 반영된다.
import { can } from "../auth/permissions.ts";
import type { Session } from "../auth/sessions.ts";
import type { Queryable } from "../db.ts";
import { one } from "../db.ts";
import { photoCrop } from "./photo-crop.ts";
import { scoreView } from "./score-view.ts";
import { svgImage } from "./svg-image.ts";
import type { Tool } from "./types.ts";
import { youtubeAudio } from "./youtube-audio.ts";

export const TOOLS: Tool[] = [svgImage, photoCrop, scoreView, youtubeAudio];

export interface ToolState {
  tool: Tool;
  on: boolean;
}

/** 운영자가 정한 순서와 노출 여부. 새로 더한 도구는 맨 뒤에 켜진 채로 나온다 */
export async function toolStates(db: Queryable): Promise<ToolState[]> {
  const saved = ((await one(db, `SELECT value FROM settings WHERE key = 'tools'`))?.value ?? []) as { slug: string; on: boolean }[];
  const known = saved.flatMap((s) => {
    const tool = TOOLS.find((t) => t.slug === s.slug);
    return tool ? [{ tool, on: s.on }] : [];
  });
  return [...known, ...TOOLS.filter((t) => !known.some((k) => k.tool === t)).map((tool) => ({ tool, on: true }))];
}
/** 켜 둔 도구 중 이 사람이 쓸 수 있는 것 */
export const openTools = async (db: Queryable, session: Session | null = null): Promise<Tool[]> => (await toolStates(db)).filter((s) => s.on && (!s.tool.perm || can(session, s.tool.perm))).map((s) => s.tool);

export const saveTools = (db: Queryable, v: { slug: string; on: boolean }[]) =>
  db.query(`INSERT INTO settings (key, value) VALUES ('tools', $1) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now()`, [JSON.stringify(v)]);
