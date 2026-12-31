// 파일 저장: DATA_DIR/{assets,releases,files,tmp}. 임시 폴더에 다 받은 뒤 이름을 바꿔 넣는다.
import crypto from "node:crypto";
import fs from "node:fs";
import { mkdir, open, readFile, rename, rm, statfs } from "node:fs/promises";
import path from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import sharp, { type OutputInfo } from "sharp";

export class UploadError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 422) {
    super(message);
    this.statusCode = statusCode;
  }
}

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

export interface StoredImage {
  width: number;
  height: number;
  size: number;
  sha256: string;
}

export const RELEASE_EXTENSIONS = [".exe", ".msi", ".msix", ".zip", ".7z", ".apk", ".pdf"];
const MAGIC: Record<string, Buffer> = {
  ".exe": Buffer.from("MZ"),
  ".msi": Buffer.from("d0cf11e0a1b11ae1", "hex"),
  ".msix": Buffer.from("PK\x03\x04", "latin1"),
  ".zip": Buffer.from("PK\x03\x04", "latin1"),
  ".apk": Buffer.from("PK\x03\x04", "latin1"),
  ".7z": Buffer.from("377abcaf271c", "hex"),
  ".pdf": Buffer.from("%PDF"),
};

// 글에 붙이는 문서. 실행 파일이 들어갈 수 있는 압축 파일은 다운로드 메뉴의 검토를 거쳐야 하므로 받지 않는다.
const OLE = Buffer.from("d0cf11e0a1b11ae1", "hex");
const ZIP = Buffer.from("PK\x03\x04", "latin1");
const DOCUMENT: Record<string, Buffer | "text"> = {
  ".pdf": Buffer.from("%PDF"),
  ".docx": ZIP, ".xlsx": ZIP, ".pptx": ZIP, ".hwpx": ZIP, ".odt": ZIP, ".ods": ZIP, ".odp": ZIP, ".epub": ZIP,
  ".doc": OLE, ".xls": OLE, ".ppt": OLE, ".hwp": OLE,
  ".txt": "text", ".md": "text", ".csv": "text", ".tsv": "text", ".json": "text", ".srt": "text", ".lrc": "text",
};
export const DOCUMENT_EXTENSIONS = Object.keys(DOCUMENT);
export const MAX_DOCUMENT_BYTES = 30 * 1024 * 1024;
export const isDocumentName = (name: string): boolean => Object.hasOwn(DOCUMENT, path.extname(name).toLowerCase());

export type Storage = ReturnType<typeof createStorage>;

export function createStorage(dataDir: string) {
  const dirs = { assets: path.join(dataDir, "assets"), releases: path.join(dataDir, "releases"), files: path.join(dataDir, "files"), tmp: path.join(dataDir, "tmp") };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });

  const imagePath = (id: string) => path.join(dirs.assets, id.slice(0, 2), `${id}.webp`);
  const ogPath = (id: string) => path.join(dirs.assets, id.slice(0, 2), `${id}.og.jpg`);
  const releasePath = (id: string) => path.join(dirs.releases, id);

  const documentPath = (id: string) => path.join(dirs.files, id);
  const sha256Of = async (file: string): Promise<string | null> => {
    const hash = crypto.createHash("sha256");
    try {
      for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
    } catch {
      return null;
    }
    return hash.digest("hex");
  };

  return {
    documentPath,
    /** 글에 붙이는 문서를 확인하고 저장한다 */
    async saveDocument(id: string, filename: string, data: Buffer): Promise<{ size: number; sha256: string }> {
      const kind = isDocumentName(filename) ? DOCUMENT[path.extname(filename).toLowerCase()]! : null;
      if (!kind) throw new UploadError(`첨부할 수 없는 형식입니다. (${DOCUMENT_EXTENSIONS.join(", ")})`);
      if (!data.length) throw new UploadError("빈 파일입니다.");
      if (data.length > MAX_DOCUMENT_BYTES) throw new UploadError("파일이 너무 큽니다.", 413);
      if (kind === "text" ? data.includes(0) : !data.subarray(0, kind.length).equals(kind)) throw new UploadError("파일 내용이 확장자와 맞지 않습니다.");
      const tmp = path.join(dirs.tmp, `${id}-${crypto.randomUUID()}`);
      try {
        await fs.promises.writeFile(tmp, data);
        await rename(tmp, documentPath(id));
      } catch (e) {
        await rm(tmp, { force: true });
        throw e;
      }
      return { size: data.length, sha256: crypto.createHash("sha256").update(data).digest("hex") };
    },
    removeDocument: (id: string) => rm(documentPath(id), { force: true }),
    /** 저장된 이미지·문서가 처음 받은 그대로인지 */
    imageIntact: async (id: string, sha256: string) => (await sha256Of(imagePath(id))) === sha256,
    documentIntact: async (id: string, sha256: string) => (await sha256Of(documentPath(id))) === sha256,

    imagePath,
    ogPath,
    releasePath,

    /** 이미지를 다시 인코딩해 저장한다. 위치 정보 같은 메타데이터는 남지 않는다. */
    async saveImage(id: string, input: Buffer): Promise<StoredImage> {
      let out: { data: Buffer; info: OutputInfo };
      let og: Buffer;
      try {
        const meta = await sharp(input).metadata();
        if (!["jpeg", "png", "webp", "gif", "heif"].includes(String(meta.format))) throw new Error("format");
        out = await sharp(input, { limitInputPixels: 60_000_000, animated: meta.format === "gif" })
          .rotate()
          .resize({ width: 1920, withoutEnlargement: true })
          .webp({ quality: 84 })
          .toBuffer({ resolveWithObject: true });
        og = await sharp(out.data).resize(1200, 630, { fit: "cover" }).flatten({ background: "#ffffff" }).jpeg({ quality: 82 }).toBuffer();
      } catch {
        throw new UploadError("이미지로 읽을 수 없는 파일입니다. JPG, PNG, WebP, GIF 를 올려 주세요.");
      }
      await mkdir(path.dirname(imagePath(id)), { recursive: true });
      await fs.promises.writeFile(ogPath(id), og);
      await fs.promises.writeFile(imagePath(id), out.data);
      return {
        width: out.info.width,
        height: out.info.pageHeight ?? out.info.height,
        size: out.data.length,
        sha256: crypto.createHash("sha256").update(out.data).digest("hex"),
      };
    },
    readImage: (id: string, og = false) => readFile(og ? ogPath(id) : imagePath(id)),
    removeImage: async (id: string) => {
      await Promise.all([rm(imagePath(id), { force: true }), rm(ogPath(id), { force: true })]);
    },

    /** 파일을 둘 디스크에 남은 바이트 */
    async freeBytes(): Promise<number> {
      const d = await statfs(dirs.releases);
      return d.bavail * d.bsize;
    },
    /** 배포 파일을 스트림으로 받아 형식·검증값을 확인하고 저장한다. */
    async saveRelease(id: string, filename: string, input: Readable, expectedSha256 = "") {
      const magic = MAGIC[path.extname(filename).toLowerCase()];
      if (!magic) throw new UploadError(`지원하지 않는 형식입니다. (${RELEASE_EXTENSIONS.join(", ")})`);
      const tmp = path.join(dirs.tmp, id);
      const hash = crypto.createHash("sha256");
      let size = 0;
      const meter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          size += chunk.length;
          hash.update(chunk);
          cb(null, chunk);
        },
      });
      try {
        await pipeline(input, meter, fs.createWriteStream(tmp, { flags: "wx" }));
        const head = Buffer.alloc(magic.length);
        const f = await open(tmp);
        try {
          await f.read(head, 0, head.length, 0);
        } finally {
          await f.close();
        }
        if (!head.equals(magic)) throw new UploadError("파일 내용이 확장자와 맞지 않습니다.");
        const sha256 = hash.digest("hex");
        if (expectedSha256 && expectedSha256.toLowerCase() !== sha256) throw new UploadError("SHA-256 검증값이 다릅니다. 파일이 손상되었거나 다른 파일입니다.");
        await rename(tmp, releasePath(id));
        return { size, sha256 };
      } catch (e) {
        await rm(tmp, { force: true });
        throw e;
      }
    },
    /** 저장된 배포 파일이 등록할 때와 같은지 다시 계산한다. */
    async verifyRelease(id: string, size: number, sha256: string): Promise<boolean> {
      const hash = crypto.createHash("sha256");
      let n = 0;
      try {
        for await (const chunk of fs.createReadStream(releasePath(id))) {
          n += (chunk as Buffer).length;
          hash.update(chunk as Buffer);
        }
      } catch {
        return false;
      }
      return n === size && hash.digest("hex") === sha256;
    },
    removeRelease: (id: string) => rm(releasePath(id), { force: true }),
  };
}
