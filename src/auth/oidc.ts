// 누니 ID 연동: Authorization Code + PKCE(S256) + state + nonce. (nuni-id docs/INTEGRATION_GUIDE.md)
import crypto from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { OidcConfig } from "../config.ts";
import { isUuid } from "../lib/text.ts";

export interface Flow {
  state: string;
  nonce: string;
  verifier: string;
  next: string;
  exp: number;
}
export interface Identity {
  sub: string;
  nickname: string | null;
  brandRole: string;
  platformAdmin: boolean;
}

/** 로그인 뒤 돌아갈 곳은 같은 사이트의 경로만 허용한다 */
export function safeNext(v: unknown): string {
  if (typeof v !== "string" || !/^\/(?![/\\])[^\s\\]*$/.test(v)) return "/";
  try {
    return new URL(v, "http://self.invalid").host === "self.invalid" ? v : "/";
  } catch {
    return "/";
  }
}

const b64 = (b: Buffer) => b.toString("base64url");
const rand = () => b64(crypto.randomBytes(32));
const mac = (body: string, secret: string) => b64(crypto.createHmac("sha256", secret).update(`flow.${body}`).digest());

export function newFlow(next: string): Flow {
  return { state: rand(), nonce: rand(), verifier: rand(), next, exp: Date.now() + 10 * 60_000 };
}
export function sealFlow(flow: Flow, secret: string): string {
  const body = b64(Buffer.from(JSON.stringify(flow)));
  return `${body}.${mac(body, secret)}`;
}
export function openFlow(v: string | undefined, secret: string): Flow | null {
  const [body, sig] = String(v ?? "").split(".");
  if (!body || !sig) return null;
  const want = Buffer.from(mac(body, secret));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  const flow = JSON.parse(Buffer.from(body, "base64url").toString()) as Flow;
  return flow.exp > Date.now() ? flow : null;
}

export function createOidcClient(cfg: OidcConfig) {
  // 내부망 주소로 부를 때 누니 ID 가 이 헤더를 요구한다
  const headers = { "x-forwarded-proto": "https" };
  const jwks = createRemoteJWKSet(new URL(`${cfg.internalUrl}/.well-known/jwks.json`), { headers, timeoutDuration: 5000 });
  const basic = Buffer.from(`${encodeURIComponent(cfg.clientId)}:${encodeURIComponent(cfg.clientSecret)}`).toString("base64");
  const post = (path: string, form: Record<string, string>) =>
    fetch(`${cfg.internalUrl}${path}`, {
      method: "POST",
      headers: { ...headers, authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form),
      signal: AbortSignal.timeout(8000),
    });

  return {
    authorizeUrl(flow: Flow): string {
      const u = new URL(`${cfg.issuer}/oauth/authorize`);
      u.search = new URLSearchParams({
        response_type: "code",
        client_id: cfg.clientId,
        redirect_uri: cfg.redirectUri,
        scope: "openid",
        state: flow.state,
        nonce: flow.nonce,
        code_challenge: b64(crypto.createHash("sha256").update(flow.verifier).digest()),
        code_challenge_method: "S256",
      }).toString();
      return u.href;
    },

    async exchange(code: string, flow: Flow): Promise<{ identity: Identity; idToken: string }> {
      const res = await post("/oauth/token", { grant_type: "authorization_code", code, redirect_uri: cfg.redirectUri, code_verifier: flow.verifier });
      const body = (await res.json().catch(() => ({}))) as Record<string, string>;
      if (!res.ok) throw new Error(`token endpoint ${res.status} ${body.error ?? ""}`);
      const idToken = String(body.id_token ?? "");
      const { payload } = await jwtVerify(idToken, jwks, {
        issuer: cfg.issuer,
        audience: cfg.clientId,
        algorithms: ["RS256"],
        clockTolerance: 60,
        maxTokenAge: "1h",
        requiredClaims: ["exp", "iat", "sub", "nonce"],
      });
      if (payload.nonce !== flow.nonce) throw new Error("nonce mismatch");
      if (payload.brand_id !== cfg.brand) throw new Error("brand mismatch");
      if (!isUuid(payload.sub)) throw new Error("sub is not a uuid");
      if (payload.at_hash !== undefined) {
        const want = b64(crypto.createHash("sha256").update(String(body.access_token)).digest().subarray(0, 16));
        if (payload.at_hash !== want) throw new Error("at_hash mismatch");
      }
      // refresh token 은 쓰지 않으므로 바로 폐기한다. 실패해도 로그인에는 영향이 없다
      if (body.refresh_token) await post("/oauth/revoke", { token: body.refresh_token }).catch(() => {});
      return {
        idToken,
        identity: {
          sub: payload.sub,
          nickname: typeof payload.nickname === "string" ? payload.nickname : null,
          brandRole: typeof payload.brand_role === "string" ? payload.brand_role : "customer",
          platformAdmin: payload.platform_admin === true,
        },
      };
    },

    endSessionUrl(idToken: string | null): string {
      const u = new URL(`${cfg.issuer}/oauth/end_session`);
      u.searchParams.set("client_id", cfg.clientId);
      u.searchParams.set("post_logout_redirect_uri", cfg.postLogoutUri);
      if (idToken) u.searchParams.set("id_token_hint", idToken);
      return u.href;
    },
  };
}
