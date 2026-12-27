// 초기 자료. 항목마다 한 번만 넣고 seeds 에 기록하므로, 다시 실행해도 중복되지 않고
// 관리자가 고치거나 지운 내용을 되돌리지 않는다.
import type pg from "pg";
import { tx, type Queryable } from "./db.ts";

const CATEGORIES = [
  ["making", "만든 이야기"],
  ["guide", "사용법"],
  ["news", "소식"],
];

interface ItemSeed {
  key: string;
  kind: "service" | "download";
  slug: string;
  name: string;
  tagline: string;
  description: string;
  published: boolean;
  [col: string]: string | boolean;
}

// 문구와 주소는 각 프로그램 저장소의 README·manifest 에서 확인한 것만 적는다.
// 주소나 이름을 확인하지 못한 것은 초안으로 두고 admin_note 에 이유를 남긴다.
const ITEMS: ItemSeed[] = [
  {
    key: "service:weather",
    kind: "service",
    slug: "weather",
    name: "이야기가 있는 날씨",
    tagline: "오늘 날씨를 지난날과 견주어 보는 날씨 카드",
    description: "기상청 관측과 예보를 바탕으로 오늘과 과거의 날씨를 카드로 넘겨 봅니다.\n\n- 어제 같은 시각, 최근 7일 기온과 비교\n- 지난주·작년·직접 고른 날짜와 겨루는 날씨 배틀\n- 복날과 24절기 무렵의 날씨 이야기",
    icon_path: "/assets/brand/services/weather.svg",
    public_url: "https://inal.nuni.co.kr/",
    mobile_support: "yes",
    pwa_support: "yes",
    published: true,
  },
  {
    key: "service:stock",
    kind: "service",
    slug: "stock",
    name: "이야기가 있는 스톡",
    tagline: "국내 주식을 살펴보고 공부하는 개인용 서비스",
    description: "장중 흐름을 관찰하고 모의로 검증하는 서비스입니다. 실제 주문이나 자동 매매 기능은 없습니다.",
    // 시세에서 나온 요약은 공개할 수 없어, 시세 없이 읽을 수 있는 관찰 방법만 적는다
    highlights: [
      "장 초반 고가를 넘는 순간 | 첫 5분 동안의 가장 높은 가격을 평소 2배가 넘는 거래와 함께 넘는지 봅니다. 거래가 늘지 않았다면 신호로 보지 않습니다.",
      "쉬었다가 다시 오르는 눌림목 | 3% 넘게 오른 뒤 거래가 줄며 쉬었다가 다시 오르는지 순서대로 확인합니다. 고점보다 4% 내려오면 무효로 봅니다.",
      "그날의 평균 가격, VWAP | 하루 동안 거래된 평균 가격을 아래에서 위로 넘는 때를 찾습니다. 줄곧 그 위에 있었다면 돌파가 아닙니다.",
      "고점 돌파에 실패한 모습 | 전날 고가를 넘었다가 10분 안에 다시 내려오는 흐름을 관찰합니다.",
    ].map((l) => `${l} |  | 설명용 조건이며 투자 권유가 아닙니다`).join("\n"),
    icon_path: "/assets/brand/services/stock.svg?v=7a5ab6aeb7",
    public_url: "https://stock.nuni.co.kr/",
    access_note: "누니 ID 로그인 후, 허용된 계정만 이용할 수 있습니다.",
    published: true,
  },
  {
    key: "service:gildam-studio",
    kind: "service",
    slug: "gildam-studio",
    name: "길담 스튜디오",
    tagline: "지도에서 코스를 그리고 GPX 기록을 다듬는 도구",
    description: "걷기·등산·자전거 코스를 지도에 그리고, 가지고 있는 GPX 기록을 고칩니다. GPX 파일은 브라우저 안에서 읽고 고칩니다. 길 따라 잇기를 쓸 때는 고른 지점의 좌표만 길담 서버로 보냅니다.",
    highlights: [
      "새 코스 그리기 | 지도에 지점을 찍으면 걷기·등산·자전거 길을 따라 이어 줍니다. 다 그린 코스는 GPX로 내려받습니다.",
      "GPX 기록 고치기 | 튀어 나간 점을 옮기거나 지우고, 필요한 구간만 남깁니다. 원본 파일은 바뀌지 않습니다.",
      "기록 비교 | 여러 번 다녀온 길의 고도와 속도를 한 그래프에서 견주어 봅니다.",
    ].join("\n"),
    icon_path: "/assets/brand/services/gildam.svg",
    public_url: "https://maps.nuni.co.kr/",
    published: true,
  },
  {
    key: "service:pops",
    kind: "service",
    slug: "pops",
    name: "누니 Pops",
    tagline: "좋아하는 팝송을 들으며 가사까지 외우는 앱",
    description: "기분에 맞는 묶음에서 노래를 골라 듣고, 마음에 드는 줄은 반복하고 가려 보며 외웁니다.",
    highlights: [
      "크리스마스 | Mariah Carey ‘All I Want for Christmas Is You’, Wham! ‘Last Christmas’",
      "비 오는 날 창가에서 | Adele ‘Set Fire to the Rain’, Fool's Garden ‘Lemon Tree’, Regina Spektor ‘On the Radio’",
      "아침을 여는 노래 | Pharrell Williams ‘Happy’, Owl City ‘Good Time’, Coldplay ‘Viva la Vida’",
      "운전하며 크게 따라 부르기 | Green Day ‘Basket Case’, Avril Lavigne ‘Sk8er Boi’, Maroon 5 ‘Moves Like Jagger’",
    ].join("\n"),
    icon_path: "/assets/brand/services/pops.svg?v=184c95a5eb",
    public_url: "https://pops.nuni.co.kr/",
    access_note: "누니 ID 로그인이 필요합니다.",
    mobile_support: "yes",
    published: true,
  },
  {
    key: "service:moa",
    kind: "service",
    slug: "moa",
    name: "누니 모아",
    tagline: "메모와 파일을 해시태그로 모아 두는 개인 보관함",
    description: "입력창 하나로 글, 사진, 파일, 표, 체크리스트를 적고 `#생활/여행` 같은 해시태그로 정리합니다. 모아에 적은 메모는 나만 볼 수 있고, 포탈의 공개 글과는 따로 보관됩니다.",
    icon_path: "/assets/brand/services/moa.svg?v=11250ab334",
    public_url: "https://moa.nuni.co.kr/",
    access_note: "누니 ID 로그인이 필요합니다. 가입이 제한될 수 있습니다.",
    mobile_support: "yes",
    pwa_support: "yes",
    published: true,
  },
  {
    key: "download:nuni-studio",
    kind: "download",
    slug: "nuni-studio",
    name: "누니 스튜디오",
    tagline: "한국어 화면으로 시작하는 Windows 동영상 편집기",
    description: "- 비디오·오디오·자막·효과 타임라인 편집\n- 자막 크기·색·위치와 글자 애니메이션\n- 필터·전환·스티커를 검색해서 적용\n- 720p·1080p MP4 내보내기",
    os: "Windows (x64)",
    admin_note: "설치 파일을 아직 등록하지 않았습니다. 저장소가 Studio 와 studio-v2 두 가지이니 배포할 쪽을 정한 뒤 버전을 등록하세요.",
    published: true,
  },
  {
    key: "download:pdf-compare",
    kind: "download",
    slug: "pdf-compare",
    name: "PDF 비교",
    tagline: "두 PDF에서 달라진 글자를 찾아 주는 Windows 프로그램",
    description: "- 지정한 영역만 골라 비교\n- 문서 전체를 쪽 단위로 비교하고 머리글·바닥글은 제외\n- 공백·줄바꿈·대소문자·특수문자를 비교할지 선택\n- PDF 보기, 분할·병합·쪽 편집\n\n글자를 추출할 수 있는 PDF를 비교합니다. 스캔 이미지의 글자를 읽는 기능(OCR)은 없습니다.",
    os: "Windows 10/11",
    admin_note: "프로그램 안의 이름은 nunidesk 입니다. 실제 배포 이름을 확인하고 설치 파일을 등록하세요.",
    published: true,
  },
  {
    key: "download:nunu-player",
    kind: "download",
    slug: "nunu-player",
    name: "nunu player",
    tagline: "매장에서 가진 음악과 영상을 끊김 없이 틀어 두는 플레이어",
    description: "- 마지막에 듣던 곡과 위치에서 이어서 재생\n- 요일과 시간을 정한 예약 재생\n- 곡 사이를 부드럽게 잇고 음량을 고르게 맞춤\n- LRC 가사와 SRT 자막 자동 표시\n\n내 컴퓨터에 있는 파일만 재생합니다.",
    icon_path: "/assets/brand/services/player.svg",
    os: "Windows 10/11 (x64)",
    install_guide: "Microsoft Edge WebView2 Runtime 이 필요합니다. 코드 서명을 하지 않은 프로그램이라 설치할 때 Windows SmartScreen 경고가 보일 수 있습니다.",
    admin_note: "설치 파일을 아직 등록하지 않았습니다.",
    published: true,
  },
];

// 처음 버전이 옮겨 넣었던 개발 소식. 공개 화면에서는 내리고 관리 화면에는 남긴다
const OLD_NEWS = ["news:weather-open", "news:player-open", "news:player-lyrics", "news:logo", "news:weather-gaps", "news:weather-rename"];
// 처음에는 주소를 몰라 초안으로 넣었다가, 열리는 것을 확인하고 공개한 서비스
const OPENED = ["service:gildam-studio", "service:pops"];

async function once(c: Queryable, key: string, fn: () => Promise<unknown>): Promise<number> {
  const r = await c.query(`INSERT INTO seeds (key) VALUES ($1) ON CONFLICT DO NOTHING`, [key]);
  if (!r.rowCount) return 0;
  await fn();
  return 1;
}

export async function seed(pool: pg.Pool, log: (m: string) => void = () => {}) {
  const added = await tx(pool, async (c) => {
    let n = 0;
    for (const [i, [slug, name]] of CATEGORIES.entries()) {
      n += await once(c, `category:${slug}`, () => c.query(`INSERT INTO categories (slug, name, sort) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [slug, name, i]));
    }
    for (const [i, { key, published, ...cols }] of ITEMS.entries()) {
      const row: Record<string, unknown> = { ...cols, seed_key: key, sort: i, status: published ? "published" : "draft" };
      const names = Object.keys(row);
      n += await once(c, key, () =>
        c.query(`INSERT INTO items (${names.join(", ")}) VALUES (${names.map((_, j) => `$${j + 1}`).join(", ")}) ON CONFLICT DO NOTHING`, Object.values(row)),
      );
    }
    n += await once(c, "retire:dev-news", () => c.query(`UPDATE posts SET status = 'hidden', version = version + 1 WHERE status = 'published' AND seed_key = ANY($1)`, [OLD_NEWS]));
    // 이미 있는 스톡 항목에는 대표 콘텐츠만 채운다. 운영자가 적은 것이 있으면 그대로 둔다
    n += await once(c, "highlights:service:stock", () =>
      c.query(`UPDATE items SET highlights = $1, updated_at = now() WHERE seed_key = 'service:stock' AND highlights = ''`, [ITEMS.find((i) => i.key === "service:stock")!.highlights]),
    );
    for (const { key, published: _published, ...cols } of ITEMS.filter((i) => OPENED.includes(i.key))) {
      // 운영자가 이미 고친 항목(version > 1)은 그대로 둔다
      const row = { admin_note: "", ...cols };
      const names = Object.keys(row);
      n += await once(c, `open:${key}`, () =>
        c.query(`UPDATE items SET ${names.map((k, j) => `${k} = $${j + 2}`).join(", ")}, status = 'published', updated_at = now() WHERE seed_key = $1 AND status = 'draft' AND version = 1`, [key, ...Object.values(row)]),
      );
    }
    return n;
  });
  if (added) log(`초기 자료 ${added}건 추가`);
}
