// 개발·테스트용 MeTube. 실제 MeTube 가 답하는 모양 그대로 답하고, 유튜브에 접속하지 않고 짧은 신호음을 돌려준다.
import http from "node:http";
import type { AddressInfo } from "node:net";

interface Item {
  id: string; title: string; url: string; custom_name_prefix: string; format: string; quality: string;
  status: string; msg: string | null; percent: number | null; duration: number | null; live_status: string | null; filename?: string | null;
}
/** 1초짜리 WAV. 확장자는 달라도 화면과 받기를 확인하는 데는 충분하다 */
export function tone(): Buffer {
  const rate = 8000;
  const b = Buffer.alloc(44 + rate * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + rate * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(rate * 2, 40);
  for (let i = 0; i < rate; i++) b.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / rate)), 44 + i * 2);
  return b;
}

export async function startFakeMetube(o: { stepMs?: number } = {}) {
  const queue = new Map<string, Item>();
  const done = new Map<string, Item>();
  const files = new Map<string, Buffer>();
  const fake = {
    origin: "",
    queue, done, files,
    adds: [] as Record<string, unknown>[],
    /** 영상 번호별로 결과를 바꾼다 */
    videos: {} as Record<string, Partial<Item> & { addError?: string }>,
    /** 진행을 멈춰 둔다 */
    hold: false,
    close: () => new Promise<void>((r) => (clearInterval(timer), server.closeAllConnections(), server.close(() => r()))),
  };
  // 한 번에 한 단계씩: 대기 → 내려받기 → 변환 → 완료
  const timer = setInterval(() => {
    if (fake.hold) return;
    for (const i of queue.values()) {
      if (i.status === "queued") Object.assign(i, { status: "downloading", percent: 41.6 });
      else if (i.status === "downloading") Object.assign(i, { status: "postprocessing", percent: 100 });
      else {
        const end = fake.videos[i.url.slice(-11)]?.msg;
        if (end) Object.assign(i, { status: "error", msg: end });
        else {
          Object.assign(i, { status: "finished", filename: `${i.id}.${i.format}` });
          files.set(i.filename!, tone());
        }
        queue.delete(i.url);
        done.set(i.url, i);
      }
    }
  }, o.stepMs ?? 20);
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    const send = (v: unknown) => res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end(JSON.stringify(v));
    if (req.url === "/history") return send({ done: [...done.values()], queue: [...queue.values()], pending: [] });
    if (req.url === "/add") {
      fake.adds.push(body);
      const video = String(body.url).slice(-11);
      const { addError, msg: _, ...more } = fake.videos[video] ?? {};
      if (addError) return send({ status: "error", msg: addError });
      if (queue.has(body.url)) return send({ status: "ok", msg: "Already in queue: x" });
      const p = body.custom_name_prefix;
      queue.set(body.url, { url: body.url, custom_name_prefix: p, format: body.format, quality: body.quality, status: "queued", msg: null, percent: null, duration: 213, live_status: "not_live", ...more, id: `${p}.${video}`, title: `${p}.${more.title ?? "봄날의 산책 / 피아노 연주"}` });
      return send({ status: "ok" });
    }
    if (req.url === "/delete") {
      const from = body.where === "queue" ? queue : done;
      for (const id of body.ids) {
        const f = from.get(id)?.filename;
        if (f) files.delete(f);
        from.delete(id);
      }
      return send({ status: "ok" });
    }
    const f = req.url!.startsWith("/audio_download/") && files.get(decodeURIComponent(req.url!.slice(16)));
    if (!f) return res.writeHead(404).end();
    return res.writeHead(200, { "content-length": f.length }).end(f);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  fake.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return fake;
}
