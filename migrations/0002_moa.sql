-- 04단계: 누니 모아에서 보낸 글과 첨부파일

-- 글에 붙은 문서. 이미지는 assets 에 두고, 여기에는 내려받는 파일만 둔다
CREATE TABLE post_files (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id     uuid NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  filename    text NOT NULL,
  size        bigint NOT NULL,
  sha256      text NOT NULL,
  sort        int NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX post_files_post ON post_files (post_id, sort);

-- 모아가 이 사용자 대신 초안을 만들 때 쓰는 키. 원문은 저장하지 않고, 사용자마다 하나만 둔다
CREATE TABLE moa_keys (
  user_id       uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash    text NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz
);

-- 전송 한 번 = 초안 하나. 글을 지워도 기록은 남아 같은 전송이 되살아나지 않는다
CREATE TABLE moa_transfers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key           text NOT NULL,                      -- 보내는 쪽이 정한 중복 방지 키
  payload_hash  text NOT NULL,
  title         text NOT NULL,
  post_id       uuid UNIQUE REFERENCES posts(id) ON DELETE SET NULL,
  notes         text[] NOT NULL DEFAULT '{}',       -- 옮기면서 뺀 것. 작성자에게만 보인다
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, key)
);

-- id 는 포탈 자산(assets 또는 post_files)의 ID 다. 파일이 오기 전에 정해 두어 본문이 처음부터 포탈 주소를 쓴다.
-- ref 는 보내는 쪽이 파일을 구분하는 이름일 뿐이고, 글을 보여 줄 때 쓰지 않는다
CREATE TABLE moa_files (
  id           uuid PRIMARY KEY,
  transfer_id  uuid NOT NULL REFERENCES moa_transfers(id) ON DELETE CASCADE,
  ref          text NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('image', 'file')),
  is_cover     boolean NOT NULL DEFAULT false,
  filename     text NOT NULL,
  size         bigint NOT NULL,
  sha256       text NOT NULL,
  state        text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'received', 'failed', 'excluded')),
  error        text NOT NULL DEFAULT '',
  sort         int NOT NULL DEFAULT 0,
  UNIQUE (transfer_id, ref)
);
