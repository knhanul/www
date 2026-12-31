import type { Perm } from "../auth/permissions.ts";

// 도구 하나를 설명하는 값. 화면과 옵션 칸은 이 값으로 만든다. 더하고 빼는 방법은 docs/tools.md
export type ToolOption = {
  name: string;
  label: string;
  hint?: string;
  /** 다른 옵션이 이 값일 때만 보여 준다 */
  when?: { name: string; value: string };
} & (
  | { type: "choice"; /** 첫 번째가 기본값 */ choices: [value: string, label: string][] }
  | { type: "number"; value: number; min: number; max: number; unit?: string }
  | { type: "color"; value: string }
);
export type OptionValues = Record<string, string>;

export interface ToolJob {
  /** 이 작업만 쓰는 임시 폴더. 작업이 끝나거나 실패하면 통째로 지운다 */
  dir: string;
  /** 올린 파일. dir 안에 있다 */
  input: string;
  options: OptionValues;
  /** 시간이 지나면 멈춘다. 외부 프로그램을 부를 때 그대로 넘긴다 */
  signal: AbortSignal;
}
export interface ToolResult {
  data: Uint8Array;
  /** 결과의 확장자(점 없이) */
  ext: string;
  type: string;
}

export interface Tool {
  /** 주소 /tools/<slug>. 브라우저 도구는 public/tools/<slug>.js 가 변환한다 */
  slug: string;
  title: string;
  summary: string;
  /** 카드에 보여 줄 입력과 결과 형식 */
  from: string;
  to: string;
  /** 24x24 선 그림 */
  icon: string;
  /** 받는 확장자(소문자, 점 포함) */
  accept: string[];
  options: ToolOption[];
  notes?: string[];
  /** 있으면 이 권한을 가진 사람에게만 보이고 열린다 */
  perm?: Perm;
  /** 파일 대신 주소를 받는 도구. 처리는 public/tools/<slug>.js 가 맡는다 */
  link?: { label: string; placeholder: string; hint: string; action: string; privacy: string };
  /** 브라우저가 못 하는 일만 서버에서 한다. 없으면 파일이 서버로 가지 않는다 */
  server?: { run(job: ToolJob): Promise<ToolResult> };
}

/** 사용자에게 그대로 보여 줄 이유 */
export class ToolError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 422) {
    super(message);
    this.statusCode = statusCode;
  }
}

/** 정의에 있는 옵션만, 정해진 범위에서 받는다 */
export function readOptions(tool: Tool, input: Record<string, unknown>): OptionValues {
  const out: OptionValues = {};
  for (const o of tool.options) {
    const v = input[o.name] ?? (o.type === "choice" ? o.choices[0]![0] : String(o.value));
    const ok =
      typeof v === "string" &&
      (o.type === "choice" ? o.choices.some(([c]) => c === v) : o.type === "number" ? /^\d{1,9}$/.test(v) && Number(v) >= o.min && Number(v) <= o.max : /^#[0-9a-f]{6}$/i.test(v));
    if (!ok) throw new ToolError(`‘${o.label}’ 값을 확인해 주세요.`);
    out[o.name] = v;
  }
  return out;
}
