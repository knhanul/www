// 환경변수 → 설정 객체. 비밀값은 로그로 내보내지 않는다.
import path from "node:path";

export interface OidcConfig {
  issuer: string;
  internalUrl: string;
  clientId: string;
  clientSecret: string;
  brand: string;
  redirectUri: string;
  postLogoutUri: string;
}

export interface Config {
  host: string;
  port: number;
  publicOrigin: string;
  secure: boolean;
  trustProxy: boolean;
  databaseUrl: string;
  dataDir: string;
  maxReleaseBytes: number;
  sessionSecret: string;
  issuer: string;
  oidc: OidcConfig | null;
  /** 날씨 요약을 읽어 올 주소. null 이면 바로가기만 보여 준다 */
  weatherUrl: string | null;
  /** 디스크 정리 에이전트의 유닉스 소켓. null 이면 연결하지 않는다 */
  diskSocket: string | null;
  /** n8n 이 서버 안에서 운영 API 를 부를 때 쓰는 토큰. 비우면 그 API 를 닫는다 */
  opsToken: string;
  /** 프로그램을 가져올 누니 저장소. null 이면 연결하지 않는다 */
  repo: { url: string; key: string } | null;
  log: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const get = (k: string, d = "") => String(env[k] ?? "").trim() || d;
  const publicOrigin = new URL(get("PUBLIC_ORIGIN", "https://www.nuni.co.kr")).origin;
  const secure = publicOrigin.startsWith("https:");
  const errors: string[] = [];
  const databaseUrl = get("DATABASE_URL");
  if (!databaseUrl) errors.push("DATABASE_URL 이 필요합니다");

  const issuer = get("NUNI_ID_ISSUER", "https://id.nuni.co.kr").replace(/\/+$/, "");
  const clientId = get("NUNI_ID_CLIENT_ID");
  const clientSecret = get("NUNI_ID_CLIENT_SECRET");
  const sessionSecret = get("SESSION_SECRET");
  let oidc: OidcConfig | null = null;
  if (clientId || clientSecret) {
    if (!clientId || !clientSecret) errors.push("NUNI_ID_CLIENT_ID 와 NUNI_ID_CLIENT_SECRET 은 함께 설정해야 합니다");
    if (sessionSecret.length < 32) errors.push("SESSION_SECRET 은 32자 이상이어야 합니다");
    // 개발용 가짜 누니 ID(http)는 http 로 여는 개발 환경에서만 쓸 수 있다
    if (secure && !issuer.startsWith("https:")) errors.push("운영(https)에서는 NUNI_ID_ISSUER 도 https 여야 합니다");
    oidc = {
      issuer,
      internalUrl: get("NUNI_ID_INTERNAL_URL", issuer).replace(/\/+$/, ""),
      clientId,
      clientSecret,
      brand: get("NUNI_ID_BRAND", "nuni"),
      redirectUri: `${publicOrigin}/auth/nuni/callback`,
      postLogoutUri: `${publicOrigin}/`,
    };
  }
  const weather = get("WEATHER_API_URL", "https://inal.nuni.co.kr");
  let weatherUrl: string | null = null;
  if (weather !== "off") {
    if (/^https?:\/\/[^\s?#]+$/.test(weather) && URL.canParse(weather)) weatherUrl = weather.replace(/\/+$/, "");
    else errors.push("WEATHER_API_URL 은 http(s) 주소이거나 off 여야 합니다");
  }
  const opsToken = get("OPS_TOKEN");
  if (opsToken && opsToken.length < 32) errors.push("OPS_TOKEN 은 32자 이상이어야 합니다");
  const repoUrl = get("REPO_URL", "https://repo.nuni.co.kr").replace(/\/+$/, "");
  const repoKey = get("REPO_API_KEY");
  if (repoKey && repoKey.length < 32) errors.push("REPO_API_KEY 는 32자 이상이어야 합니다");
  // 키를 실어 보내므로 운영에서는 https 만 쓴다
  if (repoKey && !(URL.canParse(repoUrl) && (secure ? /^https:/ : /^https?:/).test(repoUrl))) errors.push("REPO_URL 은 https 주소여야 합니다");
  if (errors.length) throw new Error(`설정 오류: ${errors.join("; ")}`);

  return {
    host: get("HOST", "127.0.0.1"),
    port: Number(get("PORT", "8090")),
    publicOrigin,
    secure,
    trustProxy: get("TRUST_PROXY") === "1",
    databaseUrl,
    dataDir: path.resolve(get("DATA_DIR", "./var/data")),
    maxReleaseBytes: Number(get("MAX_RELEASE_MB", "1024")) * 1024 * 1024,
    sessionSecret,
    issuer,
    oidc,
    weatherUrl,
    diskSocket: get("DISK_AGENT_SOCKET") || null,
    opsToken,
    repo: repoKey ? { url: repoUrl, key: repoKey } : null,
    log: get("LOG", "1") !== "0",
  };
}
