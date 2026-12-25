// 관리 링크, 프로젝트, 서버 상태. 모두 시스템 관리 권한이 있어야 한다.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Ctx } from "../app.ts";
import { adminUrl, parseLinks } from "../content/ops.ts";
import { audit, isUniqueViolation, one, rows, tx, type Row } from "../db.ts";
import { DiskError, type ServerStatus } from "../ops/disk.ts";
import { isDate } from "../lib/text.ts";
import * as V from "../views/ops.ts";
import { need } from "./admin.ts";
import { flag, formOf, int, list, pick, str, uuid, type Form } from "./forms.ts";

const MAX_IMPORT = 200;

// 버전이 나온 기록을 한데 모은다: 서버에서 확인한 배포, 직접 적은 배포, 포탈에서 공개한 설치 파일
const HISTORY = `
  SELECT 'server' AS source, d.id, d.version, d.deployed_at, d.note FROM deploys d WHERE d.service = p.service
  UNION ALL SELECT 'manual', d.id, d.version, d.deployed_at, d.note FROM deploys d WHERE d.project_id = p.id
  UNION ALL SELECT 'release', NULL, r.version, r.published_at, CASE WHEN r.status = 'withdrawn' THEN '배포 중지' ELSE '' END FROM releases r WHERE r.item_id = p.item_id AND r.published_at IS NOT NULL`;
// 지금 버전: 서버 → 다운로드의 기본 버전 → 직접 적은 기록 순으로 믿는다
const PROJECTS = `SELECT p.*, i.name AS item_name, coalesce(s.version, r.version, m.version) AS version, coalesce(s.deployed_at, r.published_at, m.deployed_at) AS deployed_at,
    (SELECT count(*) FROM project_tasks t WHERE t.project_id = p.id AND t.state <> 'done') AS open_tasks
  FROM projects p LEFT JOIN items i ON i.id = p.item_id LEFT JOIN releases r ON r.id = i.current_release_id
  LEFT JOIN LATERAL (SELECT version, deployed_at FROM deploys WHERE service = p.service ORDER BY id DESC LIMIT 1) s ON true
  LEFT JOIN LATERAL (SELECT version, deployed_at FROM deploys WHERE project_id = p.id ORDER BY deployed_at DESC, id DESC LIMIT 1) m ON true`;

export function opsRoutes(app: FastifyInstance, ctx: Ctx) {
  const { pool, monitor, disk } = ctx;
  const system = { preHandler: need(ctx, "system") };
  const idOf = (req: FastifyRequest, k = "id"): number => {
    const v = (req.params as Record<string, string>)[k]!;
    return /^\d{1,9}$/.test(v) ? Number(v) : 0;
  };
  const log = (req: FastifyRequest, action: string, target: unknown, title = "") => audit(pool, req.session!.userId, action, String(target), { title });
  const url = (f: Form, k: string, label: string, errors: string[]): string => {
    const s = str(f, k, 500);
    if (!s) return "";
    const r = adminUrl(s);
    if ("url" in r) return r.url;
    errors.push(`${label}: ${r.error}`);
    return s;
  };

  // ---------- 관리 링크 ----------
  const linkOptions = async () => {
    const [projects, categories] = await Promise.all([rows(pool, `SELECT id, name FROM projects ORDER BY name`), rows(pool, `SELECT DISTINCT category FROM admin_links WHERE category <> '' ORDER BY 1`)]);
    return { projects, categories: categories.map((c) => c.category as string) };
  };
  app.get("/admin/links", system, async (req, reply) => {
    const q = str(req.query as Form, "q", 100);
    const links = await rows(
      pool,
      `SELECT l.*, p.name AS project FROM admin_links l LEFT JOIN projects p ON p.id = l.project_id
        WHERE $1 = '' OR position(lower($1) in lower(concat_ws(' ', l.title, l.url, l.category, l.note, p.name))) > 0 ORDER BY l.sort, l.id`,
      [q],
    );
    return ctx.page(req, reply, V.linkList({ session: req.session!, links, q }));
  });
  async function readLink(f: Form) {
    const errors: string[] = [];
    const v: Row = { title: str(f, "title", 80), url: url(f, "url", "주소", errors), category: str(f, "category", 30), note: str(f, "note", 200), favorite: flag(f, "favorite"), project_id: int(f, "project_id") };
    if (!v.title) errors.unshift("이름을 입력해 주세요.");
    if (!str(f, "url")) errors.push("주소를 입력해 주세요.");
    if (v.project_id && !(await one(pool, `SELECT 1 FROM projects WHERE id = $1`, [v.project_id]))) errors.push("프로젝트를 다시 골라 주세요.");
    return { v, errors };
  }
  const saveLink = (id: number | null) => async (req: FastifyRequest, reply: FastifyReply) => {
    const { v, errors } = await readLink(formOf(req));
    if (!errors.length) {
      const vals = [v.title, v.url, v.category, v.note, v.favorite, v.project_id];
      try {
        const saved = id
          ? await one(pool, `UPDATE admin_links SET title = $1, url = $2, category = $3, note = $4, favorite = $5, project_id = $6, updated_at = now() WHERE id = $7 RETURNING id`, [...vals, id])
          : await one(pool, `INSERT INTO admin_links (title, url, category, note, favorite, project_id, sort) VALUES ($1, $2, $3, $4, $5, $6, (SELECT coalesce(max(sort), 0) + 1 FROM admin_links)) RETURNING id`, vals);
        if (!saved) return ctx.notFound(req, reply);
        await log(req, "link.save", saved.id, v.title);
        return reply.redirect("/admin/links", 303);
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
        errors.push("같은 주소가 이미 있습니다.");
      }
    }
    return ctx.page(req, reply.code(400), V.linkForm({ session: req.session!, link: { ...v, id }, ...(await linkOptions()), errors }));
  };
  app.get("/admin/links/new", system, async (req, reply) => ctx.page(req, reply, V.linkForm({ session: req.session!, link: { project_id: int(req.query as Form, "project") }, ...(await linkOptions()) })));
  app.post("/admin/links/new", system, saveLink(null));
  app.post("/admin/links/import", system, async (req, reply) => {
    const text = str(formOf(req), "lines", 100_000);
    const { links, errors } = parseLinks(text);
    if (!links.length && !errors.length) errors.push("추가할 링크를 적어 주세요.");
    if (links.length > MAX_IMPORT) errors.push(`한 번에 ${MAX_IMPORT}개까지 넣을 수 있습니다.`);
    if (errors.length) return ctx.page(req, reply.code(400), V.linkForm({ session: req.session!, link: {}, ...(await linkOptions()), lines: text, importErrors: errors }));
    const added = await tx(pool, async (c) => {
      let n = 0;
      // 이미 있는 주소는 고쳐 둔 내용을 지키려고 건너뛴다
      for (const l of links) n += (await c.query(`INSERT INTO admin_links (category, title, url, note, sort) VALUES ($1, $2, $3, $4, (SELECT coalesce(max(sort), 0) + 1 FROM admin_links)) ON CONFLICT (url) DO NOTHING`, [l.category, l.title, l.url, l.note])).rowCount ?? 0;
      return n;
    });
    await log(req, "link.import", "", `${added}개`);
    return reply.redirect("/admin/links", 303);
  });
  app.post("/admin/links/order", system, async (req, reply) => {
    const ids = list(formOf(req), "id").filter((s) => /^\d{1,9}$/.test(s)).map(Number);
    await pool.query(`UPDATE admin_links l SET sort = o.n FROM unnest($1::int[]) WITH ORDINALITY o(id, n) WHERE l.id = o.id`, [ids]);
    await log(req, "link.order", "");
    return reply.redirect("/admin/links", 303);
  });
  app.get("/admin/links/:id", system, async (req, reply) => {
    const link = await one(pool, `SELECT * FROM admin_links WHERE id = $1`, [idOf(req)]);
    return link ? ctx.page(req, reply, V.linkForm({ session: req.session!, link, ...(await linkOptions()) })) : ctx.notFound(req, reply);
  });
  app.post("/admin/links/:id", system, (req, reply) => (idOf(req) ? saveLink(idOf(req))(req, reply) : ctx.notFound(req, reply)));
  app.post("/admin/links/:id/favorite", system, async (req, reply) => {
    await pool.query(`UPDATE admin_links SET favorite = NOT favorite WHERE id = $1`, [idOf(req)]);
    return reply.redirect("/admin/links", 303);
  });
  app.post("/admin/links/:id/delete", system, async (req, reply) => {
    const gone = await one(pool, `DELETE FROM admin_links WHERE id = $1 RETURNING title`, [idOf(req)]);
    if (gone) await log(req, "link.delete", idOf(req), gone.title);
    return reply.redirect("/admin/links", 303);
  });

  // ---------- 프로젝트 ----------
  const project = (id: number) => one(pool, `${PROJECTS} WHERE p.id = $1`, [id]);
  const projectOptions = async () => {
    const [items, services] = await Promise.all([rows(pool, `SELECT id, name FROM items WHERE kind = 'download' ORDER BY sort`), rows(pool, `SELECT DISTINCT service FROM deploys WHERE service IS NOT NULL ORDER BY 1`)]);
    return { items, services: services.map((s) => s.service as string) };
  };
  app.get("/admin/projects", system, async (req, reply) => {
    const [projects, found] = await Promise.all([
      rows(pool, `${PROJECTS} ORDER BY array_position(ARRAY['active', 'paused', 'done'], p.status), p.name`),
      rows(pool, `SELECT DISTINCT ON (service) service, version, deployed_at FROM deploys WHERE service IS NOT NULL AND service NOT IN (SELECT service FROM projects) ORDER BY service, id DESC`),
    ]);
    return ctx.page(req, reply, V.projectList({ projects, found }));
  });
  const saveProject = (id: number | null) => async (req: FastifyRequest, reply: FastifyReply) => {
    const f = formOf(req);
    const errors: string[] = [];
    const v: Row = {
      name: str(f, "name", 60), summary: str(f, "summary", 200), status: pick(f, "status", V.PROJECT_STATUS), repo_url: url(f, "repo_url", "GitHub 저장소", errors), docs_url: url(f, "docs_url", "개발 문서", errors),
      site_url: url(f, "site_url", "서비스 주소", errors), service: str(f, "service", 80), item_id: uuid(f, "item_id"), note: str(f, "note", 4000),
    };
    if (!v.name) errors.unshift("이름을 입력해 주세요.");
    if (v.item_id && !(await one(pool, `SELECT 1 FROM items WHERE id = $1`, [v.item_id]))) errors.push("프로그램을 다시 골라 주세요.");
    if (!errors.length) {
      const cols = Object.keys(v);
      try {
        const saved = id
          ? await one(pool, `UPDATE projects SET ${cols.map((c, i) => `${c} = $${i + 1}`).join(", ")}, updated_at = now() WHERE id = $${cols.length + 1} RETURNING id`, [...Object.values(v), id])
          : await one(pool, `INSERT INTO projects (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, Object.values(v));
        if (!saved) return ctx.notFound(req, reply);
        await log(req, "project.save", saved.id, v.name);
        return reply.redirect(`/admin/projects/${saved.id}`, 303);
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
        errors.push("같은 이름이나 같은 서버 서비스를 쓰는 프로젝트가 이미 있습니다.");
      }
    }
    return ctx.page(req, reply.code(400), V.projectForm({ session: req.session!, project: { ...v, id }, ...(await projectOptions()), errors }));
  };
  app.get("/admin/projects/new", system, async (req, reply) => {
    const service = str(req.query as Form, "service", 80);
    return ctx.page(req, reply, V.projectForm({ session: req.session!, project: { service, name: service }, ...(await projectOptions()) }));
  });
  app.post("/admin/projects/new", system, saveProject(null));
  app.get("/admin/projects/:id", system, async (req, reply) => {
    const p = await project(idOf(req));
    if (!p) return ctx.notFound(req, reply);
    const [tasks, history, links] = await Promise.all([
      rows(pool, `SELECT * FROM project_tasks WHERE project_id = $1 ORDER BY array_position(ARRAY['doing', 'todo', 'done'], state), CASE WHEN state = 'done' THEN changed_at END DESC, id LIMIT 200`, [p.id]),
      rows(pool, `SELECT h.* FROM projects p CROSS JOIN LATERAL (${HISTORY}) h WHERE p.id = $1 ORDER BY h.deployed_at DESC, h.id DESC LIMIT 50`, [p.id]),
      rows(pool, `SELECT * FROM admin_links WHERE project_id = $1 ORDER BY sort, id`, [p.id]),
    ]);
    return ctx.page(req, reply, V.projectPage({ session: req.session!, project: p, tasks, history, links }));
  });
  app.get("/admin/projects/:id/edit", system, async (req, reply) => {
    const p = await project(idOf(req));
    return p ? ctx.page(req, reply, V.projectForm({ session: req.session!, project: p, ...(await projectOptions()) })) : ctx.notFound(req, reply);
  });
  app.post("/admin/projects/:id/edit", system, (req, reply) => (idOf(req) ? saveProject(idOf(req))(req, reply) : ctx.notFound(req, reply)));
  app.post("/admin/projects/:id/delete", system, async (req, reply) => {
    const gone = await one(pool, `DELETE FROM projects WHERE id = $1 RETURNING name`, [idOf(req)]);
    if (gone) await log(req, "project.delete", idOf(req), gone.name);
    return reply.redirect("/admin/projects", 303);
  });
  const back = (req: FastifyRequest, reply: FastifyReply, at: string) => reply.redirect(`/admin/projects/${idOf(req)}#${at}`, 303);
  app.post("/admin/projects/:id/tasks", system, async (req, reply) => {
    if (!(await project(idOf(req)))) return ctx.notFound(req, reply);
    const title = str(formOf(req), "title", 200);
    if (title) await pool.query(`INSERT INTO project_tasks (project_id, title) VALUES ($1, $2)`, [idOf(req), title]);
    return back(req, reply, "tasks");
  });
  app.post("/admin/projects/:id/tasks/:task", system, async (req, reply) => {
    await pool.query(`UPDATE project_tasks SET state = $3, changed_at = now() WHERE id = $1 AND project_id = $2`, [idOf(req, "task"), idOf(req), pick(formOf(req), "state", ["todo", "doing", "done"])]);
    return back(req, reply, "tasks");
  });
  app.post("/admin/projects/:id/tasks/:task/delete", system, async (req, reply) => {
    await pool.query(`DELETE FROM project_tasks WHERE id = $1 AND project_id = $2`, [idOf(req, "task"), idOf(req)]);
    return back(req, reply, "tasks");
  });
  app.post("/admin/projects/:id/deploys", system, async (req, reply) => {
    const p = await project(idOf(req));
    if (!p) return ctx.notFound(req, reply);
    const f = formOf(req);
    const [version, on] = [str(f, "version", 80), str(f, "deployed_on", 10)];
    if (version && isDate(on)) {
      await pool.query(`INSERT INTO deploys (project_id, version, deployed_at, note) VALUES ($1, $2, $3::date, $4)`, [p.id, version, on, str(f, "note", 200)]);
      await log(req, "project.deploy", p.id, `${p.name} ${version}`);
    }
    return back(req, reply, "deploys");
  });
  app.post("/admin/projects/:id/deploys/:deploy/delete", system, async (req, reply) => {
    // 서버에서 확인한 기록은 지우지 않는다
    const gone = await one(pool, `DELETE FROM deploys WHERE id = $1 AND project_id = $2 RETURNING version`, [idOf(req, "deploy"), idOf(req)]);
    if (gone) await log(req, "project.deploy_delete", idOf(req), gone.version);
    return back(req, reply, "deploys");
  });

  // ---------- 서버 상태 ----------
  app.get("/admin/server", system, async (req, reply) => {
    let status: ServerStatus | null = null;
    let error = "";
    try {
      status = await monitor.check();
    } catch (e) {
      if (!(e instanceof DiskError)) throw e;
      error = !disk.enabled ? "서버 에이전트가 연결되지 않았습니다." : e.status === 404 ? "서버에 설치된 에이전트가 서버 현황을 아직 지원하지 않습니다. 에이전트를 새 버전으로 설치하면 볼 수 있습니다." : e.message;
    }
    const [alerts, projects] = await Promise.all([monitor.alerts(), rows(pool, `SELECT id, service FROM projects WHERE service <> ''`)]);
    return ctx.page(req, status ? reply : reply.code(503), V.serverPage({ session: req.session!, status, error, alerts, projects }));
  });
  app.post("/admin/server/alerts/:id/ack", system, async (req, reply) => {
    const a = await one(pool, `UPDATE ops_alerts SET acked_at = now(), acked_by = $2 WHERE id = $1 AND resolved_at IS NULL AND acked_at IS NULL RETURNING title`, [idOf(req), req.session!.nickname || "운영자"]);
    if (a) await log(req, "alert.ack", idOf(req), a.title);
    return reply.redirect("/admin/server#alerts", 303);
  });
}
