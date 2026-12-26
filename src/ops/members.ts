// 누니 ID 의 회원 관리 API 를 부른다. 회원 자료의 원본은 누니 ID 이고 포탈은 저장하지 않는다.
// 요청마다 포탈의 클라이언트 인증과 지금 일하는 관리자의 ID 토큰을 함께 보낸다. (nuni-id docs/admin-api.md)
import type { OidcConfig } from "../config.ts";

export type MemberStatus = "active" | "dormant" | "suspended" | "withdrawn";
export type Role = "customer" | "staff" | "brand_admin";
export type MembershipStatus = "active" | "withdrawn_brand" | "banned";
export interface Member {
  id: string;
  nickname: string | null;
  status: MemberStatus;
  created_at: string;
  last_login_at: string | null;
  signup_source: "client" | "portal" | "cli" | null;
  signup_client_id: string | null;
}
interface Catalog {
  clients: { client_id: string; name: string; brand_id: string }[];
  brands: { id: string; name: string }[];
}
export interface MemberList {
  total: number;
  page: number;
  has_next: boolean;
  rows: (Member & { brands: string[]; clients: string[]; session_count: number; is_admin: boolean })[];
  catalog: Catalog;
}
export interface MemberDetail {
  user: Member & { suspended_at: string | null; withdrawn_at: string | null };
  is_admin: boolean;
  identities: { provider: string; linked_at: string; last_used_at: string | null }[];
  memberships: { brand_id: string; name: string; role: Role; status: MembershipStatus; joined_at: string }[];
  session_count: number;
  apps: { client_id: string; name: string | null; first_at: string; last_at: string; logins: number }[];
  audit: { action: string; at: string; actor_type: string; brand_id: string | null; client_id: string | null; reason: string | null }[];
  catalog: Catalog;
}
export interface MemberStats {
  total: number;
  status: Record<MemberStatus, number>;
  perClient: { client_id: string; name: string; users_all: number; users_30d: number; users_7d: number; last_at: string | null }[];
  daily: { day: string; signups: number; login_users: number }[];
}

/** 화면에 보여 줄 이유가 있는 실패 */
export class MembersError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(MESSAGES[code] ?? "누니 ID에서 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.");
    this.status = status;
    this.code = code;
  }
}
const MESSAGES: Record<string, string> = {
  not_enabled: "누니 ID의 회원 관리 연결이 아직 켜지지 않았습니다.",
  client_not_allowed: "누니 ID가 포탈의 회원 관리를 허락하지 않았습니다. 서버 설정을 확인해 주세요.",
  invalid_client: "누니 ID가 포탈을 확인하지 못했습니다. 서버 설정을 확인해 주세요.",
  unreachable: "누니 ID가 응답하지 않습니다. 잠시 후 다시 시도해 주세요.",
  login_required: "누니 ID의 로그인이 끝났습니다. 로그아웃한 뒤 다시 로그인해 주세요.",
  not_admin: "지금은 누니 ID의 전체 관리자가 아닙니다. 권한이 바뀌었다면 다시 로그인해 주세요.",
  not_found: "회원을 찾을 수 없습니다.",
  reason_required: "사유를 적어 주세요.",
  self_action: "내 계정에는 할 수 없습니다.",
  bad_state: "이미 처리되었거나 지금 상태에서는 할 수 없습니다.",
};

export interface Operator {
  idToken: string | null;
  ip: string;
}
export type Members = ReturnType<typeof createMembers>;

export function createMembers(cfg: OidcConfig | null) {
  async function call<T>(who: Operator, path: string, form?: Record<string, string>): Promise<T> {
    if (!cfg) throw new MembersError(503, "not_enabled");
    if (!who.idToken) throw new MembersError(401, "login_required");
    let res: Response, body: { error?: string } | null;
    try {
      res = await fetch(`${cfg.internalUrl}/api/admin${path}`, {
        method: form ? "POST" : "GET",
        redirect: "error",
        body: form && new URLSearchParams(form),
        headers: {
          authorization: `Basic ${Buffer.from(`${encodeURIComponent(cfg.clientId)}:${encodeURIComponent(cfg.clientSecret)}`).toString("base64")}`,
          "x-nuni-id-token": who.idToken,
          "x-forwarded-proto": "https",
          "x-forwarded-for": who.ip,
        },
        signal: AbortSignal.timeout(10_000),
      });
      // 이 API 가 없는 이전 버전의 누니 ID 는 HTML 로 답한다
      body = (await res.json().catch(() => null)) as { error?: string } | null;
    } catch {
      throw new MembersError(503, "unreachable");
    }
    if (res.ok && body) return body as T;
    if (!body?.error) throw new MembersError(503, res.status < 500 ? "not_enabled" : "unreachable");
    // 포탈 로그인은 살아 있으므로 401 대신 409 로 이유를 보여 준다
    const status = body.error === "not_found" ? 404 : body.error === "not_admin" ? 403 : ["login_required", "reason_required", "self_action", "bad_state"].includes(body.error) ? 409 : 503;
    throw new MembersError(status, body.error);
  }
  const act = (what: string) => (who: Operator, id: string, form: Record<string, string>) => call<{ ok: string }>(who, `/users/${id}/${what}`, form);
  return {
    list: (who: Operator, q: Record<string, string>) => call<MemberList>(who, `/users?${new URLSearchParams(q)}`),
    detail: (who: Operator, id: string) => call<MemberDetail>(who, `/users/${id}`),
    stats: (who: Operator) => call<MemberStats>(who, "/stats"),
    suspend: act("suspend"),
    unsuspend: act("unsuspend"),
    membership: act("memberships"),
    signOut: act("sessions/revoke-all"),
  };
}
