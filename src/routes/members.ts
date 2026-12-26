// 사용자: 누니 ID 회원의 조회, 역할, 정지, 로그아웃. 통합 탈퇴와 전체 관리자 지정은 누니 ID 화면에서만 한다.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Ctx } from "../app.ts";
import { audit, one, rows } from "../db.ts";
import { isUuid } from "../lib/text.ts";
import { MembersError, type MembershipStatus, type Operator, type Role } from "../ops/members.ts";
import * as V from "../views/members.ts";
import { need } from "./admin.ts";
import { formOf, int, pick, str, type Form } from "./forms.ts";

type Req = FastifyRequest<{ Params: { id: string } }>;

export function memberRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, members, cfg } = ctx;
  const system = { preHandler: need(ctx, "system") };
  const who = (req: FastifyRequest): Operator => ({ idToken: req.session!.idToken, ip: req.ip });
  const logs = () => rows(pool, `SELECT l.at, l.action, l.detail, u.nickname FROM audit_logs l LEFT JOIN users u ON u.id = l.user_id ORDER BY l.id DESC LIMIT 50`);
  const mySub = async (req: FastifyRequest): Promise<string> => (await one(pool, `SELECT nuni_sub FROM users WHERE id = $1`, [req.session!.userId]))!.nuni_sub;

  app.get("/admin/users", system, async (req, reply) => {
    const f = req.query as Form;
    const q = { q: str(f, "q", 40), status: str(f, "status", 20), app: str(f, "app", 80), page: String(int(f, "page") ?? 1) };
    try {
      const list = await members.list(who(req), q);
      return ctx.page(req, reply, V.memberList({ list, q, logs: await logs(), issuer: cfg.issuer }));
    } catch (e) {
      if (!(e instanceof MembersError)) throw e;
      // 누니 ID 와 연결되지 않아도 포탈에 로그인한 사람과 작업 기록은 볼 수 있다
      const users = await rows(pool, `SELECT nickname, brand_role, platform_admin, last_login_at FROM users ORDER BY last_login_at DESC LIMIT 50`);
      return ctx.page(req, reply, V.localUsers({ session: req.session!, error: e, users, logs: await logs(), issuer: cfg.issuer }));
    }
  });

  /** 누니 ID 가 거절하거나 멈춰 있으면 그 이유를 화면에 보여 준다 */
  const screen = (fn: (req: Req, reply: FastifyReply) => Promise<unknown>) => async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      return await fn(req as Req, reply);
    } catch (e) {
      if (!(e instanceof MembersError)) throw e;
      return ctx.page(req, reply.code(e.status), V.memberError(req.session!, e));
    }
  };

  app.get("/admin/users/stats", system, screen(async (req, reply) => ctx.page(req, reply, V.memberStats(await members.stats(who(req))))));

  app.get("/admin/users/:id", system, screen(async (req, reply) => {
    if (!isUuid(req.params.id)) return ctx.notFound(req, reply);
    const [detail, portal, me] = await Promise.all([
      members.detail(who(req), req.params.id),
      one(
        pool,
        `SELECT u.last_login_at, (SELECT count(*) FROM contributions WHERE author_id = u.id) AS contributions, (SELECT count(*) FROM comments WHERE author_id = u.id) AS comments,
                (SELECT count(*) FROM sessions WHERE user_id = u.id AND expires_at > now()) AS sessions
           FROM users u WHERE u.nuni_sub = $1`,
        [req.params.id],
      ),
      mySub(req),
    ]);
    return ctx.page(req, reply, V.memberDetail({ session: req.session!, detail, portal, isMe: me === req.params.id, brand: cfg.oidc!.brand, issuer: cfg.issuer, done: str(req.query as Form, "done", 20) }));
  }));

  // 누니 ID 에서 먼저 처리하고, 성공하면 포탈의 로그인도 끝낸다
  const action = (path: string, run: (req: Req, f: Form) => Promise<{ log: string; detail?: object; signOut: boolean }>) =>
    app.post(`/admin/users/:id/${path}`, system, screen(async (req, reply) => {
      const { id } = req.params;
      if (!isUuid(id)) return ctx.notFound(req, reply);
      if (id === (await mySub(req))) throw new MembersError(409, "self_action");
      const r = await run(req, formOf(req));
      if (r.signOut) await pool.query(`DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE nuni_sub = $1)`, [id]);
      await audit(pool, req.session!.userId, r.log, id, r.detail);
      return reply.redirect(`/admin/users/${id}?done=${path}`, 303);
    }));
  const reason = (f: Form) => ({ reason: str(f, "reason", 200) });

  action("suspend", async (req, f) => (await members.suspend(who(req), req.params.id, reason(f)), { log: "member.suspend", signOut: true }));
  action("unsuspend", async (req, f) => (await members.unsuspend(who(req), req.params.id, reason(f)), { log: "member.unsuspend", signOut: false }));
  action("logout", async (req) => (await members.signOut(who(req), req.params.id, {}), { log: "member.logout", signOut: true }));
  action("role", async (req, f) => {
    const v = {
      brand_id: str(f, "brand_id", 32),
      role: pick<Role>(f, "role", ["customer", "staff", "brand_admin"]),
      status: pick<MembershipStatus>(f, "status", ["active", "withdrawn_brand", "banned"]),
    };
    await members.membership(who(req), req.params.id, { ...v, ...reason(f) });
    // 역할은 로그인할 때 확인하므로, 포탈에 다시 로그인하게 해서 바로 적용한다
    return { log: "member.role", detail: { name: `${v.brand_id} ${V.ROLE[v.role]}` }, signOut: v.brand_id === cfg.oidc!.brand };
  });
}
