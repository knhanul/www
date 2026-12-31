import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cookie from "@fastify/cookie";
import formbody from "@fastify/formbody";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import type pg from "pg";
import { isStaff } from "./auth/permissions.ts";
import { authRoutes } from "./auth/routes.ts";
import { loadSession, safeEqual, type Session } from "./auth/sessions.ts";
import type { Config } from "./config.ts";
import { sweepMemberImages } from "./content/community.ts";
import { sweepImages } from "./content/moa.ts";
import { createWeather, type WeatherSource } from "./content/weather.ts";
import { createPool } from "./db.ts";
import { createDiskAgent, type DiskAgent } from "./ops/disk.ts";
import { createMembers, type Members } from "./ops/members.ts";
import { createMetube, type Metube } from "./ops/metube.ts";
import { createArchive, type Archive } from "./lib/archive.ts";
import { createStorage, type Storage } from "./lib/storage.ts";
import { adminRoutes } from "./routes/admin.ts";
import { adminCommunityRoutes } from "./routes/admin-community.ts";
import { adminItemRoutes } from "./routes/admin-items.ts";
import { communityRoutes } from "./routes/community.ts";
import { diskRoutes } from "./routes/disk.ts";
import { mediaRoutes } from "./routes/media.ts";
import { memberRoutes } from "./routes/members.ts";
import { moaRoutes } from "./routes/moa.ts";
import { publicRoutes } from "./routes/public.ts";
import { toolRoutes } from "./routes/tools.ts";
import { youtubeAudioRoutes } from "./routes/youtube-audio.ts";
import { layout, type View } from "./views/layout.ts";
import { messagePage } from "./views/public.ts";

declare module "fastify" {
  interface FastifyRequest {
    session: Session | null;
  }
}

export interface Ctx {
  cfg: Config;
  pool: pg.Pool;
  storage: Storage;
  archive: Archive;
  weather: WeatherSource;
  members: Members;
  disk: DiskAgent;
  metube: Metube;
  /** 정적 파일 주소에 내용 해시를 붙인다 */
  asset(p: string): string;
  page(req: FastifyRequest, reply: FastifyReply, view: View): FastifyReply;
  notFound(req: FastifyRequest, reply: FastifyReply): FastifyReply;
}

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = path.join(ROOT, "public");
// 도구끼리 import 하는 파일에는 버전 표시가 붙지 않으므로 바뀌었는지 매번 확인하게 한다
const TOOLS_DIR = path.join(PUBLIC_DIR, "tools");
const PDFJS_DIR = path.join(ROOT, "node_modules/pdfjs-dist");
const FONT_DIR = path.join(ROOT, "node_modules/pretendard/dist/web/variable");

export async function createApp(cfg: Config) {
  const pool = createPool(cfg.databaseUrl);
  const app = Fastify({
    logger: cfg.log && {
      level: "info",
      // 로그인 코드가 들어 있을 수 있는 쿼리 문자열은 남기지 않는다
      serializers: { req: (r: FastifyRequest) => ({ method: r.method, path: String(r.url).split("?")[0] }) },
    },
    trustProxy: cfg.trustProxy,
    bodyLimit: 1024 * 1024,
    routerOptions: { ignoreTrailingSlash: true },
  });

  const hashes = new Map<string, string>();
  const asset = (p: string) => {
    let h = hashes.get(p);
    if (!h) {
      h = crypto.createHash("sha256").update(fs.readFileSync(path.join(PUBLIC_DIR, p))).digest("hex").slice(0, 10);
      hashes.set(p, h);
    }
    return `/assets/${p}?v=${h}`;
  };
  const ctx: Ctx = {
    cfg,
    pool,
    storage: createStorage(cfg.dataDir),
    archive: createArchive(cfg.releaseArchiveDir, (m) => app.log.warn(m)),
    members: createMembers(cfg.oidc),
    weather: createWeather(cfg.weatherUrl, (m) => app.log.warn(m)),
    disk: createDiskAgent(cfg.diskSocket),
    metube: createMetube(cfg.metubeUrl, (m) => app.log.warn(m)),
    asset,
    page: (req, reply, view) => {
      const personal = Boolean(req.session) || view.admin !== undefined;
      return reply
        .header("cache-control", personal ? "private, no-store" : "no-cache")
        .type("text/html; charset=utf-8")
        .send(layout(view, { cfg, asset, session: req.session, path: req.url.split("?")[0]! }).s);
    },
    notFound: (req, reply) => ctx.page(req, reply.code(404), messagePage("페이지를 찾을 수 없습니다", "주소가 바뀌었거나 공개를 마친 페이지입니다.", { href: "/", label: "홈으로" })),
  };

  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        // blob: 은 도구가 브라우저 안에서 만든 이미지다
        imgSrc: ["'self'", "data:", "blob:"],
        styleSrc: ["'self'"],
        scriptSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
        // 로그아웃 폼은 누니 ID 로 이어진다
        formAction: ["'self'", ...(cfg.oidc ? [new URL(cfg.oidc.issuer).origin] : [])],
      },
    },
    strictTransportSecurity: cfg.secure ? { maxAge: 31536000 } : false,
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
    xFrameOptions: { action: "deny" },
    crossOriginEmbedderPolicy: false,
  });
  await app.register(cookie);
  await app.register(formbody, { bodyLimit: 1024 * 1024 });
  await app.register(rateLimit, { global: false });
  await app.register(fastifyStatic, { root: PUBLIC_DIR, prefix: "/assets/", maxAge: "30d", index: false, setHeaders: (res, p) => void (path.dirname(p) === TOOLS_DIR && res.header("cache-control", "no-cache")) });
  // PDF 를 읽는 도구만 불러온다. 두 파일의 버전이 어긋나지 않게 늘 새로 확인한다
  await app.register(fastifyStatic, { root: PDFJS_DIR, prefix: "/assets/pdfjs/", maxAge: 0, index: false, decorateReply: false, allowedPath: (p) => /^\/(legacy\/build\/[\w.]+\.min\.mjs|wasm\/[\w.-]+)$/.test(p) });
  await app.register(fastifyStatic, { root: FONT_DIR, prefix: "/assets/fonts/", maxAge: "30d", index: false, decorateReply: false });

  app.decorateRequest("session", null);
  app.addHook("onRequest", async (req, reply) => {
    // PostgreSQL 이 받지 않는 NUL 이 든 주소는 어디에도 없는 주소다
    if (/%00/.test(req.url.split("?")[0]!)) return ctx.notFound(req, reply);
    if (req.url.startsWith("/assets/") || req.url === "/healthz" || req.routeOptions.config.keyAuth || req.routeOptions.config.anonymous) return;
    req.session = await loadSession(pool, cfg, req);
    // 관리 화면과 관리 API 는 여기서 한 번 막고, 권한별 검사는 각 경로에서 한다
    if (/^\/admin(\/|\?|$)/i.test(req.url)) {
      if (!req.session) {
        if (req.method !== "GET") return reply.code(401).send({ error: "login_required" });
        return reply.redirect(`/auth/nuni/login?next=${encodeURIComponent(req.url)}`, 303);
      }
      if (!isStaff(req.session)) return ctx.page(req, reply.code(403), messagePage("관리 권한이 없습니다", "이 화면은 운영자만 볼 수 있습니다.", { href: "/", label: "홈으로" }));
    }
  });
  // 상태를 바꾸는 요청은 모두 같은 출처 + 세션 CSRF 토큰을 확인한다. 쿠키를 쓰지 않는 모아·운영 API 는 연결 키로, 로그인 없이 쓰는 도구는 출처로 확인한다
  app.addHook("preHandler", async (req, reply) => {
    if (req.method === "GET" || req.method === "HEAD" || req.is404 || req.routeOptions.config.keyAuth || req.routeOptions.config.anonymous) return;
    if (!req.session) {
      // 글을 쓰는 사이 로그인이 끝난 사람에게는 쓴 글을 살릴 방법을 알려 준다
      if (!String(req.headers.accept ?? "").includes("text/html")) return reply.code(401).send({ error: "login_required" });
      return ctx.page(req, reply.code(401), messagePage("로그인이 끝났습니다", "뒤로 가기를 누르면 쓰던 글이 남아 있습니다. 글을 복사해 둔 뒤 다시 로그인해 주세요.", { href: "/auth/nuni/login", label: "로그인" }));
    }
    const token = req.headers["x-csrf-token"] ?? (req.body as Record<string, unknown> | undefined)?._csrf;
    if (req.headers.origin !== cfg.publicOrigin || !safeEqual(token, req.session.csrf)) {
      return ctx.page(req, reply.code(403), messagePage("요청을 처리하지 못했습니다", "화면을 새로 고친 뒤 다시 시도해 주세요."));
    }
  });

  app.setNotFoundHandler((req, reply) => ctx.notFound(req, reply));
  app.setErrorHandler((e: Error & { statusCode?: number }, req, reply) => {
    const status = e.statusCode && e.statusCode >= 400 && e.statusCode < 500 ? e.statusCode : 500;
    if (status === 500) req.log.error({ err: e }, "unhandled");
    // 너무 큰 파일은 나머지를 기다리지 않고 연결을 끊는다
    if (status === 413) reply.header("connection", "close");
    if (status === 429) return ctx.page(req, reply.code(429), messagePage("요청이 너무 많습니다", "잠시 후 다시 시도해 주세요."));
    if (String(req.headers.accept ?? "").includes("application/json")) return reply.code(status).send({ error: status === 500 ? "처리하지 못했습니다. 잠시 후 다시 시도해 주세요." : e.message });
    return ctx.page(req, reply.code(status), messagePage(status === 500 ? "일시적인 오류가 생겼습니다" : "요청을 처리하지 못했습니다", "잠시 후 다시 시도해 주세요.", { href: "/", label: "홈으로" }));
  });

  app.get("/healthz", async (_req, reply) => {
    try {
      await pool.query("SELECT 1");
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });

  authRoutes(app, ctx);
  publicRoutes(app, ctx);
  toolRoutes(app, ctx);
  youtubeAudioRoutes(app, ctx);
  mediaRoutes(app, ctx);
  adminRoutes(app, ctx);
  adminItemRoutes(app, ctx);
  memberRoutes(app, ctx);
  communityRoutes(app, ctx);
  adminCommunityRoutes(app, ctx);
  moaRoutes(app, ctx);
  diskRoutes(app, ctx);

  const cleanup = setInterval(() => {
    void pool.query(`DELETE FROM sessions WHERE expires_at < now()`).catch(() => {});
    for (const sweep of [sweepImages, sweepMemberImages]) void sweep(pool, ctx.storage).catch((e: Error) => app.log.warn(`image sweep failed: ${e.message}`));
  }, 6 * 3600_000);
  cleanup.unref();
  app.addHook("onClose", async () => {
    clearInterval(cleanup);
    ctx.metube.close();
    await pool.end();
  });
  return { app, pool, ctx };
}
