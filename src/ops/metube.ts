// 서버 안의 MeTube(yt-dlp)에 음원 추출을 맡긴다. 이 MeTube 는 포탈만 쓰고 밖에서 열리지 않는다.
// 결과는 보내자마자 지우고, 화면을 닫아 아무도 찾지 않는 작업도 멈추고 지운다. 설명은 docs/tools.md
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { ToolError } from "../tools/types.ts";

export const MAX_SECONDS = 2 * 3600;
const MAX_JOBS = 3;
const ACTIVE = new Set(["pending", "queued", "preparing", "downloading", "postprocessing"]);

/** MeTube 의 /history 에서 쓰는 값만 */
interface Info {
  title: string;
  url: string;
  custom_name_prefix: string;
  status: string;
  msg: string | null;
  percent: number | null;
  duration: number | null;
  live_status: string | null;
  filename?: string | null;
}
type History = Record<"queue" | "pending" | "done", Info[]>;

interface Job {
  id: string;
  user: string;
  url: string;
  startedAt: number;
  seenAt: number;
  /** MeTube 가 접수를 끝냈는지. 영상 정보를 읽느라 몇 초 걸린다 */
  added: boolean;
  error: string;
}
export interface JobState {
  state: "waiting" | "working" | "done";
  percent: number | null;
  title: string;
}

/** 붙여 넣은 글에서 영상 번호만 꺼낸다. MeTube 에는 이 번호로 새로 만든 주소만 보낸다 */
export function youtubeId(text: string): string | null {
  const s = text.trim();
  const url = URL.canParse(s) ? new URL(s) : URL.canParse(`https://${s}`) ? new URL(`https://${s}`) : null;
  if (!url || !/^https?:$/.test(url.protocol)) return null;
  const host = url.hostname.replace(/^(www|m|music)\./, "");
  const id = host === "youtu.be" ? url.pathname.split("/")[1] : host === "youtube.com" ? (url.pathname === "/watch" ? url.searchParams.get("v") : /^\/(?:shorts|live|embed)\/([^/]+)/.exec(url.pathname)?.[1]) : null;
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

/** yt-dlp 의 영어 오류를 화면에 보여 줄 이유로 바꾼다. 원문은 로그에만 남긴다 */
export function reasonOf(msg: string): string {
  const m = msg.replaceAll("’", "'");
  if (/confirm your age|age.restricted/i.test(m)) return "나이 확인이 필요한 영상이라 추출할 수 없습니다.";
  if (/private video/i.test(m)) return "비공개 영상입니다.";
  if (/members.only|join this channel/i.test(m)) return "채널 회원만 볼 수 있는 영상입니다.";
  if (/not a bot|HTTP Error 429|too many requests/i.test(m)) return "유튜브가 이 서버의 요청을 막았습니다. 잠시 뒤에 다시 시도해 주세요. 계속 막히면 서버 설정을 확인해야 합니다.";
  if (/in your country|geo.?restrict/i.test(m)) return "서버가 있는 나라에서는 볼 수 없는 영상입니다.";
  if (/video (is )?(unavailable|not available)|has been removed|no longer available|no video formats/i.test(m)) return "볼 수 없는 영상입니다. 주소가 맞는지, 삭제되지 않았는지 확인해 주세요.";
  if (/max-filesize/i.test(m)) return "음원이 너무 큽니다.";
  return "음원을 추출하지 못했습니다. 잠시 뒤에 다시 시도해 주세요.";
}

export type Metube = ReturnType<typeof createMetube>;

export function createMetube(base: string | null, log: (m: string) => void = () => {}, t = { idle: 5 * 60_000, total: 20 * 60_000, sweep: 15_000 }) {
  const jobs = new Map<string, Job>();

  async function call(path: string, body?: object, timeout = 15_000): Promise<Response> {
    if (!base) throw new ToolError("음원 추출 서버가 아직 연결되지 않았습니다.", 503);
    let res: Response;
    try {
      res = await fetch(`${base}/${path}`, { redirect: "error", signal: AbortSignal.timeout(timeout), ...(body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    } catch (e) {
      log(`metube unreachable: ${(e as Error).message}`);
      throw new ToolError("음원 추출 서버가 응답하지 않습니다. 잠시 뒤에 다시 시도해 주세요.", 503);
    }
    if (!res.ok) {
      log(`metube ${path.split("/")[0]}: ${res.status}`);
      throw new ToolError("음원 추출 서버가 요청을 처리하지 못했습니다.", 502);
    }
    return res;
  }
  const history = async () => (await (await call("history")).json()) as History;
  const remove = async (where: "queue" | "done", ids: string[]) => {
    if (ids.length) await call("delete", { where, ids });
  };
  /** 우리가 모르는 작업은 포탈이 다시 켜지기 전의 것이거나 끝낸 것이다. 파일까지 지운다 */
  async function clear(h: History) {
    const stray = (list: Info[]) => list.filter((i) => !jobs.has(i.custom_name_prefix)).map((i) => i.url);
    await remove("queue", [...stray(h.queue), ...stray(h.pending)]);
    await remove("done", stray(h.done));
  }
  async function drop(job: Job) {
    jobs.delete(job.id);
    await clear(await history());
  }
  async function fail(job: Job, message: string): Promise<never> {
    await drop(job).catch(() => {});
    throw new ToolError(message);
  }

  const timer = setInterval(() => {
    const now = Date.now();
    for (const j of jobs.values()) if (now - j.seenAt > t.idle || now - j.startedAt > t.total + t.idle) void drop(j).catch(() => {});
  }, t.sweep);
  timer.unref();

  function find(id: string, user: string): Job {
    const job = jobs.get(id);
    if (!job || job.user !== user) throw new ToolError("끝났거나 없는 작업입니다. 다시 추출해 주세요.", 404);
    job.seenAt = Date.now();
    return job;
  }

  return {
    ready: Boolean(base),
    async start(user: string, url: string, o: { format: string; quality: string }): Promise<string> {
      if ([...jobs.values()].some((j) => j.url === url)) throw new ToolError("같은 영상을 이미 추출하고 있습니다. 끝난 뒤에 다시 시도해 주세요.", 409);
      if (jobs.size >= MAX_JOBS) throw new ToolError("다른 음원을 추출하고 있습니다. 잠시 뒤에 다시 시도해 주세요.", 503);
      const now = Date.now();
      const job: Job = { id: crypto.randomBytes(12).toString("hex"), user, url, startedAt: now, seenAt: now, added: false, error: "" };
      jobs.set(job.id, job);
      try {
        await clear(await history());
      } catch (e) {
        jobs.delete(job.id);
        throw e;
      }
      // 접수는 영상 정보를 다 읽은 뒤에 끝난다. 화면은 기다리지 않고 진행 상태를 물어본다
      void (async () => {
        try {
          const r = (await (await call("add", { url, download_type: "audio", format: o.format, quality: o.quality, audio_tags: "with_cover", custom_name_prefix: job.id, auto_start: true }, 120_000)).json()) as { status: string; msg?: string };
          if (r.status !== "ok") {
            log(`metube add: ${r.msg}`);
            job.error = reasonOf(r.msg ?? "");
          } else if (r.msg) job.error = "같은 영상의 앞선 작업을 정리하고 있습니다. 잠시 뒤에 다시 시도해 주세요.";
          job.added = true;
        } catch (e) {
          job.error = (e as Error).message;
        }
        // 접수하는 사이 화면이 닫혔으면 바로 멈춘다
        if (!jobs.has(job.id)) await clear(await history()).catch(() => {});
      })();
      return job.id;
    },

    async state(id: string, user: string): Promise<JobState> {
      const job = find(id, user);
      if (job.error) await fail(job, job.error);
      if (Date.now() - job.startedAt > t.total) await fail(job, "시간이 너무 오래 걸려 멈췄습니다.");
      const h = await history();
      const info = [...h.queue, ...h.pending, ...h.done].find((i) => i.custom_name_prefix === id);
      if (!info) {
        if (job.added) await fail(job, "추출하던 작업이 사라졌습니다. 다시 시도해 주세요.");
        return { state: "waiting", percent: null, title: "" };
      }
      // MeTube 는 제목 앞에 작업 번호를 붙인다
      const title = info.title.startsWith(`${id}.`) ? info.title.slice(id.length + 1) : info.title;
      if (info.live_status === "is_live" || info.live_status === "is_upcoming") await fail(job, "생방송이나 공개 전인 영상은 추출할 수 없습니다.");
      if (info.duration && info.duration > MAX_SECONDS) await fail(job, `${MAX_SECONDS / 3600}시간이 넘는 영상은 추출할 수 없습니다.`);
      if (info.status === "finished" && info.filename) return { state: "done", percent: 100, title };
      if (!ACTIVE.has(info.status)) {
        log(`metube ${info.status}: ${(info.msg ?? "").split("\n").at(-1)}`);
        await fail(job, reasonOf(info.msg ?? ""));
      }
      return { state: "working", percent: info.status === "downloading" && info.percent ? Math.floor(info.percent) : null, title };
    },

    /** 결과 파일. 다 보내거나 끊기면 서버에서 지운다 */
    async file(id: string, user: string): Promise<{ stream: Readable; ext: string; size: string | null }> {
      const job = find(id, user);
      const info = (await history()).done.find((i) => i.custom_name_prefix === id);
      if (info?.status !== "finished" || !info.filename) throw new ToolError("아직 끝나지 않은 작업입니다.", 409);
      const res = await call(`audio_download/${info.filename.split("/").map(encodeURIComponent).join("/")}`, undefined, 10 * 60_000);
      const stream = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream);
      // 보내는 동안에는 찾는 사람이 없어도 지우지 않는다
      const alive = setInterval(() => (job.seenAt = Date.now()), t.sweep);
      stream.once("close", () => {
        clearInterval(alive);
        void drop(job).catch(() => {});
      });
      return { stream, ext: /\.(\w+)$/.exec(info.filename)?.[1]?.toLowerCase() ?? "", size: res.headers.get("content-length") };
    },
    /** 화면을 닫은 사람의 작업을 멈춘다 */
    async cancel(id: string, user: string): Promise<void> {
      await drop(find(id, user));
    },
    close: () => clearInterval(timer),
  };
}
