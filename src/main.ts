import { createApp } from "./app.ts";
import { loadConfig, type Config } from "./config.ts";
import { migrate } from "./migrate.ts";
import { seed } from "./seed.ts";

let cfg: Config;
try {
  cfg = loadConfig();
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
const { app, pool, ctx } = await createApp(cfg);
await migrate(pool, console.log);
await seed(pool, console.log);
await app.listen({ host: cfg.host, port: cfg.port });
ctx.monitor.start();
if (!cfg.oidc) app.log.warn("누니 ID 클라이언트가 설정되지 않아 로그인이 꺼져 있습니다");
for (const sig of ["SIGTERM", "SIGINT"] as const) process.once(sig, () => void app.close().then(() => process.exit(0)));
