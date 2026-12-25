// 폼 값 읽기와 검사
import type { FastifyRequest } from "fastify";
import { httpsUrl, isUuid } from "../lib/text.ts";

export type Form = Record<string, unknown>;
export const formOf = (req: FastifyRequest): Form => (req.body && typeof req.body === "object" ? (req.body as Form) : {});

// PostgreSQL text 에 넣을 수 없는 NUL 은 지운다
export const str = (f: Form, k: string, max = 200): string => {
  const v = Array.isArray(f[k]) ? f[k][0] : f[k];
  return typeof v === "string" ? v.replace(/\0/g, "").replace(/\r\n/g, "\n").trim().slice(0, max) : "";
};
export const list = (f: Form, k: string): string[] => (Array.isArray(f[k]) ? f[k] : [f[k]]).filter((v): v is string => typeof v === "string" && v !== "");
export const flag = (f: Form, k: string): boolean => str(f, k) !== "";
export const int = (f: Form, k: string): number | null => {
  const s = str(f, k, 12);
  return /^\d{1,9}$/.test(s) ? Number(s) : null;
};
export const uuid = (f: Form, k: string): string | null => {
  const s = str(f, k, 40);
  return isUuid(s) ? s : null;
};
export const pick = <T extends string>(f: Form, k: string, allowed: readonly T[]): T => {
  const s = str(f, k, 20) as T;
  return allowed.includes(s) ? s : allowed[0]!;
};
/** 비어 있거나 https 주소. 틀리면 errors 에 넣는다 */
export function link(f: Form, k: string, label: string, errors: string[]): string {
  const s = str(f, k, 500);
  if (!s) return "";
  const u = httpsUrl(s);
  if (!u) errors.push(`${label}은(는) https:// 로 시작하는 주소여야 합니다.`);
  return u ?? s;
}
