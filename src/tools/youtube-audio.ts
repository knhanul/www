import type { Tool } from "./types.ts";

export const youtubeAudio: Tool = {
  slug: "youtube-audio",
  title: "유튜브 음원 추출",
  summary: "유튜브 영상 주소를 붙여 넣으면 소리만 뽑아 MP3나 M4A로 내려받습니다. 제목과 표지 그림도 함께 넣습니다.",
  from: "유튜브 주소",
  to: "MP3, M4A",
  icon: "M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
  accept: [],
  perm: "release",
  link: { label: "유튜브 영상 주소", placeholder: "https://www.youtube.com/watch?v=…", hint: "여러 개는 한 줄에 하나씩, 한 번에 10개까지 넣을 수 있습니다.", action: "음원 추출하기", privacy: "서버에서 음원을 만들고, 이 화면으로 보낸 뒤 서버에서 자동으로 지웁니다. 화면을 닫으면 작업도 멈춥니다." },
  options: [
    { type: "choice", name: "format", label: "형식", choices: [["mp3", "MP3"], ["m4a", "M4A"]], hint: "MP3는 어디서나 열립니다. M4A는 유튜브의 원래 음원을 다시 압축하지 않아 손실이 가장 적습니다." },
    { type: "choice", name: "quality", label: "MP3 음질", choices: [["192", "192kbps"], ["320", "320kbps"], ["128", "128kbps"]], hint: "유튜브의 원래 음원은 대개 128~160kbps라 320으로 올려도 파일만 커집니다.", when: { name: "format", value: "mp3" } },
  ],
  notes: [
    "직접 올린 영상이나 저작권자가 허락한 영상에만 쓰세요. 유튜브 약관은 허락 없는 내려받기를 금지합니다.",
    "2시간이 넘는 영상, 생방송, 비공개 영상, 나이 확인이 필요한 영상은 추출할 수 없습니다.",
    "재생목록 주소를 넣으면 그 안에서 지금 보고 있는 영상 하나만 추출합니다.",
  ],
};
