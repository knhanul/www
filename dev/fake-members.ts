// 개발·테스트용 회원 관리 API. 누니 ID 의 /api/admin 과 같은 모양으로 답한다(nuni-id docs/admin-api.md). 회원은 모두 예시다.
import { decodeJwt } from "jose";
import type { MemberDetail, MemberList, MemberStats } from "../src/ops/members.ts";

const DAY = 86400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const ADMIN = "00000000-0000-7000-8000-000000000001";
const catalog: MemberList["catalog"] = {
  clients: [{ client_id: "nuni-www-web", name: "누니 홈페이지", brand_id: "nuni" }, { client_id: "nuni-moa-web", name: "누니 모아", brand_id: "nuni" }, { client_id: "nuni-weather-web", name: "누니날씨 웹", brand_id: "nuni-weather" }],
  brands: [{ id: "nuni", name: "누니" }, { id: "nuni-weather", name: "누니날씨" }],
};

export function fakeMembers() {
  const make = (no: number, nickname: string | null, role: MemberDetail["memberships"][0]["role"], joined: number, seen: number, o: Partial<MemberDetail> = {}, status: MemberDetail["user"]["status"] = "active"): MemberDetail => ({
    user: {
      id: `00000000-0000-7000-8000-${String(no).padStart(12, "0")}`, nickname, status, created_at: ago(joined), last_login_at: ago(seen), signup_source: "client", signup_client_id: no % 2 ? "nuni-www-web" : "nuni-weather-web",
      suspended_at: status === "suspended" ? ago(3) : null, withdrawn_at: null,
    },
    is_admin: no === 1,
    identities: [{ provider: "kakao", linked_at: ago(joined), last_used_at: ago(seen) }],
    memberships: [{ brand_id: "nuni", name: "누니", role, status: "active", joined_at: ago(joined) }, ...(no % 2 ? [] : [{ brand_id: "nuni-weather", name: "누니날씨", role: "customer" as const, status: "active" as const, joined_at: ago(joined) }])],
    session_count: 2,
    apps: [{ client_id: "nuni-www-web", name: "누니 홈페이지", first_at: ago(joined), last_at: ago(seen), logins: 12 }],
    audit: [
      { action: "oauth.token_issue", at: ago(seen), actor_type: "client", brand_id: "nuni", client_id: "nuni-www-web", reason: null },
      { action: "login", at: ago(seen), actor_type: "user", brand_id: null, client_id: null, reason: null },
      { action: "user.create", at: ago(joined), actor_type: "user", brand_id: null, client_id: null, reason: null },
    ],
    catalog,
    ...o,
  });
  const all = [
    make(1, "누니", "customer", 80, 0), make(2, "운영자", "brand_admin", 70, 1), make(3, "글쓴이", "staff", 60, 0.2), make(4, "글쓴이2", "staff", 50, 9), make(5, "회원", "customer", 24, 2),
    make(6, "산책하는사람", "customer", 17, 4), make(7, null, "customer", 11, 11), make(8, "닉네임이아주길어서스무자를꽉채운사람", "customer", 5, 1), make(9, "광고하는사람", "customer", 4, 3, {}, "suspended"),
  ];
  const fake = {
    requests: [] as { method: string; path: string; form: Record<string, string> }[],
    /** 테스트: 이 오류로 답한다 */
    failWith: null as { status: number; error: string } | null,
    find: (id: string) => all.find((m) => m.user.id === id),
    handle(method: string, url: URL, form: URLSearchParams, idToken: string): { status: number; body: unknown } {
      const path = url.pathname.slice("/api/admin".length);
      fake.requests.push({ method, path: path + url.search, form: Object.fromEntries(form) });
      const fail = (status: number, error: string) => ({ status, body: { error } });
      if (fake.failWith) return fail(fake.failWith.status, fake.failWith.error);
      if (!idToken || decodeJwt(idToken).platform_admin !== true) return fail(403, "not_admin");

      if (path === "/users") {
        const [q, status, app] = ["q", "status", "app"].map((k) => url.searchParams.get(k) ?? "") as [string, string, string];
        const rows = all.filter((m) => (!q || m.user.nickname?.includes(q) || m.user.id.startsWith(q)) && (!status || m.user.status === status) && (!app || m.apps.some((a) => `client:${a.client_id}` === app)));
        const body: MemberList = { total: rows.length, page: 1, has_next: false, catalog, rows: rows.map((m) => ({ ...m.user, brands: m.memberships.map((b) => b.brand_id), clients: m.apps.map((a) => a.client_id), session_count: m.session_count, is_admin: m.is_admin })) };
        return { status: 200, body };
      }
      if (path === "/stats") {
        const signups = [0, 0, 1, 0, 2, 0, 0, 1, 3, 1, 0, 0, 2, 0, 1, 0, 0, 0, 4, 2, 1, 0, 0, 1, 0, 2, 0, 1, 1, 0];
        const body: MemberStats = {
          total: 132, status: { active: 126, dormant: 2, suspended: 1, withdrawn: 3 },
          perClient: catalog.clients.map((c, i) => ({ client_id: c.client_id, name: c.name, users_all: 96 - i * 30, users_30d: 41 - i * 12, users_7d: 18 - i * 6, last_at: ago(0) })),
          daily: signups.map((n, i) => ({ day: new Date(Date.now() + 9 * 3600_000 - i * DAY).toISOString().slice(0, 10), signups: n, login_users: 4 + ((i * 7) % 9) + n })),
        };
        return { status: 200, body };
      }
      const [, id, what] = /^\/users\/([0-9a-f-]{36})(?:\/(.+))?$/.exec(path) ?? [];
      const m = id && fake.find(id);
      if (!m) return fail(404, "not_found");
      if (method === "GET") return { status: 200, body: m };
      const reason = form.get("reason")?.trim() ?? "";
      if (what !== "sessions/revoke-all" && !reason) return fail(409, "reason_required");
      const log = (action: string, brand_id: string | null = null) => void m.audit.unshift({ action, at: ago(0), actor_type: "platform_admin", brand_id, client_id: null, reason: reason || null });
      if (what === "suspend") {
        if (id === ADMIN) return fail(409, "self_action");
        if (m.user.status !== "active") return fail(409, "bad_state");
        Object.assign(m.user, { status: "suspended", suspended_at: ago(0) });
        m.session_count = 0;
        log("admin.suspend");
        return { status: 200, body: { ok: "suspended" } };
      }
      if (what === "unsuspend") {
        if (m.user.status !== "suspended") return fail(409, "bad_state");
        Object.assign(m.user, { status: "active", suspended_at: null });
        log("admin.unsuspend");
        return { status: 200, body: { ok: "unsuspended" } };
      }
      if (what === "sessions/revoke-all") {
        m.session_count = 0;
        log("admin.session_revoke_all");
        return { status: 200, body: { ok: "sessions_revoked" } };
      }
      const b = m.memberships.find((x) => x.brand_id === form.get("brand_id"));
      if (what !== "memberships" || !b) return fail(404, "not_found");
      Object.assign(b, { role: form.get("role"), status: form.get("status") });
      log("admin.membership_update", b.brand_id);
      return { status: 200, body: { ok: "membership_saved" } };
    },
  };
  return fake;
}
