import type { FastifyInstance } from "fastify";
import type { Ctx } from "../app.ts";
import { audit, one } from "../db.ts";
import { messagePage } from "../views/public.ts";
import { createOidcClient, newFlow, openFlow, safeNext, sealFlow } from "./oidc.ts";
import { permissionsOf } from "./permissions.ts";
import { cookieOptions, createSession, deleteSessionByToken, sessionCookie } from "./sessions.ts";

const FLOW_COOKIE = "nuni_www_flow";

export function authRoutes(app: FastifyInstance, ctx: Ctx) {
  const { cfg, pool } = ctx;
  const client = cfg.oidc && createOidcClient(cfg.oidc);
  const flowCookie = { ...cookieOptions(cfg), path: "/auth/nuni" };
  const limit = { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } };

  app.get("/auth/nuni/login", limit, async (req, reply) => {
    const next = safeNext((req.query as { next?: string }).next);
    if (!client) return ctx.page(req, reply.code(503), messagePage("로그인을 준비하고 있습니다", "로그인 없이도 글과 서비스를 모두 볼 수 있습니다."));
    if (req.session) return reply.redirect(next, 303);
    const flow = newFlow(next);
    reply.setCookie(FLOW_COOKIE, sealFlow(flow, cfg.sessionSecret), { ...flowCookie, maxAge: 600 });
    return reply.redirect(client.authorizeUrl(flow), 303);
  });

  app.get("/auth/nuni/callback", limit, async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const flow = openFlow(req.cookies[FLOW_COOKIE], cfg.sessionSecret);
    reply.clearCookie(FLOW_COOKIE, flowCookie);
    const fail = (status: number, text: string) =>
      ctx.page(req, reply.code(status), messagePage("로그인하지 못했습니다", text, { href: "/auth/nuni/login", label: "다시 로그인" }));

    if (!client || !flow || q.state !== flow.state || (q.iss && q.iss !== cfg.oidc!.issuer)) {
      return fail(400, "로그인 시간이 지났거나 요청이 올바르지 않습니다. 다시 시도해 주세요.");
    }
    if (q.error) return fail(403, q.error === "access_denied" ? "로그인이 취소되었거나 사용할 수 없는 계정입니다." : "누니 ID 에서 로그인을 마치지 못했습니다.");
    if (!q.code) return fail(400, "로그인 정보가 없습니다. 다시 시도해 주세요.");

    let result;
    try {
      result = await client.exchange(q.code, flow);
    } catch (e) {
      // 코드·토큰은 남기지 않고 원인만 남긴다
      req.log.warn(`login failed: ${(e as Error).message}`);
      return fail(502, "누니 ID 응답을 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.");
    }
    const { identity, idToken } = result;
    const user = await one(
      pool,
      `INSERT INTO users (nuni_sub, nickname, brand_role, platform_admin) VALUES ($1, $2, $3, $4)
       ON CONFLICT (nuni_sub) DO UPDATE SET nickname = $2, brand_role = $3, platform_admin = $4, last_login_at = now() RETURNING id`,
      [identity.sub, identity.nickname, identity.brandRole, identity.platformAdmin],
    );
    const perms = permissionsOf(identity.brandRole, identity.platformAdmin);
    await deleteSessionByToken(pool, req.cookies[sessionCookie(cfg)]);
    await createSession(pool, cfg, reply, user!.id, perms, idToken);
    if (perms.length) await audit(pool, user!.id, "login.staff", "", { perms });
    return reply.redirect(flow.next, 303);
  });

  app.post("/auth/logout", async (req, reply) => {
    await pool.query(`DELETE FROM sessions WHERE token_hash = $1`, [req.session!.tokenHash]);
    reply.clearCookie(sessionCookie(cfg), cookieOptions(cfg));
    return reply.redirect(client ? client.endSessionUrl(req.session!.idToken) : "/", 303);
  });
}
