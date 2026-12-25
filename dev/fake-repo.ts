// 개발·테스트용 누니 저장소. 실제 API 와 같은 모양으로 답한다. 이름과 파일은 예시다.
import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
const file = (id: number, name: string, text: string, primary = false) => {
  const data = Buffer.from((/\.zip$/.test(name) ? "PK\x03\x04" : /\.exe$/.test(name) ? "MZ" : "") + text, "latin1");
  return { data, json: { id, name, size: data.length, sha256: sha(data), primary } };
};

export async function startFakeRepo() {
  const files = [
    file(1, "nunu-player-setup-1.4.0.exe", "player 1.4.0", true), file(2, "nunu-player-source-1.4.0.zip", "source"), file(3, "release-notes.txt", "notes"),
    file(4, "nunu-player-setup-1.3.0.exe", "player 1.3.0", true), file(5, "sample-converter-with-a-long-file-name-x64-portable.zip", "converter"),
  ];
  const j = (id: number) => files.find((f) => f.json.id === id)!.json;
  const release = (id: number, version: string, latest: boolean, created_at: string, ids: number[], notes = "") => ({ id, version, notes, latest, prerelease: false, created_at, files: ids.map(j) });
  const fake = {
    url: "",
    key: "fake-repo-key-0123456789-abcdefghij",
    files,
    programs: [
      { id: 1, name: "nunu player", slug: "nunu-player", description: "예시 음악 플레이어", type: "WINDOWS_APP", platforms: ["Windows"], releases: [release(11, "1.4.0", true, "2026-12-20T16:00:00+00:00", [1, 2, 3], "- 예시 변경 내용"), release(10, "1.3.0", false, "2026-11-01T00:00:00+00:00", [4])] },
      { id: 2, name: "예시 문서 변환기", slug: "sample-converter", description: "포탈에 아직 없는 예시 프로그램", type: "WINDOWS_APP", platforms: ["Windows"], releases: [release(20, "0.9.0", true, "2026-12-01T00:00:00+00:00", [5])] },
      { id: 3, name: "버전이 없는 예시", slug: "empty", description: "", type: "OTHER", platforms: [], releases: [] },
    ] as any[],
    requests: [] as string[],
    /** 테스트: 응답을 바꾼다 */
    respond: null as ((req: http.IncomingMessage, res: http.ServerResponse) => boolean) | null,
    close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
  };
  const server = http.createServer((req, res) => {
    fake.requests.push(req.url!);
    if (fake.respond?.(req, res)) return;
    const send = (status: number, v: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(v));
    if (req.headers.authorization !== `Bearer ${fake.key}`) return send(403, { detail: "연결 키가 맞지 않습니다." });
    if (req.url === "/api/portal/programs") return send(200, { programs: fake.programs });
    const f = files.find((x) => req.url === `/api/portal/files/${x.json.id}`);
    return f ? res.writeHead(200, { "content-type": "application/octet-stream" }).end(f.data) : send(404, { detail: "없음" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return fake;
}
