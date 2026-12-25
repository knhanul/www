// 누니 모아 메모(HTML)를 포탈 본문(마크다운)으로 옮긴다. 꾸밈(색, 크기, 밑줄)은 버리고 글과 구조만 남긴다.
import TurndownService from "turndown";
import { excerpt } from "./markdown.ts";
import { linkRisk } from "./privacy.ts";

// 서버에는 DOM 타입이 없으므로 쓰는 것만 적는다
interface Element {
  nodeName: string;
  childNodes: ArrayLike<unknown>;
  getAttribute(name: string): string | null;
}

export interface Converted {
  body: string;
  /** 본문에 나온 이미지의 ref. 나온 순서대로 */
  images: string[];
  notes: string[];
}

const refOf = (el: Element) => el.getAttribute("data-file") || el.getAttribute("data-attachment-id") || "";
const children = (el: Element, tag: string) => (Array.from(el.childNodes) as Element[]).filter((n) => tag.split(",").includes(n.nodeName));

export function memoToMarkdown(html: string, title: string, mediaUrl: (ref: string) => string | undefined): Converted {
  const images: string[] = [];
  let links = 0;
  let tags = 0;
  const td = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-", emDelimiter: "*", hr: "---" });
  // 글자로 적은 &copy; 와 ~~ 가 다른 모양으로 바뀌지 않게 한다
  const escape = td.escape.bind(td);
  td.escape = (s) => escape(s).replace(/&(?=#?\w+;)/g, "\\&").replace(/~~/g, "\\~\\~");

  td.remove(["script", "style"]);
  td.addRule("hashtag", {
    filter: (n) => n.nodeName === "SPAN" && n.getAttribute("data-type") === "hashtag",
    replacement: () => (tags++, ""),
  });
  td.addRule("strike", { filter: (n) => ["S", "DEL", "STRIKE"].includes(n.nodeName), replacement: (c) => (c.trim() ? `~~${c}~~` : c) });
  td.addRule("image", {
    filter: "img",
    replacement: (_c, n) => {
      const el = n as Element;
      const ref = refOf(el);
      const url = ref && mediaUrl(ref);
      if (ref) images.push(ref);
      return url ? `![${(el.getAttribute("alt") ?? "").replace(/\s+/g, " ").replace(/[[\]\\]/g, "")}](${url})` : "";
    },
  });
  td.addRule("privateLink", {
    filter: (n) => n.nodeName === "A" && ["memo", "internal"].includes(linkRisk(n.getAttribute("href") ?? "") ?? ""),
    replacement: (c) => {
      links++;
      return /^\s*(https?:|www\.)/i.test(c) ? "" : c;
    },
  });
  td.addRule("otherLink", { filter: (n) => n.nodeName === "A" && !/^(https?:|mailto:)/i.test(n.getAttribute("href") ?? ""), replacement: (c) => c });
  td.addRule("item", {
    filter: "li",
    replacement: (c, n) => {
      const el = n as unknown as Element & { parentNode: Element };
      const mark = el.parentNode.nodeName === "OL" ? `${(Number(el.parentNode.getAttribute("start")) || 1) + children(el.parentNode, "LI").indexOf(el)}. ` : "- ";
      const text = c.trim();
      // 문단 사이 빈 줄을 없애 목록을 촘촘하게 둔다. 코드는 건드리지 않는다
      return `${mark}${(text.includes("```") ? text : text.replace(/\n\s*\n/g, "\n")).replace(/\n(?=.)/g, `\n${" ".repeat(mark.length)}`)}\n`;
    },
  });
  td.addRule("task", {
    filter: (n) => n.nodeName === "LI" && n.hasAttribute("data-checked"),
    replacement: (c, n) => `- ${(n as Element).getAttribute("data-checked") === "true" ? "☑" : "☐"} ${c.trim().replace(/\n+/g, "\n").replace(/\n/g, "\n  ")}\n`,
  });
  td.addRule("checkbox", { filter: "input", replacement: () => "" });
  // 칸 안의 줄바꿈과 합친 칸은 마크다운 표에 없으므로 한 줄로 펴고 빈칸으로 채운다
  td.addRule("cell", {
    filter: ["th", "td"],
    replacement: (c, n) => ` ${c.trim().replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|")} |${"  |".repeat(Math.min(Math.max(Number((n as Element).getAttribute("colspan")) || 1, 1), 20) - 1)}`,
  });
  td.addRule("row", { filter: "tr", replacement: (c) => `|${c}\n` });
  td.addRule("section", { filter: ["thead", "tbody", "tfoot"], replacement: (c) => c });
  td.addRule("table", {
    filter: "table",
    replacement: (c, n) => {
      const lines = c.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("|"));
      if (!lines.length) return "";
      const count = (l: string) => l.replace(/\\\|/g, "").split("|").length - 2;
      const width = Math.max(...lines.map(count));
      const full = lines.map((l) => l + "  |".repeat(width - count(l)));
      const first = children(n as Element, "THEAD,TBODY,TR").flatMap((s) => (s.nodeName === "TR" ? [s] : children(s, "TR")))[0];
      // 제목 줄이 없는 표에는 빈 제목 줄을 둔다
      if (!first || !children(first, "TH").length) full.unshift(`|${"  |".repeat(width)}`);
      full.splice(1, 0, `|${" --- |".repeat(width)}`);
      return `\n\n${full.join("\n")}\n\n`;
    },
  });

  let body = td.turndown(html).replace(/\n{3,}/g, "\n\n").trim();
  // 제목을 따로 적지 않은 메모는 첫 줄이 제목이다. 같은 말을 두 번 보여 주지 않는다
  const [first = "", ...rest] = body.split("\n\n");
  if (!first.includes("![") && excerpt(first, 200) === title.trim()) body = rest.join("\n\n");
  const notes: string[] = [];
  if (tags) notes.push(`본문의 해시태그 ${tags}개를 뺐습니다.`);
  if (links) notes.push(`다른 사람이 열 수 없는 주소 ${links}개의 링크를 뺐습니다.`);
  return { body, images: [...new Set(images)], notes };
}
