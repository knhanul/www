// 누니 ID 의 실제 역할(platform_admin, brand_role)을 포탈 권한 네 가지에 대응한다.
import type { Session } from "./sessions.ts";

export type Perm = "write" | "review" | "release" | "system";
export const PERM_LABEL: Record<Perm, string> = { write: "작성", review: "검토·공개", release: "서비스·배포", system: "시스템 관리" };

export function permissionsOf(brandRole: string, platformAdmin: boolean): Perm[] {
  if (platformAdmin) return ["write", "review", "release", "system"];
  if (brandRole === "brand_admin") return ["write", "review", "release"];
  if (brandRole === "staff") return ["write"];
  return [];
}

export const can = (s: Session | null | undefined, p: Perm): boolean => Boolean(s?.perms.includes(p));
export const isStaff = (s: Session | null | undefined): boolean => Boolean(s?.perms.length);
