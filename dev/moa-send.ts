// 예시 메모를 포탈에 보낸다. 실제 누니 모아 대신 쓰는 테스트 발신기다.
//   MOA_KEY=관리 화면에서 만든 연결 키 npm run moa:send
//   MOA_KEY=... npm run moa:send -- http://192.168.0.10:8090
import crypto from "node:crypto";
import { moaSender } from "./moa-sender.ts";
import { sampleMemo } from "./sample-memo.ts";

const portal = process.argv[2] ?? "http://127.0.0.1:8090";
if (!process.env.MOA_KEY) throw new Error("MOA_KEY 에 연결 키를 넣어 주세요. 포탈의 관리 > 모아 연결에서 만듭니다");
const memo = await sampleMemo();
const receipt = await moaSender(portal, process.env.MOA_KEY).publish(memo, crypto.randomUUID(), { tags: ["날씨"], cover: memo.files[0]!.id });
console.log(receipt.ready ? "초안을 만들었습니다." : "받지 못한 파일이 있습니다.", receipt.editUrl);
