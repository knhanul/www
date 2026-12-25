// AI 계정과 작업, OpenClaw 연결. 화면은 시스템 관리 권한, /api/ai 는 연결 키로 확인한다.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Ctx } from "../app.ts";
import { adminUrl } from "../content/ops.ts";
import { audit, isUniqueViolation, one, rows, tx, type Queryable, type Row } from "../db.ts";
import { isUuid } from "../lib/text.ts";
import { FAILURES, finishRun, REASONS, startRun, TASKS } from "../ops/ai.ts";
import { callerOf, checkIn, commandTarget, expireCommands, issueAiKey } from "../ops/openclaw.ts";
import * as V from "../views/ai.ts";
import { need } from "./admin.ts";
import { flag, formOf, int, pick, str, type Form } from "./forms.ts";

declare module "fastify" {
  interface FastifyRequest {
    aiCaller: Row | null;
  }
}

const MAX_ROUTES = 4;
const isRestricted = (e: unknown) => ["23503", "23001"].includes((e as { code?: string })?.code ?? "");
const money = (f: Form, k: string, max: number): number | null => {
  const s = str(f, k, 12) || "0";
  return /^\d{1,7}(\.\d{1,4})?$/.test(s) && Number(s) <= max ? Number(s) : null;
};
class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.statusCode = status;
    this.code = code;
  }
}

export function aiRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, monitor } = ctx;
  const system = { preHandler: need(ctx, "system") };
  const idOf = (req: FastifyRequest): number => {
    const v = (req.params as Record<string, string>).id!;
    return /^\d{1,9}$/.test(v) ? Number(v) : 0;
  };
  const log = (req: FastifyRequest, action: string, target: unknown, title = "", db: Queryable = pool) => audit(db, req.session!.userId, action, String(target), { title });
  const connections = () => rows(pool, `SELECT * FROM ai_connections ORDER BY purpose, name`);
  const accounts = () => rows(pool, `SELECT * FROM ai_accounts ORDER BY id`);

  // ---------- 화면: AI ----------
  app.get("/admin/ai", system, async (req, reply) => {
    const [conns, accs, tasks, routes, runs] = await Promise.all([
      connections(),
      accounts(),
      rows(pool, `${TASKS} ORDER BY t.name`),
      rows(pool, `SELECT r.task_id, r.model, a.name, a.billing FROM ai_routes r JOIN ai_accounts a ON a.id = r.account_id ORDER BY r.task_id, r.pos`),
      rows(pool, `SELECT r.*, t.name AS task, a.name AS account FROM ai_runs r JOIN ai_tasks t ON t.id = r.task_id LEFT JOIN ai_accounts a ON a.id = r.account_id
        WHERE r.state IN ('failed', 'blocked') AND r.created_at > now() - interval '7 days' ORDER BY r.created_at DESC LIMIT 50`),
    ]);
    return ctx.page(req, reply, V.aiHome({ connections: conns, accounts: accs, tasks, routes, runs }));
  });

  const accountForm = async (req: FastifyRequest, reply: FastifyReply, account: Row, errors: string[] = []) => ctx.page(req, errors.length ? reply.code(400) : reply, V.accountForm({ session: req.session!, account, connections: await connections(), errors }));
  const saveAccount = (id: number | null) => async (req: FastifyRequest, reply: FastifyReply) => {
    const f = formOf(req);
    const v: Row = { name: str(f, "name", 60), provider: pick(f, "provider", V.PROVIDERS), billing: pick(f, "billing", V.BILLINGS), audience: pick(f, "audience", V.AUDIENCES), connection_id: int(f, "connection_id"), auth_provider: str(f, "auth_provider", 60), enabled: flag(f, "enabled") };
    const errors: string[] = [];
    if (!v.name) errors.push("이름을 입력해 주세요.");
    if (v.billing === "subscription" && v.audience === "service") errors.push("개인 구독은 서비스에 쓸 수 없습니다. 다른 사람의 요청에는 서비스용으로 계약한 API 계정이 필요합니다.");
    const c = v.connection_id && (await one(pool, `SELECT purpose FROM ai_connections WHERE id = $1`, [v.connection_id]));
    if (v.connection_id && !c) errors.push("연결을 다시 골라 주세요.");
    if (c && c.purpose !== v.audience) errors.push("연결과 계정의 용도가 다릅니다. 개인용과 서비스용은 섞어 쓸 수 없습니다.");
    if (c && !v.auth_provider) errors.push("연결에서 쓰는 제공자 이름을 입력해 주세요. 그래야 인증 상태를 확인할 수 있습니다.");
    if (!errors.length) {
      const cols = Object.keys(v);
      try {
        const saved = id
          ? await one(pool, `UPDATE ai_accounts SET ${cols.map((k, i) => `${k} = $${i + 1}`).join(", ")}, updated_at = now() WHERE id = $${cols.length + 1} RETURNING id`, [...Object.values(v), id])
          : await one(pool, `INSERT INTO ai_accounts (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, Object.values(v));
        if (!saved) return ctx.notFound(req, reply);
        await log(req, "ai.account", saved.id, v.name);
        return reply.redirect("/admin/ai", 303);
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
        errors.push("같은 이름이 이미 있습니다.");
      }
    }
    return accountForm(req, reply, { ...v, id }, errors);
  };
  app.get("/admin/ai/accounts/new", system, (req, reply) => accountForm(req, reply, {}));
  app.post("/admin/ai/accounts/new", system, saveAccount(null));
  app.get("/admin/ai/accounts/:id", system, async (req, reply) => {
    const a = await one(pool, `SELECT * FROM ai_accounts WHERE id = $1`, [idOf(req)]);
    return a ? accountForm(req, reply, a) : ctx.notFound(req, reply);
  });
  app.post("/admin/ai/accounts/:id", system, (req, reply) => (idOf(req) ? saveAccount(idOf(req))(req, reply) : ctx.notFound(req, reply)));
  app.post("/admin/ai/accounts/:id/delete", system, async (req, reply) => {
    const a = await one(pool, `SELECT * FROM ai_accounts WHERE id = $1`, [idOf(req)]);
    if (!a) return ctx.notFound(req, reply);
    try {
      await pool.query(`DELETE FROM ai_accounts WHERE id = $1`, [a.id]);
    } catch (e) {
      if (!isRestricted(e)) throw e;
      return accountForm(req, reply, a, ["이 계정을 쓰는 작업이 있습니다. 작업에서 먼저 빼 주세요."]);
    }
    await log(req, "ai.account_delete", a.id, a.name);
    return reply.redirect("/admin/ai", 303);
  });

  const taskForm = async (req: FastifyRequest, reply: FastifyReply, task: Row, routes: Row[], errors: string[] = []) => ctx.page(req, errors.length ? reply.code(400) : reply, V.taskForm({ session: req.session!, task, routes, slots: MAX_ROUTES, accounts: await accounts(), errors }));
  const saveTask = (id: number | null) => async (req: FastifyRequest, reply: FastifyReply) => {
    const f = formOf(req);
    const errors: string[] = [];
    const v: Row = {
      key: str(f, "key", 60), name: str(f, "name", 60), audience: pick(f, "audience", V.AUDIENCES), enabled: flag(f, "enabled"), daily_limit: int(f, "daily_limit"), max_attempts: int(f, "max_attempts"),
      allow_paid: flag(f, "allow_paid"), monthly_budget: money(f, "monthly_budget", 100_000), call_cap: money(f, "call_cap", 1000),
    };
    const accs = new Map((await accounts()).map((a) => [a.id, a]));
    const routes: Row[] = [];
    for (let i = 0; i < MAX_ROUTES; i++) {
      const [account_id, model] = [int(f, `account_${i}`), str(f, `model_${i}`, 120)];
      if (!account_id && !model) continue;
      routes.push({ account_id, model });
      const a = accs.get(account_id);
      if (!a || !model) errors.push(`${i + 1}번째 모델: 계정과 모델 이름을 모두 넣어 주세요.`);
      else if (a.audience !== v.audience) errors.push(`${i + 1}번째 모델: ‘${a.name}’ 계정은 ${V.AUDIENCE[a.audience]}이라 이 작업에 쓸 수 없습니다.`);
      else if (a.billing === "paid" && !v.allow_paid) errors.push(`${i + 1}번째 모델: 유료 계정을 쓰려면 ‘유료 사용 허용’을 켜 주세요.`);
    }
    if (!v.name) errors.unshift("이름을 입력해 주세요.");
    if (!/^[a-z0-9][a-z0-9-]{1,59}$/.test(v.key)) errors.push("구분 이름은 영문 소문자, 숫자, 하이픈으로 2자 이상 적어 주세요.");
    if (v.daily_limit === null || v.daily_limit > 100_000) errors.push("하루 한도는 0부터 100000까지입니다.");
    if (!v.max_attempts || v.max_attempts > 5) errors.push("시도 횟수는 1부터 5까지입니다.");
    if (v.monthly_budget === null || v.call_cap === null) errors.push("금액은 달러로 적고 소수점 아래 넷째 자리까지 씁니다.");
    else if (v.allow_paid && !(v.call_cap > 0 && v.monthly_budget >= v.call_cap)) errors.push("유료 사용을 허용하려면 한 번에 쓸 최대 금액과, 그보다 크거나 같은 한 달 예산을 정해 주세요.");
    if (v.enabled && !routes.length) errors.push("켜려면 모델을 하나 이상 정해 주세요.");
    if (!errors.length) {
      const cols = Object.keys(v);
      try {
        const saved = await tx(pool, async (c) => {
          const t = id
            ? await one(c, `UPDATE ai_tasks SET ${cols.map((k, i) => `${k} = $${i + 1}`).join(", ")}, updated_at = now() WHERE id = $${cols.length + 1} RETURNING id`, [...Object.values(v), id])
            : await one(c, `INSERT INTO ai_tasks (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, Object.values(v));
          if (!t) return null;
          await c.query(`DELETE FROM ai_routes WHERE task_id = $1`, [t.id]);
          for (const [pos, r] of routes.entries()) await c.query(`INSERT INTO ai_routes (task_id, pos, account_id, model) VALUES ($1, $2, $3, $4)`, [t.id, pos, r.account_id, r.model]);
          // 유료 허용과 예산은 누가 언제 바꿨는지 남긴다
          await audit(c, req.session!.userId, "ai.task", String(t.id), { title: v.name, enabled: v.enabled, allowPaid: v.allow_paid, monthlyBudget: v.monthly_budget, callCap: v.call_cap, dailyLimit: v.daily_limit });
          return t;
        });
        if (!saved) return ctx.notFound(req, reply);
        return reply.redirect("/admin/ai#tasks", 303);
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
        errors.push("같은 구분 이름이 이미 있습니다.");
      }
    }
    return taskForm(req, reply, { ...v, id }, routes, errors);
  };
  app.get("/admin/ai/tasks/new", system, (req, reply) => taskForm(req, reply, { daily_limit: 50, max_attempts: 2, audience: "service" }, []));
  app.post("/admin/ai/tasks/new", system, saveTask(null));
  app.get("/admin/ai/tasks/:id", system, async (req, reply) => {
    const t = await one(pool, `${TASKS} WHERE t.id = $1`, [idOf(req)]);
    return t ? taskForm(req, reply, t, await rows(pool, `SELECT * FROM ai_routes WHERE task_id = $1 ORDER BY pos`, [t.id])) : ctx.notFound(req, reply);
  });
  app.post("/admin/ai/tasks/:id", system, (req, reply) => (idOf(req) ? saveTask(idOf(req))(req, reply) : ctx.notFound(req, reply)));
  app.post("/admin/ai/tasks/:id/delete", system, async (req, reply) => {
    const gone = await one(pool, `DELETE FROM ai_tasks WHERE id = $1 RETURNING name`, [idOf(req)]);
    if (gone) await log(req, "ai.task_delete", idOf(req), gone.name);
    return reply.redirect("/admin/ai#tasks", 303);
  });

  // ---------- 화면: OpenClaw ----------
  const load = (req: FastifyRequest) => one(pool, `SELECT * FROM ai_connections WHERE id = $1`, [idOf(req)]);
  const connectionPage = async (req: FastifyRequest, connection: Row, o: { newKey?: string; error?: string } = {}) => {
    await expireCommands(pool);
    const commands = await rows(pool, `SELECT * FROM ai_commands WHERE connection_id = $1 ORDER BY created_at DESC LIMIT 20`, [connection.id]);
    return V.connectionPage({ session: req.session!, connection, commands, origin: ctx.cfg.publicOrigin, ...o });
  };
  app.get("/admin/openclaw", system, async (req, reply) => ctx.page(req, reply, V.connectionList(await connections())));
  const saveConnection = (id: number | null) => async (req: FastifyRequest, reply: FastifyReply) => {
    const f = formOf(req);
    const errors: string[] = [];
    const v: Row = { name: str(f, "name", 40), purpose: pick(f, "purpose", V.AUDIENCES), manage_url: str(f, "manage_url", 500) };
    if (!v.name) errors.push("이름을 입력해 주세요.");
    if (v.manage_url) {
      const u = adminUrl(v.manage_url);
      if ("url" in u) v.manage_url = u.url;
      else errors.push(`관리 화면 주소: ${u.error}`);
    }
    // 용도가 바뀌면 묶인 계정이 다른 용도로 쓰일 수 있다
    if (id && (await one(pool, `SELECT 1 FROM ai_accounts WHERE connection_id = $1 AND audience <> $2`, [id, v.purpose]))) errors.push("이 연결을 쓰는 AI 계정의 용도와 다릅니다. 계정을 먼저 바꿔 주세요.");
    if (!errors.length) {
      try {
        const saved = id
          ? await one(pool, `UPDATE ai_connections SET name = $1, purpose = $2, manage_url = $3 WHERE id = $4 RETURNING id`, [v.name, v.purpose, v.manage_url, id])
          : await one(pool, `INSERT INTO ai_connections (name, purpose, manage_url) VALUES ($1, $2, $3) RETURNING id`, [v.name, v.purpose, v.manage_url]);
        if (!saved) return ctx.notFound(req, reply);
        await log(req, "openclaw.save", saved.id, v.name);
        return reply.redirect(`/admin/openclaw/${saved.id}`, 303);
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
        errors.push("같은 이름이 이미 있습니다.");
      }
    }
    return ctx.page(req, reply.code(400), V.connectionForm({ session: req.session!, connection: { ...v, id }, errors }));
  };
  app.get("/admin/openclaw/new", system, async (req, reply) => ctx.page(req, reply, V.connectionForm({ session: req.session!, connection: {} })));
  app.post("/admin/openclaw/new", system, saveConnection(null));
  app.get("/admin/openclaw/:id", system, async (req, reply) => {
    const c = await load(req);
    return c ? ctx.page(req, reply, await connectionPage(req, c)) : ctx.notFound(req, reply);
  });
  app.get("/admin/openclaw/:id/edit", system, async (req, reply) => {
    const c = await load(req);
    return c ? ctx.page(req, reply, V.connectionForm({ session: req.session!, connection: c })) : ctx.notFound(req, reply);
  });
  app.post("/admin/openclaw/:id/edit", system, (req, reply) => (idOf(req) ? saveConnection(idOf(req))(req, reply) : ctx.notFound(req, reply)));
  app.post("/admin/openclaw/:id/key", system, async (req, reply) => {
    const newKey = await issueAiKey(pool, idOf(req));
    if (!newKey) return ctx.notFound(req, reply);
    const c = (await load(req))!;
    await log(req, "openclaw.key", c.id, c.name);
    return ctx.page(req, reply, await connectionPage(req, c, { newKey }));
  });
  app.post("/admin/openclaw/:id/delete", system, async (req, reply) => {
    const gone = await one(pool, `DELETE FROM ai_connections WHERE id = $1 RETURNING name`, [idOf(req)]);
    if (gone) {
      await log(req, "openclaw.delete", idOf(req), gone.name);
      await monitor.checkAi();
    }
    return reply.redirect("/admin/openclaw", 303);
  });
  // 명령은 대상과 결과를 보여 주는 확인 화면을 거친다. 보낼 때 조건을 다시 확인한다
  app.get("/admin/openclaw/:id/command", system, async (req, reply) => {
    const c = await load(req);
    if (!c) return ctx.notFound(req, reply);
    const q = req.query as Form;
    const [action, target] = [str(q, "action", 40), str(q, "target", 80)];
    const at = commandTarget(c, action, target);
    if ("error" in at) return ctx.page(req, reply.code(409), await connectionPage(req, c, { error: at.error }));
    return ctx.page(req, reply, V.commandConfirm({ session: req.session!, connection: c, action, target, label: at.label }));
  });
  app.post("/admin/openclaw/:id/command", system, async (req, reply) => {
    const c = await load(req);
    if (!c) return ctx.notFound(req, reply);
    const f = formOf(req);
    const [action, target] = [str(f, "action", 40), str(f, "target", 80)];
    const at = commandTarget(c, action, target);
    let error = "error" in at ? at.error : "";
    if ("label" in at) {
      await expireCommands(pool);
      const added = await one(pool, `INSERT INTO ai_commands (connection_id, action, target, label, requested_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING id`, [c.id, action, target, at.label, req.session!.nickname || "운영자"]);
      if (added) {
        await audit(pool, req.session!.userId, "openclaw.command", added.id, { title: `${c.name} ${at.label}`, action });
        return reply.redirect(`/admin/openclaw/${c.id}#commands`, 303);
      }
      error = "같은 명령을 이미 보냈습니다. 결과를 기다려 주세요.";
    }
    return ctx.page(req, reply.code(409), await connectionPage(req, c, { error }));
  });

  // ---------- 연결 키로 부르는 API ----------
  app.decorateRequest("aiCaller", null);
  void app.register(async (api) => {
    api.setErrorHandler((e: Error & { statusCode?: number; code?: string }, req, reply) => {
      const status = e.statusCode && e.statusCode >= 400 && e.statusCode < 500 ? e.statusCode : 500;
      if (status === 500) req.log.error({ err: e }, "ai api");
      const code = e instanceof ApiError ? e.code : status === 500 ? "server" : status === 413 ? "too_large" : status === 429 ? "too_many" : "invalid";
      return reply.code(status).send({ error: code, message: status === 500 ? "처리하지 못했습니다. 잠시 후 다시 시도해 주세요." : e.message });
    });
    api.addHook("onRequest", async (req, reply) => {
      reply.header("cache-control", "no-store");
      req.aiCaller = await callerOf(pool, req.headers.authorization);
      if (!req.aiCaller) throw new ApiError(401, "key", "연결 키가 올바르지 않습니다. 포탈에서 새 키를 만들어 주세요.");
    });
    const config = { keyAuth: true, rateLimit: { max: 240, timeWindow: "1 minute" } };

    api.post("/agent", { config }, async (req) => ({ commands: await checkIn(pool, req.aiCaller!.id, formOf(req)) }));
    api.post("/runs", { config }, async (req, reply) => {
      const f = formOf(req);
      const [task, request] = [str(f, "task", 60), str(f, "request", 80)];
      if (!task || !/^[\w.:-]{8,80}$/.test(request)) throw new ApiError(400, "invalid", "task 와 8~80자의 request(요청마다 다른 값)가 필요합니다.");
      const r = await startRun(pool, req.aiCaller!, task, request);
      if (!r) throw new ApiError(404, "task", "포탈에 등록하지 않은 작업입니다.");
      if ("reason" in r) return reply.code(r.reason === "audience" ? 403 : r.reason === "daily_limit" || r.reason === "attempts" ? 429 : 409).send({ error: r.reason, message: REASONS[r.reason], tried: r.tried });
      const { run } = r;
      return reply.code(run.state === "running" ? 201 : 200).send({ run: run.id, state: run.state, attempt: run.attempt, provider: r.provider, model: run.model, paid: run.paid, session: run.session });
    });
    api.post("/runs/:id", { config }, async (req) => {
      const { id } = req.params as { id: string };
      const f = formOf(req);
      const ok = f.state === "done";
      if (!ok && f.state !== "failed") throw new ApiError(400, "invalid", "state 는 done 이나 failed 여야 합니다.");
      const cost = f.cost_usd ?? null;
      if (cost !== null && !(typeof cost === "number" && cost >= 0 && cost < 100_000)) throw new ApiError(400, "invalid", "cost_usd 는 0 이상의 숫자여야 합니다.");
      const run = isUuid(id) ? await finishRun(pool, req.aiCaller!, id, { ok, reason: FAILURES.find((x) => x === f.error) ?? "other", cost: cost as number | null }) : null;
      if (!run) throw new ApiError(404, "not_found", "실행 기록을 찾을 수 없습니다.");
      return { run: run.id, state: run.state };
    });
  }, { prefix: "/api/ai" });
}
