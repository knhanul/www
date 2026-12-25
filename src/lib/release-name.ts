// 설치 파일 이름에서 버전과 종류를 읽고, 버전의 앞뒤와 대표 파일을 정한다
const PRE = "alpha|beta|rc|preview|dev";
const IN_NAME = new RegExp(`(?<![A-Za-z0-9.])v?(\\d+\\.\\d+(?:\\.\\d+){0,2}(?:[-_.]?(?:${PRE})[-_.]?\\d*)?)(?![A-Za-z0-9])`, "gi");
const VERSION = new RegExp(`^v?(\\d+(?:\\.\\d+){0,3})(?:[-_.]?(${PRE})[-_.]?(\\d*))?$`, "i");

/** 이름의 마지막 버전 표기. 1.5.0_beta2 와 1.5.0-beta.2 는 모두 1.5.0-beta2 로 적는다 */
export function versionInName(filename: string): string | null {
  const raw = [...filename.matchAll(IN_NAME)].at(-1)?.[1];
  return raw ? normalizeVersion(raw) : null;
}
export function normalizeVersion(v: string): string {
  const m = VERSION.exec(v.trim());
  return m ? m[1]! + (m[2] ? `-${m[2].toLowerCase()}${m[3]}` : "") : v.trim();
}

export const isPrerelease = (v: string): boolean => Boolean(VERSION.exec(v.trim())?.[2]);

/** 뒤가 높으면 음수. 숫자로 읽을 수 없는 버전이 있으면 null */
export function compareVersions(a: string, b: string): number | null {
  const [x, y] = [VERSION.exec(a.trim()), VERSION.exec(b.trim())];
  if (!x || !y) return null;
  const [p, q] = [x[1]!.split(".").map(Number), y[1]!.split(".").map(Number)];
  for (let i = 0; i < 4; i++) if ((p[i] ?? 0) !== (q[i] ?? 0)) return (p[i] ?? 0) - (q[i] ?? 0);
  const order = ["dev", "alpha", "beta", "preview", "rc"];
  const rank = (m: RegExpExecArray) => (m[2] ? order.indexOf(m[2].toLowerCase()) : order.length);
  return rank(x) - rank(y) || Number(x[3] || 0) - Number(y[3] || 0);
}

/** 새로 공개한 버전을 기본으로 삼을지. 정식 버전이 기본일 때 시험판이나 더 낮은 버전으로 바꾸지 않는다 */
export function shouldReplace(current: string | null, next: string): boolean {
  if (current === null) return true;
  if (isPrerelease(current) !== isPrerelease(next)) return isPrerelease(current);
  return (compareVersions(next, current) ?? 1) >= 0;
}

/** 종류. rank 가 높을수록 대표 다운로드로 먼저 고른다 */
export function fileKind(filename: string): { label: string; rank: number } {
  const name = filename.toLowerCase();
  const ext = /\.[a-z0-9]+$/.exec(name)?.[0] ?? "";
  if (/(^|[^a-z])(source|src|code)([^a-z]|$)/.test(name) && [".zip", ".7z"].includes(ext)) return { label: "소스 코드", rank: 10 };
  if ([".msi", ".msix"].includes(ext) || (ext === ".exe" && /setup|install/.test(name))) return { label: "Windows 설치 파일", rank: 100 };
  if (ext === ".apk") return { label: "Android 앱", rank: 95 };
  if (/portable|무설치/.test(name) && [".exe", ".zip", ".7z"].includes(ext)) return { label: "무설치판", rank: 80 };
  if (ext === ".exe") return { label: "Windows 실행 파일", rank: 90 };
  if (ext === ".pdf") return { label: "설명서", rank: 5 };
  return { label: "압축 파일", rank: 30 };
}

/** 관리자가 고른 파일, 없으면 종류로 정한 파일이 맨 앞에 오게 한다 */
export function primaryFirst<T extends { filename: string; is_primary: boolean }>(files: T[]): T[] {
  return [...files].sort((a, b) => Number(b.is_primary) - Number(a.is_primary) || fileKind(b.filename).rank - fileKind(a.filename).rank || a.filename.localeCompare(b.filename));
}
