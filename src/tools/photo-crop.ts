import type { Tool } from "./types.ts";

export const photoCrop: Tool = {
  slug: "photo-crop",
  title: "스캔에서 사진만 잘라내기",
  summary: "복합기로 스캔한 용지에서 사진을 찾아 여백을 없애고, 비뚤어진 사진은 바로 세웁니다. 여러 스캔을 한꺼번에 처리합니다.",
  from: "PDF·JPG·PNG",
  to: "JPG, PNG",
  icon: "M7 2v15h15M2 7h15v15M7 14l3-3 3.5 3.5",
  accept: [".pdf", ".jpg", ".jpeg", ".png"],
  options: [
    { type: "choice", name: "count", label: "스캔 한 장에 담긴 사진", choices: [["auto", "자동으로 찾기"], ["one", "한 장뿐"]], hint: "사진 한 장이 여러 조각으로 나뉘면 ‘한 장뿐’을 고르세요." },
    { type: "choice", name: "frame", label: "인화지의 흰 테두리", choices: [["cut", "없애기"], ["keep", "남기기"]] },
    { type: "choice", name: "format", label: "저장 형식", choices: [["jpg", "JPG"], ["png", "PNG"]], hint: "사진은 JPG가 알맞습니다. PNG는 화질 손실이 없지만 파일이 큽니다." },
  ],
  notes: [
    "한 장에 여러 사진을 올려 스캔해도 하나씩 나눕니다. 사진 사이를 1cm쯤 띄우면 더 정확합니다.",
    "흐린 하늘처럼 사진 가장자리가 스캔 바탕과 거의 같은 흰색이면 그 부분이 잘릴 수 있습니다. 어두운 종이를 덮고 스캔하면 잘 구분됩니다.",
    "기울기만 바로잡습니다. 옆으로 눕거나 거꾸로 놓인 사진은 그 방향 그대로 나옵니다.",
  ],
};
