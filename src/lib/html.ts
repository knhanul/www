// 이스케이프하는 태그드 템플릿: html`<p>${value}</p>`. raw() 로 감싼 값만 그대로 들어간다. (nuni-id 와 같은 방식)
export class Raw {
  readonly s: string;
  constructor(s: string) {
    this.s = s;
  }
  toString() {
    return this.s;
  }
}
export type Html = Raw;
export const raw = (s: string): Html => new Raw(s);
export const esc = (s: unknown): string =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function render(v: unknown): string {
  if (v == null || v === false || v === true) return "";
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join("");
  return esc(v);
}
export function html(strings: TemplateStringsArray, ...vals: unknown[]): Html {
  let out = strings[0]!;
  vals.forEach((v, i) => (out += render(v) + strings[i + 1]));
  return new Raw(out);
}
