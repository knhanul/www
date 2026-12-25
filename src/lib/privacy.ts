// 공개하면 안 되는 주소와 개인 폴더 이름을 찾는다. 막지는 않고, 공개하기 전에 작성자에게 알린다.
import { linksOf, plainText } from "./markdown.ts";

export type LinkRisk = "memo" | "internal" | "signed";

const MEMO_HOST = "moa.nuni.co.kr";
const SIGNED = /^(x-amz-signature|x-goog-signature|signature|sig|token|access_token|auth|key-pair-id|expires|se)$/i;

function isInternalHost(h: string): boolean {
  if (h.startsWith("[")) return /^\[(::1?\]|f[cd]|fe80|::ffff:)/i.test(h);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(h);
  return !h.includes(".") || /\.(local|internal|lan|home|localhost)$/.test(h);
}

export function linkRisk(href: string): LinkRisk | null {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (host === MEMO_HOST) return "memo";
  if (isInternalHost(host)) return "internal";
  return u.username || u.password || [...u.searchParams.keys()].some((k) => SIGNED.test(k)) ? "signed" : null;
}

const LABEL: Record<LinkRisk, string> = {
  memo: "나만 볼 수 있는 누니 모아 주소",
  internal: "내부망 주소",
  signed: "비밀값이 들어 있거나 곧 만료될 수 있는 주소",
};

/** 회원 글에 적힌 연락처. 본인이나 남의 개인정보일 수 있어 검토자에게 알린다 */
export function contactRisks(text: string): string[] {
  const found = (label: string, re: RegExp) => [...new Set([...text.matchAll(re)].map((m) => `${label}: ${m[0]}`))];
  return [...found("전화번호로 보이는 글", /(?<!\d)0\d{1,2}[-. ]?\d{3,4}[-. ]?\d{4}(?!\d)/g), ...found("이메일 주소로 보이는 글", /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g), ...found("주민등록번호로 보이는 글", /(?<!\d)\d{6}-[1-8]\d{6}(?!\d)/g)];
}

/** 공개 전에 확인할 것. 없으면 빈 배열 */
export function publicRisks(post: { title: string; summary: string; body: string; tags: string[] }): string[] {
  const out: string[] = [];
  for (const href of linksOf(post.body)) {
    const r = linkRisk(href);
    if (r) out.push(`${LABEL[r]}: ${href.length > 90 ? `${href.slice(0, 90)}…` : href}`);
  }
  const text = `${post.title}\n${post.summary}\n${plainText(post.body)}`;
  const folders = [...text.matchAll(/(?:^|[\s([{"'])(#[\p{L}\p{N}_+-]+(?:\/[\p{L}\p{N}_+-]+)+)/gu)].map((m) => m[1]!);
  folders.push(...post.tags.filter((t) => t.includes("/")).map((t) => `#${t}`));
  for (const f of folders) out.push(`개인 폴더 이름으로 보이는 태그: ${f}`);
  return [...new Set(out)];
}
