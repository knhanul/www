// 파일 저장: DATA_DIR/{assets,releases,tmp}. 임시 폴더에 다 받은 뒤 이름을 바꿔 넣는다.
import crypto from "node:crypto";
import fs from "node:fs";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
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

export const RELEASE_EXTENSIONS = [".exe", ".msi", ".msix", ".zip", ".7z", ".apk"];
const MAGIC: Record<string, Buffer> = {
  ".exe": Buffer.from("MZ"),
  ".msi": Buffer.from("d0cf11e0a1b11ae1", "hex"),
  ".msix": Buffer.from("PK\x03\x04", "latin1"),
  ".zip": Buffer.from("PK\x03\x04", "latin1"),
  ".apk": Buffer.from("PK\x03\x04", "latin1"),
  ".7z": Buffer.from("377abcaf271c", "hex"),
};

export type Storage = ReturnType<typeof createStorage>;

export function createStorage(dataDir: string) {
  const dirs = { assets: path.join(dataDir, "assets"), releases: path.join(dataDir, "releases"), tmp: path.join(dataDir, "tmp") };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });

  const imagePath = (id: string) => path.join(dirs.assets, id.slice(0, 2), `${id}.webp`);
  const ogPath = (id: string) => path.join(dirs.assets, id.slice(0, 2), `${id}.og.jpg`);
  const releasePath = (id: string) => path.join(dirs.releases, id);

  return {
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

    /** 배포 파일을 스트림으로 받아 크기·형식·검증값을 확인하고 저장한다. */
    async saveRelease(id: string, filename: string, input: Readable, maxBytes: number, expectedSha256 = "") {
      const magic = MAGIC[path.extname(filename).toLowerCase()];
      if (!magic) throw new UploadError(`지원하지 않는 형식입니다. (${RELEASE_EXTENSIONS.join(", ")})`);
      const tmp = path.join(dirs.tmp, id);
      const hash = crypto.createHash("sha256");
      let size = 0;
      const meter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          size += chunk.length;
          if (size > maxBytes) return cb(new UploadError("파일이 너무 큽니다.", 413));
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
