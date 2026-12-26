import type { Tool } from "./types.ts";

export const svgImage: Tool = {
  slug: "svg-image",
  title: "SVG를 PNG·JPG로",
  summary: "SVG 파일을 원하는 크기의 PNG나 JPG 이미지로 바꿉니다. 여러 개를 한꺼번에 바꿀 수 있습니다.",
  from: "SVG",
  to: "PNG, JPG",
  icon: "M4 4h16v16H4zM4 16l4.5-4.5L13 16l2.5-2.5L20 18M15.5 8.5h.01",
  accept: [".svg"],
  options: [
    { type: "choice", name: "format", label: "형식", choices: [["png", "PNG"], ["jpg", "JPG"]] },
    { type: "choice", name: "size", label: "크기", choices: [["1", "원래 크기"], ["2", "2배"], ["4", "4배"], ["width", "너비 지정"]] },
    { type: "number", name: "width", label: "너비", unit: "px", value: 1024, min: 16, max: 8192, hint: "높이는 비율에 맞춥니다.", when: { name: "size", value: "width" } },
    { type: "choice", name: "background", label: "배경", choices: [["none", "투명"], ["white", "흰색"], ["color", "색 고르기"]], hint: "JPG는 투명한 배경을 담을 수 없어 흰색으로 채웁니다." },
    { type: "color", name: "color", label: "배경색", value: "#f1f3f6", when: { name: "background", value: "color" } },
  ],
  notes: ["글자는 이 기기에 설치된 글꼴로 그립니다. 글꼴이 없으면 모양이 달라질 수 있습니다.", "인터넷 주소로 연결된 그림과 글꼴은 결과에서 빠집니다."],
};
