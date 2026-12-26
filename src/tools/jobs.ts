// 서버를 거치는 도구의 작업. 파일은 작업마다 만든 임시 폴더에만 두고, 결과를 보내기 전에 폴더를 지운다.
import fs from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ToolError, type OptionValues, type Tool, type ToolResult } from "./types.ts";

export const MAX_TOOL_BYTES = 20 * 1024 * 1024;
const MAX_JOBS = 3;

export type ToolJobs = ReturnType<typeof createToolJobs>;

export function createToolJobs(port: number, timeoutMs = 60_000) {
  const root = path.join(os.tmpdir(), `nuni-tools-${port}`);
  // 작업 중에 서버가 꺼졌다면 남은 파일을 다시 켤 때 지운다
  fs.rmSync(root, { recursive: true, force: true });
  let busy = 0;

  return {
    root,
    timeoutMs,
    /** 자리를 하나 잡고, 돌려줄 함수를 준다. 본문을 받기 전에 부른다 */
    enter(): () => void {
      if (busy >= MAX_JOBS) throw new ToolError("다른 파일을 처리하고 있습니다. 잠시 후 다시 시도해 주세요.", 503);
      busy++;
      let left = false;
      return () => {
        if (!left) busy--;
        left = true;
      };
    },
    async run(tool: Tool, ext: string, data: Buffer, options: OptionValues): Promise<ToolResult> {
      await fs.promises.mkdir(root, { recursive: true, mode: 0o700 });
      const dir = await mkdtemp(path.join(root, "job-"));
      const signal = AbortSignal.timeout(timeoutMs);
      const clear = () => rm(dir, { recursive: true, force: true });
      let work: Promise<ToolResult> | undefined;
      try {
        const input = path.join(dir, `input${ext}`);
        await writeFile(input, data, { mode: 0o600 });
        work = tool.server!.run({ dir, input, options, signal });
        const late = new Promise<never>((_, fail) => signal.addEventListener("abort", () => fail(new ToolError("처리 시간이 너무 오래 걸려 멈췄습니다. 더 작은 파일로 시도해 주세요.", 422)), { once: true }));
        return await Promise.race([work, late]);
      } finally {
        await clear();
        // 멈추라는 신호를 늦게 들은 도구가 그사이 만든 파일도 지운다
        if (signal.aborted) void work?.catch(() => {}).then(clear).catch(() => {});
      }
    },
  };
}
