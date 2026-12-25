// 테스트용 발신기: 누니 모아가 할 일을 그대로 흉내 낸다. 약속은 docs/moa-publish.md
// 메모의 원본은 이 객체 안(모아 쪽)에 있고, 포탈에는 고른 내용과 파일의 복사본만 보낸다.
import crypto from "node:crypto";

export interface MemoFile {
  id: string;
  filename: string;
  mime: string;
  data: Buffer;
}
export interface Memo {
  title: string;
  contentHtml: string;
  files: MemoFile[];
}
export interface Receipt {
  id: string;
  ready: boolean;
  editUrl: string;
  notes: string[];
  files: { ref: string; filename: string; state: string; error?: string }[];
}

export function moaSender(portal: string, connectionKey: string) {
  const headers = { authorization: `Bearer ${connectionKey}` };
  const call = async (method: string, path: string, body?: string | Uint8Array<ArrayBuffer>, type?: string) => {
    const res = await fetch(`${portal}/api/moa${path}`, { method, headers: { ...headers, ...(type ? { "content-type": type } : {}) }, body });
    return { status: res.status, body: (await res.json()) as Receipt & { error?: string; message?: string } };
  };
  const api = {
    call,
    start: (memo: Memo, key: string, o: { tags?: string[]; cover?: string } = {}) =>
      call(
        "POST",
        "/transfers",
        JSON.stringify({
          key, title: memo.title, html: memo.contentHtml, tags: o.tags ?? [], cover: o.cover,
          files: memo.files.map((f) => ({ ref: f.id, filename: f.filename, mime: f.mime, size: f.data.length, sha256: crypto.createHash("sha256").update(f.data).digest("hex") })),
        }),
        "application/json",
      ),
    sendFile: (transferId: string, f: MemoFile, data = f.data) => call("PUT", `/transfers/${transferId}/files/${encodeURIComponent(f.id)}`, new Uint8Array(data), "application/octet-stream"),
    status: (transferId: string) => call("GET", `/transfers/${transferId}`),
    cancel: (transferId: string) => call("DELETE", `/transfers/${transferId}`),
    /** 끝까지 보낸다. 끊겨서 다시 부르면 아직 못 받은 파일만 이어서 보낸다 */
    async publish(memo: Memo, key: string, o: { tags?: string[]; cover?: string } = {}): Promise<Receipt> {
      const started = await api.start(memo, key, o);
      if (started.status >= 300) throw new Error(`${started.body.error}: ${started.body.message}`);
      let receipt: Receipt = started.body;
      for (const f of started.body.files) {
        if (f.state !== "waiting") continue;
        const r = await api.sendFile(started.body.id, memo.files.find((x) => x.id === f.ref)!);
        if (r.status === 200) receipt = r.body;
      }
      return receipt.ready ? receipt : (await api.status(started.body.id)).body;
    },
  };
  return api;
}
