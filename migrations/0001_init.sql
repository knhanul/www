-- 누니 포탈 초기 스키마 (00~03단계)
CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nuni_sub       uuid NOT NULL UNIQUE,              -- 누니 ID 의 sub. 이메일·비밀번호는 저장하지 않는다
  nickname       text,
  brand_role     text NOT NULL DEFAULT 'customer',
  platform_admin boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_login_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash  text PRIMARY KEY,                     -- 쿠키 값의 SHA-256
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf        text NOT NULL,
  perms       text[] NOT NULL DEFAULT '{}',
  id_token    text,                                 -- 통합 로그아웃 hint 용
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX sessions_expires ON sessions (expires_at);

CREATE TABLE assets (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  filename    text NOT NULL,
  mime        text NOT NULL,
  size        bigint NOT NULL,
  width       int NOT NULL,
  height      int NOT NULL,
  sha256      text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE categories (
  id    serial PRIMARY KEY,
  slug  text NOT NULL UNIQUE,
  name  text NOT NULL UNIQUE,
  sort  int NOT NULL DEFAULT 0
);

CREATE TABLE series (
  id           serial PRIMARY KEY,
  slug         text NOT NULL UNIQUE,
  title        text NOT NULL,
  description  text NOT NULL DEFAULT '',
  is_public    boolean NOT NULL DEFAULT false,
  sort         int NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE posts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug            text NOT NULL UNIQUE,
  title           text NOT NULL,
  summary         text NOT NULL DEFAULT '',
  body            text NOT NULL DEFAULT '',         -- 마크다운 원문
  cover_id        uuid REFERENCES assets(id) ON DELETE SET NULL,
  category_id     int REFERENCES categories(id) ON DELETE SET NULL,
  series_id       int REFERENCES series(id) ON DELETE SET NULL,
  series_no       int,
  author_id       uuid REFERENCES users(id) ON DELETE SET NULL,
  author_name     text NOT NULL DEFAULT '누니',
  allow_comments  boolean NOT NULL DEFAULT true,
  -- 예약은 published + 미래의 published_at 이다. 공개 여부를 시각으로 판단하므로 예약 작업이 따로 필요 없다.
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'hidden')),
  published_at    timestamptz,
  seed_key        text UNIQUE,
  version         int NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'published' OR published_at IS NOT NULL)
);
CREATE INDEX posts_public ON posts (published_at DESC) WHERE status = 'published';
CREATE INDEX posts_series ON posts (series_id, series_no);

-- 공개한 뒤 주소를 바꿔도 예전 주소가 새 주소로 이어진다
CREATE TABLE post_slugs (
  slug     text PRIMARY KEY,
  post_id  uuid NOT NULL REFERENCES posts(id) ON DELETE CASCADE
);

CREATE TABLE post_tags (
  post_id  uuid NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  tag      text NOT NULL,
  PRIMARY KEY (post_id, tag)
);
CREATE INDEX post_tags_tag ON post_tags (tag);

-- 서비스와 다운로드 프로그램
CREATE TABLE items (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind                text NOT NULL CHECK (kind IN ('service', 'download')),
  slug                text NOT NULL,
  name                text NOT NULL,
  tagline             text NOT NULL DEFAULT '',
  description         text NOT NULL DEFAULT '',     -- 마크다운
  icon_path           text,                         -- 저장소에 들어 있는 공식 로고 (/assets/...)
  icon_id             uuid REFERENCES assets(id) ON DELETE SET NULL,
  access_note         text NOT NULL DEFAULT '',
  contact_url         text NOT NULL DEFAULT '',
  -- 서비스
  public_url          text NOT NULL DEFAULT '',
  mobile_support      text NOT NULL DEFAULT 'unknown' CHECK (mobile_support IN ('unknown', 'yes', 'no')),
  pwa_support         text NOT NULL DEFAULT 'unknown' CHECK (pwa_support IN ('unknown', 'yes', 'no')),
  install_url         text NOT NULL DEFAULT '',
  -- 다운로드
  os                  text NOT NULL DEFAULT '',
  install_guide       text NOT NULL DEFAULT '',     -- 마크다운
  terms               text NOT NULL DEFAULT '',     -- 마크다운
  current_release_id  uuid,
  admin_note          text NOT NULL DEFAULT '',     -- 관리자에게만 보인다
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'hidden')),
  sort                int NOT NULL DEFAULT 0,
  seed_key            text UNIQUE,
  version             int NOT NULL DEFAULT 1,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, slug)
);

-- 한 번 넣은 초기 자료의 기록. 관리자가 지운 자료를 다시 만들지 않는다
CREATE TABLE seeds (
  key         text PRIMARY KEY,
  applied_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE item_shots (
  item_id   uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  asset_id  uuid NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  alt       text NOT NULL,
  sort      int NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, asset_id)
);

CREATE TABLE releases (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id       uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  version       text NOT NULL,
  released_on   date NOT NULL DEFAULT CURRENT_DATE,
  changelog     text NOT NULL DEFAULT '',           -- 마크다운
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'review', 'published', 'withdrawn')),
  published_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_id, version),
  UNIQUE (item_id, id)
);
-- 기본 버전은 같은 프로그램의 버전이어야 한다
ALTER TABLE items ADD CONSTRAINT items_current_release
  FOREIGN KEY (id, current_release_id) REFERENCES releases (item_id, id);

CREATE TABLE release_files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  release_id   uuid NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
  filename     text NOT NULL,
  size         bigint NOT NULL,
  sha256       text NOT NULL,
  verified_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (release_id, filename)
);

CREATE TABLE post_items (
  post_id  uuid NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  item_id  uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  PRIMARY KEY (post_id, item_id)
);
CREATE INDEX post_items_item ON post_items (item_id);

-- 이미지가 어디에 쓰였는지. 공개된 글·서비스가 쓰는 이미지만 외부에 열린다
CREATE TABLE asset_refs (
  asset_id  uuid NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  post_id   uuid REFERENCES posts(id) ON DELETE CASCADE,
  item_id   uuid REFERENCES items(id) ON DELETE CASCADE,
  CHECK (num_nonnulls(post_id, item_id) = 1)
);
CREATE INDEX asset_refs_asset ON asset_refs (asset_id);
CREATE INDEX asset_refs_post ON asset_refs (post_id);
CREATE INDEX asset_refs_item ON asset_refs (item_id);

CREATE TABLE settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_logs (
  id       bigserial PRIMARY KEY,
  at       timestamptz NOT NULL DEFAULT now(),
  user_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  action   text NOT NULL,
  target   text NOT NULL DEFAULT '',
  detail   jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_logs_at ON audit_logs (at DESC);
