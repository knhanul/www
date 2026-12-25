// 누니 저장소(repo.nuni.co.kr)의 프로그램 목록과 설치 파일을 읽어 온다. 약속은 docs/repo-import.md
// 방문자는 저장소에 접속하지 않는다. 고른 파일을 포탈에 복사해 두고 포탈이 내보낸다.
import path from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { RELEASE_EXTENSIONS } from "../lib/storage.ts";
import { isDate, kst } from "../lib/text.ts";

export interface RepoFile {
  id: number;
  name: string;
  size: number;
  sha256: string;
  primary: boolean;
  /** 설치 파일로 올릴 수 있는 형식인지 */
  supported: boolean;
}
export interface RepoRelease {
  id: number;
  version: string;
  notes: string;
  latest: boolean;
  prerelease: boolean;
  /** 저장소에 올린 날(한국 시간) */
  day: string;
  files: RepoFile[];
}
export interface RepoProgram {
  id: number;
  name: string;
  slug: string;
  description: string;
  platforms: string[];
  releases: RepoRelease[];
}

export class RepoError extends Error {}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.replaceAll("\0", "").trim().slice(0, max) : "");
const array = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const isId = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
/** 포탈이 받는 글자만 남긴다 */
const safeName = (s: string) => s.normalize("NFC").replace(/[^\p{L}\p{N} ._+()-]/gu, "_").replace(/^[^\p{L}\p{N}]+/u, "");

/** 응답에서 확인한 값만 꺼낸다. 검증값이 없는 파일과 버전 이름이 없는 릴리스는 뺀다 */
export function readPrograms(body: any): RepoProgram[] {
  if (!Array.isArray(body?.programs)) throw new RepoError("저장소의 응답을 읽을 수 없습니다.");
  return array(body.programs).filter((p) => isId(p?.id) && text(p.name, 60)).map((p) => ({
    id: p.id,
    name: text(p.name, 60),
    slug: text(p.slug, 60),
    description: text(p.description, 20_000),
    platforms: array(p.platforms).map((x) => text(x, 30)).filter(Boolean),
    releases: array(p.releases).flatMap((r): RepoRelease[] => {
      const made = new Date(String(r?.created_at));
      const day = Number.isNaN(made.getTime()) ? "" : kst(made).slice(0, 10);
      if (!isId(r?.id) || !text(r.version, 40) || !isDate(day)) return [];
      const files = array(r.files).flatMap((f): RepoFile[] => {
        const name = safeName(text(f?.name, 150));
        if (!isId(f?.id) || !name || !Number.isSafeInteger(f.size) || f.size < 0 || !/^[0-9a-f]{64}$/i.test(String(f.sha256))) return [];
        return [{ id: f.id, name, size: f.size, sha256: String(f.sha256).toLowerCase(), primary: f.primary === true, supported: RELEASE_EXTENSIONS.includes(path.extname(name).toLowerCase()) }];
      });
      return [{ id: r.id, version: text(r.version, 40), notes: text(r.notes, 20_000), latest: r.latest === true, prerelease: r.prerelease === true, day, files }];
    }),
  }));
}

export type RepoSource = ReturnType<typeof createRepo>;

export function createRepo(cfg: { url: string; key: string } | null) {
  async function get(p: string, accept: string, timeout: number): Promise<Response> {
    if (!cfg) throw new RepoError("저장소 연결 키가 설정되지 않았습니다.");
    let res: Response;
    try {
      res = await fetch(cfg.url + p, { headers: { accept, authorization: `Bearer ${cfg.key}` }, redirect: "error", signal: AbortSignal.timeout(timeout) });
    } catch {
      throw new RepoError("저장소에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.");
    }
    if (res.ok) return res;
    await res.body?.cancel();
    if (res.status === 403) throw new RepoError("저장소가 연결 키를 받아들이지 않았습니다. 두 서버의 키가 같은지 확인해 주세요.");
    if (res.status === 404) throw new RepoError("저장소에서 찾지 못했습니다. 저장소가 포탈 연결을 지원하는 버전인지, 키가 설정되었는지 확인해 주세요.");
    throw new RepoError(`저장소가 오류로 답했습니다. (HTTP ${res.status})`);
  }
  return {
    enabled: cfg !== null,
    async programs(): Promise<RepoProgram[]> {
      const res = await get("/api/portal/programs", "application/json", 15_000);
      const body = await res.json().catch(() => {
        throw new RepoError("저장소의 응답을 읽을 수 없습니다.");
      });
      return readPrograms(body);
    },
    /** 저장소가 NAS 에서 파일을 다 읽은 뒤 보내므로 오래 기다린다 */
    async file(id: number): Promise<Readable> {
      const res = await get(`/api/portal/files/${id}`, "application/octet-stream", 15 * 60_000);
      if (!res.body) throw new RepoError("저장소가 빈 파일을 보냈습니다.");
      return Readable.fromWeb(res.body as ReadableStream);
    },
  };
}
