import type { Tool } from "./types.ts";

export const scoreView: Tool = {
  slug: "score-view",
  title: "악보 파일 보기",
  summary: "MusicXML과 압축 악보를 오선 악보로 그려 쪽마다 이미지로 보여 줍니다. PDF 악보는 쪽마다 이미지로 나눕니다.",
  from: "MusicXML·MXL·PDF",
  to: "PNG",
  icon: "M4 7h16M4 11h16M4 15h16M4 19h16M15 4v9",
  accept: [".musicxml", ".xml", ".mxl", ".pdf"],
  options: [
    {
      type: "choice",
      name: "size",
      label: "악보 크기",
      choices: [["normal", "보통"], ["large", "크게"], ["small", "작게"]],
      hint: "MusicXML과 MXL에만 적용됩니다. PDF는 바꾸지 않습니다.",
    },
  ],
  notes: [
    "MusicXML은 A4 세로 쪽으로 나누어 그립니다. 기호와 글자 위치가 악보 프로그램에서 본 모습과 조금 다를 수 있습니다.",
    "PDF는 파일에 있는 쪽 모양 그대로 이미지로 만듭니다.",
    "소리를 내거나, 조를 바꾸거나, 악보를 고치지는 않습니다.",
  ],
};
