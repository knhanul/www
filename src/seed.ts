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
    public_url: "https://stock.nuni.co.kr/",
    access_note: "누니 ID 로그인 후, 허용된 계정만 이용할 수 있습니다.",
    published: true,
  },
  {
    key: "service:gildam-studio",
    kind: "service",
    slug: "gildam-studio",
    name: "길담 스튜디오",
    tagline: "길 위의 기록을 지도에서 다루는 도구",
    description: "",
    admin_note: "공개 주소를 확인하지 못했습니다. 길담 지도(https://maps.nuni.co.kr/)가 이 서비스인지 확인한 뒤 주소를 넣고 공개하세요.",
    published: false,
  },
  {
    key: "service:pops",
    kind: "service",
    slug: "pops",
    name: "누니 Pops",
    tagline: "좋아하는 팝송을 들으며 가사까지 외우는 앱",
    description: "기분에 맞는 묶음에서 노래를 골라 듣고, 마음에 드는 줄은 반복하고 가려 보며 외웁니다.",
    icon_path: "/assets/brand/services/pops.svg",
    public_url: "https://pops.nuni.co.kr/",
    mobile_support: "yes",
    admin_note: "저장소 README 에 이 주소가 예시라고 적혀 있습니다. 실제로 열리는지, 앱 설치가 되는지 확인한 뒤 공개하세요.",
    published: false,
  },
  {
    key: "service:moa",
    kind: "service",
    slug: "moa",
    name: "누니 모아",
    tagline: "메모와 파일을 해시태그로 모아 두는 개인 보관함",
    description: "입력창 하나로 글, 사진, 파일, 표, 체크리스트를 적고 `#생활/여행` 같은 해시태그로 정리합니다. 모아에 적은 메모는 나만 볼 수 있고, 포탈의 공개 글과는 따로 보관됩니다.",
    icon_path: "/assets/brand/services/moa.svg",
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

// 지금 운영 중인 홈페이지의 소식 (이미 공개된 글)
const NEWS: { key: string; slug: string; date: string; title: string; body: string; item?: string }[] = [
  {
    key: "news:weather-open",
    slug: "weather-hub-open",
    date: "2026-09-18T09:00+09:00",
    title: "기상허브를 weather.nuni.co.kr에서 운영하기 시작했습니다",
    body: "기상청 공식 ASOS 관측 자료를 한 곳에서 수집하고, 업무시스템은 허브의 조회 API만 호출하는 구조입니다.\n\n<https://weather.nuni.co.kr>",
  },
  {
    key: "news:player-open",
    slug: "player-source-open",
    date: "2026-09-20T09:00+09:00",
    title: "nuni player 소스를 공개했습니다",
    body: "카페·피트니스센터·아파트 커뮤니티 시설에서 로컬 음악/동영상 파일을 끊김 없이 틀어 두기 위한 Windows 프로그램입니다.\n\n<https://github.com/knhanul/nuniplayer>",
    item: "download:nunu-player",
  },
  {
    key: "news:player-lyrics",
    slug: "player-lyrics",
    date: "2026-09-24T09:00+09:00",
    title: "nuni player에 가사·자막 표시 기능을 추가했습니다",
    body: "음악과 같은 이름의 LRC 가사, 동영상과 같은 이름의 SRT 자막 파일을 자동으로 인식해 표시합니다. 가사·자막은 사용자가 가진 로컬 파일만 읽습니다.",
    item: "download:nunu-player",
  },
  {
    key: "news:logo",
    slug: "nuni-logo",
    date: "2026-09-26T09:00+09:00",
    title: "nuni 공식 로고와 앱 아이콘을 공개했습니다",
    body: "영문·한글 로고와 앱 아이콘을 기본(블루)과 오렌지 두 가지 테마로 정리해 공개했습니다. SVG·PNG와 Windows용 ICO, 44·50·150·300px 규격을 함께 제공합니다.\n\n<https://github.com/knhanul/Logo>",
  },
  {
    key: "news:weather-gaps",
    slug: "weather-hub-gaps",
    date: "2026-09-26T10:00+09:00",
    title: "기상허브에 관측지점별 미적재 현황과 자료수집 화면을 추가했습니다",
    body: "관측지점별로 저장되지 않은 시각·날짜를 구간으로 보여 주고, 필요한 구간만 골라 수집할 수 있습니다. 조회와 자료수집 메뉴를 나누고, 대시보드에 지점·기간 선택과 기온/강수 그래프, 지점별 상태 카드를 더했습니다.",
  },
  {
    key: "news:weather-rename",
    slug: "nuni-weather-rename",
    date: "2026-09-26T11:00+09:00",
    title: "기상허브가 누니날씨로 이름을 바꾸고 새 디자인을 적용했습니다",
    body: "weather.nuni.co.kr의 기상데이터 플랫폼 이름을 누니날씨(nuni weather)로 바꿨습니다. nuni 앱 아이콘과 영문·한글 로고를 넣고, 화면 색을 nuni 블루로 새로 맞췄습니다. 주소와 기능, 업무시스템용 API는 그대로입니다.",
  },
];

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
    for (const p of NEWS) {
      n += await once(c, p.key, async () => {
        await c.query(
          `INSERT INTO posts (slug, title, body, category_id, status, published_at, updated_at, seed_key)
           VALUES ($1, $2, $3, (SELECT id FROM categories WHERE slug = 'news'), 'published', $4, $4, $5) ON CONFLICT DO NOTHING`,
          [p.slug, p.title, p.body, p.date, p.key],
        );
        if (p.item) await c.query(`INSERT INTO post_items (post_id, item_id) SELECT p.id, i.id FROM posts p, items i WHERE p.seed_key = $1 AND i.seed_key = $2`, [p.key, p.item]);
      });
    }
    return n;
  });
  if (added) log(`초기 자료 ${added}건 추가`);
}
