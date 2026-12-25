// 화면 확인용 예시 자료. npm run demo 에서만 넣는다. 화면 캡처는 지금 홈페이지에 공개된 실제 프로그램 화면이다.
import { sampleReport } from "./fake-openclaw.ts";
import type { Report } from "../src/ops/openclaw.ts";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type pg from "pg";
import { addComment, addReport, createContribution, review, setComment, type ContributionKind } from "../src/content/community.ts";
import { createPost } from "../src/content/posts.ts";
import { one } from "../src/db.ts";
import type { Storage } from "../src/lib/storage.ts";

const NOTE = "> 화면을 확인하려고 넣은 예시 글입니다.\n\n";

interface Sample {
  slug: string;
  title: string;
  summary?: string;
  category: string;
  tags: string[];
  part?: number;
  cover?: string;
  item?: string;
  daysAgo: number;
  body: string;
}
const POSTS: Sample[] = [
  {
    slug: "play-music-all-day",
    title: "매장 음악을 하루 종일 끊기지 않게 틀어 두려면",
    summary: "문 여는 시간에 저절로 켜지고, 닫는 시간에 멈추게 만드는 순서를 정리했습니다.",
    category: "guide",
    tags: ["음악", "매장", "Windows"],
    cover: "player",
    item: "nunu-player",
    daysAgo: 1,
    body: "매장에서는 노래가 멈춘 사실을 손님이 먼저 알게 됩니다. nunu player는 한 번 정해 두면 손댈 일이 없도록 만든 프로그램입니다.\n\n## 폴더부터 고릅니다\n\n음악이 든 폴더를 고르면 재생목록이 만들어집니다. 같은 폴더를 다시 고르면 전에 정해 둔 순서와 빼 둔 곡이 그대로 남습니다.\n\n## 시간을 정합니다\n\n요일과 시작·종료 시각을 넣으면 그 시간에 재생하고 멈춥니다.\n\n| 구분 | 시작 | 종료 |\n|---|---|---|\n| 평일 | 09:00 | 21:00 |\n| 주말 | 10:00 | 20:00 |\n\n## 곡 사이를 다듬습니다\n\n- 크로스페이드는 0초, 3초, 5초, 10초에서 고릅니다.\n- 곡마다 다른 음량을 고르게 맞춥니다. 원본 파일은 바꾸지 않습니다.\n\n## 안내방송이 필요할 때\n\n음악을 줄였다가 방송이 끝나면 듣던 자리로 돌아옵니다.",
  },
  {
    slug: "compare-two-pdfs",
    title: "PDF 두 문서를 비교하는 방법",
    summary: "눈으로 훑는 대신, 달라진 글자만 골라 봅니다.",
    category: "guide",
    tags: ["PDF", "문서"],
    part: 1,
    item: "pdf-compare",
    daysAgo: 2,
    body: "고친 문서를 다시 받으면 어디가 바뀌었는지부터 찾게 됩니다. PDF 비교는 두 문서의 글자를 뽑아 다른 곳을 표시합니다.\n\n## 전체 비교와 영역 비교\n\n**전체 비교**는 쪽 단위로 끝까지 살핍니다. **영역 비교**는 표 하나, 조항 하나처럼 고른 부분만 봅니다.\n\n1. 두 PDF를 엽니다.\n2. 비교 방식을 고릅니다.\n3. 결과 목록에서 달라진 곳을 누릅니다.\n\n## 스캔한 문서는 비교할 수 없습니다\n\n그림으로 된 PDF에서는 글자를 뽑을 수 없습니다. 글자를 마우스로 긁어 선택할 수 있는 문서인지 먼저 확인하세요.",
  },
  {
    slug: "skip-header-footer",
    title: "머리글과 쪽 번호는 빼고 비교하기",
    category: "guide",
    tags: ["PDF"],
    part: 2,
    item: "pdf-compare",
    daysAgo: 3,
    body: "쪽마다 들어 있는 날짜와 번호까지 비교하면 결과가 온통 표시로 가득합니다.\n\n전체 비교 화면에서 위아래 영역을 드래그하면 그 부분을 빼고 비교합니다.",
  },
  {
    slug: "spaces-and-line-breaks",
    title: "띄어쓰기와 줄바꿈까지 엄격하게 볼 때",
    category: "guide",
    tags: ["PDF"],
    part: 3,
    item: "pdf-compare",
    daysAgo: 4,
    body: "기본 설정은 공백과 줄바꿈 차이를 무시합니다. 원고 교정처럼 그 차이가 중요할 때는 비교 조건을 **엄격한 텍스트 비교**로 바꿉니다.",
  },
  {
    slug: "show-missing-data-as-is",
    title: "비어 있는 날씨 자료를 0으로 채우지 않은 이유",
    summary: "관측하지 못한 비와 오지 않은 비는 다릅니다.",
    category: "making",
    tags: ["날씨", "자료"],
    cover: "gaps",
    item: "weather",
    daysAgo: 6,
    body: "강수 자료가 비어 있을 때 0으로 채우면 그래프는 매끈해집니다. 대신 ‘비가 오지 않았다’는 틀린 이야기를 하게 됩니다.\n\n그래서 관측값이 없는 구간은 빈 채로 보여 주고, 어느 시각이 비었는지 따로 모아 볼 수 있게 했습니다.",
  },
  {
    slug: "long-title-sample",
    title: "제목이 아주 길어도 작은 화면에서 잘리지 않고 끝까지 읽을 수 있는지 확인하려고 일부러 길게 적은 글",
    category: "making",
    tags: ["화면"],
    cover: "dashboard",
    daysAgo: 8,
    body: "긴 제목과 긴 주소 https://www.example.com/a/very/long/path/that/should/wrap/instead/of/overflowing/the/screen 가 화면을 벗어나지 않는지 봅니다.\n\n```\nconst 긴_코드_줄 = '가로로 넘치는 코드는 이 상자 안에서만 옆으로 움직입니다. 화면 전체가 움직이면 안 됩니다.';\n```",
  },
];

export async function demoSeed(pool: pg.Pool, storage: Storage) {
  if (await one(pool, `SELECT 1 FROM seeds WHERE key = 'demo'`)) return;
  const image = async (file: string) => {
    const id = crypto.randomUUID();
    const img = await storage.saveImage(id, fs.readFileSync(path.join(import.meta.dirname, "samples", file)));
    await pool.query(`INSERT INTO assets (id, filename, mime, size, width, height, sha256) VALUES ($1, $2, 'image/webp', $3, $4, $5, $6)`, [id, file, img.size, img.width, img.height, img.sha256]);
    return id;
  };
  const covers: Record<string, string> = { player: await image("nuniplayer-main.webp"), gaps: await image("weather-gaps.webp"), dashboard: await image("weather-dashboard.webp") };
  const user = await one(pool, `INSERT INTO users (nuni_sub, nickname, platform_admin) VALUES ('00000000-0000-7000-8000-000000000001', '누니', true) ON CONFLICT (nuni_sub) DO UPDATE SET nickname = '누니' RETURNING id`);
  const series = await one(pool, `INSERT INTO series (slug, title, description, is_public) VALUES ('pdf', 'PDF 비교 제대로 쓰기', '두 문서에서 달라진 글자를 빠르게 찾는 방법을 세 편으로 나눠 적었습니다.', true) RETURNING id`);
  const idOf = async (sql: string, v?: string) => (v ? ((await one(pool, sql, [v]))?.id ?? null) : null);

  for (const p of POSTS) {
    const itemId = await idOf(`SELECT id FROM items WHERE slug = $1`, p.item);
    const id = await createPost(pool, user!.id, {
      slug: p.slug, title: p.title, summary: p.summary ?? "", body: NOTE + p.body, coverId: p.cover ? covers[p.cover]! : null,
      categoryId: await idOf(`SELECT id FROM categories WHERE slug = $1`, p.category), seriesId: p.part ? series!.id : null, seriesNo: p.part ?? null,
      authorName: "누니", allowComments: true, tags: p.tags, itemIds: itemId ? [itemId] : [],
    });
    await pool.query(`UPDATE posts SET status = 'published', published_at = now() - make_interval(days => $2) WHERE id = $1`, [id, p.daysAgo]);
  }
  const base = { summary: "", coverId: null, categoryId: null, seriesId: null, seriesNo: null, authorName: "누니", allowComments: true, tags: [], itemIds: [] };
  await createPost(pool, user!.id, { ...base, slug: "draft-sample", title: "아직 쓰고 있는 글", body: `${NOTE}초안은 운영자에게만 보입니다.` });
  const later = await createPost(pool, user!.id, { ...base, slug: "scheduled-sample", title: "다음 주에 공개할 글", body: `${NOTE}예약한 시각이 되면 저절로 보입니다.` });
  await pool.query(`UPDATE posts SET status = 'published', published_at = date_trunc('day', now()) + interval '7 days 9 hours' WHERE id = $1`, [later]);

  const player = await idOf(`SELECT id FROM items WHERE slug = $1`, "nunu-player");
  await pool.query(`INSERT INTO item_shots (item_id, asset_id, alt) VALUES ($1, $2, '왼쪽에 영상과 재생 단추, 오른쪽에 재생목록이 있는 nunu player 화면')`, [player, covers.player]);
  await pool.query(`INSERT INTO asset_refs (asset_id, item_id) VALUES ($1, $2)`, [covers.player, player]);

  // 받기 단추를 확인할 예시 버전. 실제 프로그램이 아니다
  const pdf = await idOf(`SELECT id FROM items WHERE slug = $1`, "pdf-compare");
  const release = await one(pool, `INSERT INTO releases (item_id, version, changelog, status, published_at) VALUES ($1, '0.0.0-demo', '화면 확인용 예시 파일입니다. 실제 프로그램이 아닙니다.', 'published', now()) RETURNING id`, [pdf]);
  const fileId = crypto.randomUUID();
  const file = await storage.saveRelease(fileId, "demo-only.zip", Readable.from([Buffer.from("PK\x03\x04demo", "latin1")]), 1024);
  await pool.query(`INSERT INTO release_files (id, release_id, filename, size, sha256, verified_at) VALUES ($1, $2, 'demo-only.zip', $3, $4, now())`, [fileId, release!.id, file.size, file.sha256]);
  await pool.query(`UPDATE items SET current_release_id = $2 WHERE id = $1`, [pdf, release!.id]);
  await demoCommunity(pool);
  await demoOps(pool);
  await demoAi(pool);
  await pool.query(`INSERT INTO seeds (key) VALUES ('demo')`);
}

/** 회원 글: 공개, 답변, 수정 요청, 검토 대기, 운영자만 보기와 댓글·신고 */
async function demoCommunity(pool: pg.Pool) {
  const member = async (n: number, name: string) =>
    (await one(pool, `INSERT INTO users (nuni_sub, nickname) VALUES ($1, $2) ON CONFLICT (nuni_sub) DO UPDATE SET nickname = $2 RETURNING id`, [`00000000-0000-7000-8000-00000000000${n}`, name]))!.id as string;
  const [a, b] = [await member(5, "회원"), await member(6, "산책하는사람")];
  const item = async (slug: string) => (await one(pool, `SELECT id FROM items WHERE slug = $1`, [slug]))!.id as string;
  const add = async (user: string, kind: ContributionKind, slug: string, title: string, body: string, isPrivate = false) =>
    (await createContribution(pool, user, { kind, itemId: await item(slug), title, body: NOTE + body, isPrivate }))!;

  const cafe = await add(b, "story", "nunu-player", "작은 카페에서 한 달 동안 써 봤습니다", "아침마다 음악을 켜는 일을 자주 잊어서 시간 예약을 걸어 두었습니다. 한 달 동안 손댄 일이 두 번뿐입니다.\n\n- 평일과 주말 시간을 따로 정할 수 있어 편했습니다.\n- 곡마다 음량이 달라 신경 쓰였는데 고르게 들립니다.");
  const scan = await add(a, "question", "pdf-compare", "스캔한 계약서도 비교할 수 있나요?", "종이로 받은 계약서를 스캔해 두었습니다. 이런 PDF도 비교할 수 있는지 궁금합니다.");
  await review(pool, cafe, 1, "publish", { answer: "", note: "" });
  await review(pool, scan, 1, "publish", { answer: "그림으로 된 PDF에서는 글자를 뽑을 수 없어 비교하지 못합니다. 글자를 마우스로 긁어 선택할 수 있는 문서인지 먼저 확인해 주세요.", note: "" });
  await review(pool, await add(a, "idea", "weather", "지난주와 비교해 보고 싶어요", "좋아요"), 1, "return", { answer: "", note: "어떤 화면에서 무엇을 비교하고 싶은지 조금 더 적어 주세요." });
  await add(a, "bug", "nunu-player", "예약 시간이 지나도 재생되지 않습니다", "평일 09:00으로 예약했는데 오늘은 켜지지 않았습니다. Windows 11을 쓰고, 어젯밤에 절전 모드로 들어갔습니다. 연락은 010-0000-0000 으로 주세요.");
  await add(b, "bug", "weather", "로그인하면 다른 화면으로 갑니다", "자세한 내용은 운영자만 봐 주세요.", true);

  const post = (await one(pool, `SELECT id FROM posts WHERE slug = 'play-music-all-day'`))!.id as string;
  const admin = (await one(pool, `SELECT id FROM users WHERE platform_admin LIMIT 1`))!.id as string;
  await setComment(pool, (await addComment(pool, b, false, "post", post, "안내방송 뒤에 듣던 자리로 돌아오는 점이 좋네요.\n크로스페이드는 5초로 쓰고 있습니다."))!, "public");
  await addComment(pool, admin, true, "post", post, "써 보신 이야기를 남겨 주셔서 고맙습니다.");
  await addComment(pool, a, false, "post", post, "주말 시간도 따로 정할 수 있나요?");
  const ad = (await addComment(pool, a, false, "contribution", cafe, "매장 음악은 여기서 싸게 하세요 https://ad.example"))!;
  await setComment(pool, ad, "public");
  await addReport(pool, b, "comment", ad, "spam", "글과 상관없는 광고입니다.");
}

/** 관리 링크와 프로젝트. 이름과 주소는 모두 예시다 */
async function demoOps(pool: pg.Pool) {
  const id = (await one(
    pool,
    `INSERT INTO projects (name, summary, service, repo_url, docs_url, site_url, note) VALUES ('예시 앱', '화면을 확인하려고 넣은 예시 프로젝트', 'sample-app', 'https://github.com/example/sample-app', 'https://docs.example.com/sample-app', 'https://app.example.com/', '배포 전에 백업부터 확인한다.\n화면은 휴대폰에서 한 번 더 본다.') RETURNING id`,
  ))!.id as number;
  await pool.query(`INSERT INTO projects (name, summary, status, item_id) VALUES ('예시 프로그램', '설치 파일로 배포하는 프로그램', 'paused', (SELECT id FROM items WHERE slug = 'pdf-compare'))`);
  await pool.query(`INSERT INTO project_tasks (project_id, title, state) VALUES ($1, '긴 제목도 휴대폰 화면에서 잘리지 않고 끝까지 읽히는지 확인하기', 'doing'), ($1, '로그인 화면 문구 고치기', 'todo'), ($1, '백업 시간 옮기기', 'done')`, [id]);
  await pool.query(`INSERT INTO deploys (service, version, deployed_at) VALUES ('sample-app', $1, now() - interval '4 days')`, ["b".repeat(40)]);
  await pool.query(`INSERT INTO deploys (project_id, version, deployed_at, note) VALUES ($1, '0.9', now() - interval '40 days', '처음 공개')`, [id]);
  await pool.query(
    `INSERT INTO admin_links (title, url, category, project_id, note, favorite, sort) VALUES
      ('예시 콘솔', 'https://console.example.com/', '서버', NULL, '용량과 요금 확인', true, 1), ('공유기', 'http://192.168.0.1/', '집', NULL, '집 안에서만 열림', false, 2),
      ('오류 기록', 'https://logs.example.com/projects/sample-app/a-very-long-path-to-check-the-layout/errors?range=7d', '서버', $1, '', false, 3), ('도메인 관리', 'https://dns.example.com/', '서버', NULL, '', false, 4)`,
    [id],
  );
}

/** OpenClaw 두 곳과 AI 작업. 이름과 값은 모두 예시다 */
async function demoAi(pool: pg.Pool) {
  const connection = async (name: string, purpose: string, report: Report) =>
    (await one(pool, `INSERT INTO ai_connections (name, purpose, manage_url, last_seen_at, reported_at, report) VALUES ($1, $2, 'https://openclaw.example.com/', now(), now(), $3) RETURNING id`, [name, purpose, JSON.stringify(report)]))!.id as number;
  const mine = await connection("예시 개인 맥", "personal", sampleReport());
  const talk = await connection("예시 상담 톡", "service", sampleReport(Date.now(), { auth: [{ id: "google", state: "static", expiresAt: null, windows: [] }], jobs: [], actions: [] }));
  await pool.query(`UPDATE ai_accounts SET connection_id = $1, enabled = provider = 'grok'`, [mine]);
  const add = async (name: string, billing: string, audience: string, at: number | null, provider: string) => (await one(pool, `INSERT INTO ai_accounts (name, provider, billing, audience, connection_id, auth_provider, enabled) VALUES ($1, 'gemini', $2, $3, $4, $5, true) RETURNING id`, [name, billing, audience, at, provider]))!.id as number;
  const free = await add("Gemini 무료 API", "free", "service", talk, "google");
  const paid = await add("Gemini 유료 API", "paid", "service", talk, "google");
  const task = (await one(pool, `INSERT INTO ai_tasks (key, name, audience, enabled, daily_limit, allow_paid, monthly_budget, call_cap) VALUES ('sample-answer', '예시 질문 답변', 'service', true, 100, true, 5, 0.05) RETURNING id`))!.id as number;
  await pool.query(`INSERT INTO ai_routes VALUES ($1, 0, $2, 'example-model-lite'), ($1, 1, $3, 'example-model-pro')`, [task, free, paid]);
  await pool.query(`INSERT INTO ai_tasks (key, name, audience, daily_limit) VALUES ('sample-summary', '예시 하루 요약', 'personal', 5)`);
  const run = ([n, state, reason, cost, account]: readonly [number, string, string, number, number | null]) =>
    pool.query(`INSERT INTO ai_runs (task_id, connection_id, request, attempt, account_id, model, paid, state, reason, cost, created_at, finished_at) VALUES ($1, $2, $3, 1, $4, $5, $6, $7, $8, $9, now() - interval '1 minute' * $10, now())`, [task, talk, `sample-${n}`, account, account ? (account === paid ? "example-model-pro" : "example-model-lite") : "", account === paid, state, reason, cost, n]);
  for (const r of [[1, "done", "", 0, free], [2, "failed", "rate_limit", 0, free], [3, "done", "", 0.031, paid], [4, "blocked", "budget", 0, null]] as const) await run(r);
  await pool.query(`INSERT INTO ai_commands (connection_id, action, target, label, state, requested_by, message, sent_at, finished_at) VALUES ($1, 'cron.run', 'job-morning', '아침 요약', 'done', '누니', '실행을 시작했습니다', now(), now())`, [mine]);
}
