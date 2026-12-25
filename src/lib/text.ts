const dt = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
const longDate = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "long", day: "numeric" });

/** 2026-12-25 09:30 (한국 시간) */
export const kst = (d: Date | string) => dt.format(new Date(d));
/** 2026년 12월 25일 */
export const kstDate = (d: Date | string) => longDate.format(new Date(d));
/** datetime-local 입력값(한국 시간)을 Date 로. 형식이 틀리면 null */
export function parseKst(v: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return null;
  const d = new Date(`${v}:00+09:00`);
  // 2월 31일 같은 값은 다른 날짜로 넘어가므로 되돌려 비교한다
  return Number.isNaN(d.getTime()) || toKstInput(d) !== v ? null : d;
}
export const toKstInput = (d: Date | string) => kst(d).replace(" ", "T");

export function isDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
}

export function slugify(s: string): string {
  return s.normalize("NFC").toLowerCase().replace(/[^0-9a-z가-힣]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/, "");
}

export function parseTags(s: string): string[] {
  const tags = s.normalize("NFC").split(",").map((t) => t.trim().replace(/^#+/, "").replace(/\s+/g, " ").slice(0, 30)).filter(Boolean);
  return [...new Set(tags)].slice(0, 15);
}

export function fileSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export const isUuid = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s);

/** 외부로 나가는 링크는 https 만 받는다 */
export function httpsUrl(s: string): string | null {
  try {
    const u = new URL(s);
    return u.protocol === "https:" && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}
