// 개발·테스트용 가짜 누니 ID. 진짜 누니 ID 와 같은 OIDC 약속(PKCE S256, state, nonce, Basic 인증)을 검사한다.
// 포탈 코드에는 인증 우회가 없고, 이 서버는 http 개발 환경에서만 연결할 수 있다(src/config.ts).
import crypto from "node:crypto";
import http from "node:http";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { fakeMembers } from "./fake-members.ts";

export interface FakeUser {
  sub: string;
  label: string;
  nickname?: string;
  brand_role: string;
  platform_admin: boolean;
}
export const USERS: Record<string, FakeUser> = {
  admin: { sub: "00000000-0000-7000-8000-000000000001", label: "전체 관리자", nickname: "누니", brand_role: "customer", platform_admin: true },
  brand: { sub: "00000000-0000-7000-8000-000000000002", label: "브랜드 관리자", nickname: "운영자", brand_role: "brand_admin", platform_admin: false },
  writer: { sub: "00000000-0000-7000-8000-000000000003", label: "작성자", nickname: "글쓴이", brand_role: "staff", platform_admin: false },
  writer2: { sub: "00000000-0000-7000-8000-000000000004", label: "다른 작성자", nickname: "글쓴이2", brand_role: "staff", platform_admin: false },
  member: { sub: "00000000-0000-7000-8000-000000000005", label: "일반 회원", nickname: "회원", brand_role: "customer", platform_admin: false },
  member2: { sub: "00000000-0000-7000-8000-000000000006", label: "다른 회원", nickname: "산책하는사람", brand_role: "customer", platform_admin: false },
};

interface Options {
  host?: string;
  port: number;
  origin: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  postLogoutUri: string;
}

export async function startFakeNuniId(o: Options) {
  const good = await generateKeyPair("RS256");
  const evil = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(good.publicKey)), kid: "dev", alg: "RS256", use: "sig" };
  const codes = new Map<string, { user: FakeUser; nonce: string; challenge: string; redirect: string }>();
  const fake = {
    /** 테스트: 고르는 화면 없이 이 사용자로 바로 로그인 */
    autoUser: null as FakeUser | null,
    /** 테스트: 토큰 내용을 바꾼다 */
    tamper: {} as Record<string, unknown>,
    badSignature: false,
    revoked: 0,
    /** 회원 관리 API(/api/admin)의 예시 회원과 받은 요청 */
    members: fakeMembers(),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, o.origin);
    const json = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const page = (body: string) =>
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html lang="ko"><meta name="viewport" content="width=device-width"><title>개발용 누니 ID</title><style>body{font:17px/1.6 sans-serif;max-width:26em;margin:3em auto;padding:0 1em}a{display:block;padding:.8em 1em;margin:.5em 0;border:1px solid #c9d6ea;border-radius:8px;color:#0d1b3d}</style>${body}`);

    if (url.pathname === "/.well-known/jwks.json") return json(200, { keys: [jwk] });
    if (url.pathname.startsWith("/api/admin/")) {
      let raw = "";
      for await (const c of req) raw += c;
      if (req.headers["x-forwarded-proto"] !== "https") return json(400, { error: "https_required" });
      if (req.headers.authorization !== `Basic ${Buffer.from(`${o.clientId}:${o.clientSecret}`).toString("base64")}`) return json(401, { error: "invalid_client" });
      const r = fake.members.handle(req.method!, url, new URLSearchParams(raw), String(req.headers["x-nuni-id-token"] ?? ""));
      return json(r.status, r.body);
    }
    if (url.pathname === "/oauth/authorize") {
      const q = url.searchParams;
      if (q.get("client_id") !== o.clientId || q.get("redirect_uri") !== o.redirectUri) return json(400, { error: "invalid client or redirect_uri" });
      const ok = q.get("response_type") === "code" && q.get("scope") === "openid" && q.get("state") && q.get("nonce") && /^[\w-]{43}$/.test(q.get("code_challenge") ?? "") && q.get("code_challenge_method") === "S256";
      if (!ok) return json(400, { error: "invalid_request" });
      const user = fake.autoUser ?? USERS[q.get("as") ?? ""];
      if (!user) {
        return page(`<h1>개발용 누니 ID</h1><p>실제 로그인이 아닙니다. 어떤 사람으로 들어갈지 고르세요.</p>${Object.entries(USERS).map(([k, u]) => `<a href="${(url.pathname + url.search).replace(/&/g, "&amp;")}&amp;as=${k}">${u.label}</a>`).join("")}`);
      }
      const code = crypto.randomBytes(16).toString("hex");
      codes.set(code, { user, nonce: q.get("nonce")!, challenge: q.get("code_challenge")!, redirect: o.redirectUri });
      const to = new URL(o.redirectUri);
      to.search = new URLSearchParams({ code, state: q.get("state")!, iss: o.origin }).toString();
      return res.writeHead(303, { location: to.href }).end();
    }
    if (url.pathname === "/oauth/end_session") {
      return url.searchParams.get("post_logout_redirect_uri") === o.postLogoutUri ? res.writeHead(303, { location: o.postLogoutUri }).end() : json(400, { error: "bad post_logout_redirect_uri" });
    }
    if (req.method === "POST" && (url.pathname === "/oauth/token" || url.pathname === "/oauth/revoke")) {
      let raw = "";
      for await (const c of req) raw += c;
      const body = new URLSearchParams(raw);
      if (req.headers["x-forwarded-proto"] !== "https") return json(400, { error: "invalid_request", error_description: "https required" });
      if (req.headers.authorization !== `Basic ${Buffer.from(`${o.clientId}:${o.clientSecret}`).toString("base64")}`) return json(401, { error: "invalid_client" });
      if (url.pathname === "/oauth/revoke") {
        fake.revoked++;
        return json(200, {});
      }
      const c = codes.get(body.get("code") ?? "");
      codes.delete(body.get("code") ?? "");
      const challenge = crypto.createHash("sha256").update(body.get("code_verifier") ?? "").digest("base64url");
      if (!c || c.redirect !== body.get("redirect_uri") || c.challenge !== challenge) return json(400, { error: "invalid_grant" });
      const access = crypto.randomBytes(24).toString("base64url");
      const now = Math.floor(Date.now() / 1000);
      const claims = {
        iss: o.origin, aud: o.clientId, azp: o.clientId, sub: c.user.sub, iat: now, exp: now + 900, nonce: c.nonce, brand_id: "nuni",
        brand_role: c.user.brand_role, platform_admin: c.user.platform_admin, nickname: c.user.nickname,
        at_hash: crypto.createHash("sha256").update(access).digest().subarray(0, 16).toString("base64url"),
        ...fake.tamper,
      };
      const id_token = await new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "dev" }).sign(fake.badSignature ? evil.privateKey : good.privateKey);
      return json(200, { access_token: access, token_type: "Bearer", expires_in: 900, id_token, refresh_token: "nuni_rt_dev", scope: "openid" });
    }
    return page("<h1>개발용 누니 ID</h1><p>실제 계정 화면은 id.nuni.co.kr 에 있습니다.</p>");
  });
  await new Promise<void>((r) => server.listen(o.port, o.host ?? "127.0.0.1", r));
  return fake;
}
