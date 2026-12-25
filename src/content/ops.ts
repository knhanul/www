// 관리 링크와 프로젝트. 전체 관리자만 보는 내부 기록이며 공개 화면에서는 읽지 않는다.
import { httpsUrl } from "../lib/text.ts";

const PRIVATE_HOST = /^(localhost|127(\.\d+){3}|10(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2})$/;
const SECRET_NAME = /(^|[._-])(access_?token|id_?token|refresh_?token|token|api_?key|key|secret|client_?secret|password|passwd|pwd|pw|auth|sig|signature|credentials?|session(_?id)?|sid|code)$/i;
// 이름과 상관없이 모양으로 알아보는 값: GitHub·OpenAI·Google·Slack·텔레그램 키, JWT, 웹훅 주소
const SECRET_SHAPE = /gh[pousr]_\w{20,}|github_pat_\w{20,}|\b(?:sk|xai)-[\w-]{16,}|AIza[\w-]{30,}|xox[abprs]-[\w-]{10,}|eyJ[\w-]{10,}\.[\w-]{10,}|\/bot\d{6,}:[\w-]{20,}|hooks\.slack\.com\/services\/|\/api\/webhooks\/\d+\//;

/** 글 속에 섞인 키를 가린다 */
export const redact = (s: string): string => s.replace(new RegExp(SECRET_SHAPE, "g"), "[가림]");

/** 주소에 비밀값으로 보이는 것이 있으면 그 자리의 이름을 돌려준다 */
export function secretIn(url: string): string | null {
  const u = new URL(url);
  let whole = u.href;
  try {
    whole = decodeURIComponent(whole);
  } catch {}
  if (SECRET_SHAPE.test(whole)) return "키나 웹훅 주소";
  for (const part of [u.search, u.hash.replace(/^#[^?=&]*\?/, "").replace(/^#/, "")]) {
    for (const [k, v] of new URLSearchParams(part)) if (v && (SECRET_NAME.test(k) || /^[0-9a-f]{32,}$/i.test(v))) return k;
  }
  return null;
}

/** https 주소, 또는 집·회사 안에서만 열리는 http 주소. 비밀값이 든 주소는 받지 않는다 */
export function adminUrl(s: string): { url: string } | { error: string } {
  let url = httpsUrl(s);
  if (!url && URL.canParse(s)) {
    const u = new URL(s);
    if (u.username || u.password) return { error: "주소에 아이디나 비밀번호를 넣을 수 없습니다." };
    if (u.protocol === "http:" && PRIVATE_HOST.test(u.hostname)) url = u.href;
  }
  if (!url) return { error: "https:// 로 시작하는 주소여야 합니다. http 는 192.168.0.1 같은 내부 주소만 받습니다." };
  const secret = secretIn(url);
  return secret ? { error: `주소에 비밀값으로 보이는 부분(${secret})이 있습니다. 그 부분을 빼고 넣어 주세요.` } : { url };
}

export interface LinkInput {
  category: string;
  title: string;
  url: string;
  note: string;
}
/** 한 줄에 하나씩 ‘분류 | 이름 | 주소 | 설명’. 하나라도 틀리면 어느 줄인지 알려 준다 */
export function parseLinks(text: string): { links: LinkInput[]; errors: string[] } {
  const links: LinkInput[] = [];
  const errors: string[] = [];
  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    const [category = "", title = "", address = "", ...note] = line.split("|").map((v) => v.trim());
    const at = adminUrl(address);
    if (!title) errors.push(`${i + 1}번째 줄: 이름이 없습니다.`);
    else if ("error" in at) errors.push(`${i + 1}번째 줄: ${at.error}`);
    else links.push({ category: category.slice(0, 30), title: title.slice(0, 80), url: at.url, note: note.join(" | ").slice(0, 200) });
  });
  return { links, errors };
}

/** 40자 커밋은 앞 7자만 */
export const shortVersion = (v: string) => (/^[0-9a-f]{40}$/.test(v) ? v.slice(0, 7) : v);
/** GitHub 저장소 주소면 이슈, PR, 커밋 주소를 만들 수 있다 */
export const githubRepo = (url: string): string | null => /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+?(?=\.git\/?$|\/?$)/.exec(url)?.[0] ?? null;
