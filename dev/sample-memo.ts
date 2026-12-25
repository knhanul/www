// 화면과 흐름을 확인하는 예시 메모. 이미지 2장과 첨부 1개가 있다.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { Memo, MemoFile } from "./moa-sender.ts";

const samples = path.join(import.meta.dirname, "samples");

export async function sampleMemo(title = "주말에 정리한 날씨 기록"): Promise<Memo> {
  const image = async (file: string, filename: string): Promise<MemoFile> => ({
    id: crypto.randomUUID(), filename, mime: "image/jpeg", data: await sharp(fs.readFileSync(path.join(samples, file))).jpeg().toBuffer(),
  });
  const files = [
    await image("weather-gaps.webp", "비어 있는 구간.jpg"),
    await image("weather-dashboard.webp", "관측 화면.jpg"),
    { id: crypto.randomUUID(), filename: "관측 메모.txt", mime: "text/plain", data: Buffer.from("화면을 확인하려고 넣은 예시 파일입니다.\n") },
  ];
  const img = (f: MemoFile, alt: string) => `<img data-attachment-id="${f.id}" alt="${alt}">`;
  return {
    title,
    contentHtml: `<p>${title}</p><p>누니 모아에서 쓴 메모를 포탈로 옮긴 <strong>예시 글</strong>입니다.</p><h2>비어 있는 구간</h2>${img(files[0]!, "관측이 비어 있는 구간을 표시한 화면")}<ul><li><p>관측하지 못한 날은 빈 채로 둡니다.</p></li><li><p>0으로 채우지 않습니다.</p></li></ul><h2>관측 화면</h2>${img(files[1]!, "날씨 관측값을 보여 주는 화면")}<p><span data-type="hashtag" data-tag-path="개인/기록">#개인/기록</span></p>`,
    files,
  };
}
