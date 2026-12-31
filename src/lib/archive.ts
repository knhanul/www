// 배포 파일의 원본 보관소. 운영에서는 NAS 폴더를 연결한다. 사람이 찾기 쉽게 <프로그램>/<버전>/<파일 이름> 으로 둔다.
// 방문자에게는 서버의 사본을 내보내므로 보관소가 잠시 끊겨도 공개한 파일은 받을 수 있다.
import crypto from "node:crypto";
import fs from "node:fs";
import { mkdir, rename, rm, stat, rmdir } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

/** 보관소가 끊겼거나 쓴 내용이 원본과 다르다 */
export class ArchiveError extends Error {
  readonly statusCode = 409;
}
export interface Place {
  program: string;
  version: string;
  filename: string;
}
export type Archive = ReturnType<typeof createArchive>;

/** 폴더 이름으로 쓸 수 없는 글자를 바꾼다. Windows 와 SMB 는 끝의 점과 공백을 받지 않는다 */
const part = (s: string) => s.normalize("NFC").replace(/[^\p{L}\p{N} ._+()-]/gu, "_").replace(/^[. ]+|[. ]+$/g, "") || "_";

/** 처리한 바이트를 알린다 */
type Tick = (done: number) => void;

async function copy(from: string, to: string, flags: string, tick: Tick = () => {}): Promise<{ size: number; sha256: string }> {
  const hash = crypto.createHash("sha256");
  let size = 0;
  const meter = new Transform({ transform: (c: Buffer, _e, cb) => ((size += c.length), hash.update(c), tick(size), cb(null, c)) });
  await pipeline(fs.createReadStream(from), meter, fs.createWriteStream(to, { flags, flush: true }));
  return { size, sha256: hash.digest("hex") };
}
async function hashOf(file: string, tick: Tick = () => {}): Promise<{ size: number; sha256: string }> {
  const hash = crypto.createHash("sha256");
  let size = 0;
  for await (const c of fs.createReadStream(file)) (size += (c as Buffer).length), hash.update(c as Buffer), tick(size);
  return { size, sha256: hash.digest("hex") };
}

export function createArchive(root: string | null, log: (m: string) => void = () => {}) {
  const at = (rel: string): string => {
    const p = root && path.resolve(root, rel);
    if (!p || !p.startsWith(path.resolve(root!) + path.sep)) throw new ArchiveError("보관소 경로가 올바르지 않습니다.");
    return p;
  };
  const same = (a: { size: number; sha256: string }, size: number, sha256: string) => a.size === size && a.sha256 === sha256;
  const failed = (e: unknown, text: string) => {
    if (e instanceof ArchiveError) return e;
    log(`release archive: ${(e as Error).message}`);
    return new ArchiveError(text);
  };
  return {
    enabled: root !== null,
    path: at,
    /** 서버에 받은 파일을 보관소에 복사하고 다시 읽어 확인한다. 보관소 안의 상대 경로를 돌려준다 */
    async store(id: string, from: string, place: Place, size: number, sha256: string, step: (stage: "archive" | "check", done: number) => void = () => {}): Promise<string | null> {
      if (!root) return null;
      const dir = path.join(part(place.program), part(place.version));
      const tmp = path.join(at(dir), `.${id}.part`);
      try {
        // 보관소 자체는 만들지 않는다. 연결이 빠졌을 때 서버 디스크에 쓰지 않기 위해서다
        await stat(root);
        await mkdir(at(dir), { recursive: true });
        await copy(from, tmp, "wx", (n) => step("archive", n));
        if (!same(await hashOf(tmp, (n) => step("check", n)), size, sha256)) throw new ArchiveError("NAS 에 저장한 내용이 원본과 다릅니다. 다시 올려 주세요.");
        const { name, ext } = path.parse(part(place.filename));
        let rel = path.join(dir, name + ext);
        if (fs.existsSync(at(rel))) rel = path.join(dir, `${name}~${id.slice(0, 8)}${ext}`);
        await rename(tmp, at(rel));
        return rel;
      } catch (e) {
        await rm(tmp, { force: true }).catch(() => {});
        throw failed(e, "NAS 에 저장하지 못했습니다. 연결을 확인한 뒤 다시 올려 주세요.");
      }
    },
    /** 보관소의 원본을 서버로 다시 가져온다 */
    async fetch(rel: string, to: string, size: number, sha256: string): Promise<void> {
      const tmp = `${to}.part`;
      try {
        if (!same(await copy(at(rel), tmp, "w"), size, sha256)) throw new ArchiveError("NAS 의 원본이 등록할 때와 다릅니다.");
        await rename(tmp, to);
      } catch (e) {
        await rm(tmp, { force: true });
        throw failed(e, "NAS 에서 원본을 읽지 못했습니다. 연결을 확인해 주세요.");
      }
    },
    async intact(rel: string, size: number, sha256: string): Promise<boolean> {
      return hashOf(at(rel)).then((h) => same(h, size, sha256), () => false);
    },
    /** 등록을 지울 때 원본도 지운다. 연결이 끊겨 못 지우면 기록만 남긴다 */
    async remove(rel: string | null): Promise<void> {
      if (!root || !rel) return;
      try {
        await rm(at(rel), { force: true });
        // 비었을 때만 지워진다
        await rmdir(path.dirname(at(rel))).then(() => rmdir(path.dirname(path.dirname(at(rel))))).catch(() => {});
      } catch (e) {
        log(`release archive: could not remove ${rel}: ${(e as Error).message}`);
      }
    },
  };
}
