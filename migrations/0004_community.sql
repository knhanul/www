-- 05단계: 회원 글, 댓글, 신고. 테이블을 더하고 기존 자료는 바꾸지 않는다

-- 회원이 쓴 글. 운영자가 승인한(state = 'public') 글만 외부에 보인다.
-- 글쓴이가 고치면 다시 'pending' 이 되므로 승인하지 않은 내용이 공개되는 일은 없다
CREATE TABLE contributions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind          text NOT NULL CHECK (kind IN ('story', 'question', 'bug', 'idea')),
  item_id       uuid REFERENCES items(id) ON DELETE SET NULL,
  title         text NOT NULL,
  body          text NOT NULL,                      -- 마크다운 원문
  is_private    boolean NOT NULL DEFAULT false,     -- 글쓴이가 운영자에게만 보낸 글
  author_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  -- pending 검토 대기, public 공개, returned 고쳐 달라고 돌려보냄, closed 공개하지 않고 답변, hidden 공개했다가 내림
  state         text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'public', 'returned', 'closed', 'hidden')),
  answer        text NOT NULL DEFAULT '',           -- 운영자 답변. 글과 함께 보인다
  return_note   text NOT NULL DEFAULT '',           -- 돌려보낸 이유. 글쓴이에게만 보인다
  published_at  timestamptz,                        -- 처음 승인한 시각
  version       int NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (state <> 'public' OR (NOT is_private AND published_at IS NOT NULL))
);
CREATE INDEX contributions_public ON contributions (published_at DESC) WHERE state = 'public';
CREATE INDEX contributions_pending ON contributions (updated_at) WHERE state = 'pending';
CREATE INDEX contributions_author ON contributions (author_id, created_at DESC);

CREATE TABLE comments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id          uuid REFERENCES posts(id) ON DELETE CASCADE,
  contribution_id  uuid REFERENCES contributions(id) ON DELETE CASCADE,
  author_id        uuid REFERENCES users(id) ON DELETE SET NULL,
  by_operator      boolean NOT NULL DEFAULT false,  -- 쓸 때 검토 권한이 있었는지
  body             text NOT NULL,                   -- 서식 없는 글자
  state            text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'public', 'hidden')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(post_id, contribution_id) = 1)
);
CREATE INDEX comments_post ON comments (post_id, created_at);
CREATE INDEX comments_contribution ON comments (contribution_id, created_at);
CREATE INDEX comments_pending ON comments (created_at) WHERE state = 'pending';
CREATE INDEX comments_author ON comments (author_id, created_at DESC);

-- 공개된 회원 글과 댓글에 대한 신고. 한 사람이 같은 대상을 한 번만 신고한다
CREATE TABLE reports (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contribution_id  uuid REFERENCES contributions(id) ON DELETE CASCADE,
  comment_id       uuid REFERENCES comments(id) ON DELETE CASCADE,
  reporter_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason           text NOT NULL CHECK (reason IN ('spam', 'abuse', 'privacy', 'rights', 'other')),
  detail           text NOT NULL DEFAULT '',
  resolved_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(contribution_id, comment_id) = 1),
  UNIQUE (reporter_id, contribution_id),
  UNIQUE (reporter_id, comment_id)
);
CREATE INDEX reports_open ON reports (created_at) WHERE resolved_at IS NULL;

-- 회원이 올린 이미지는 글이 승인될 때까지 올린 사람과 검토자만 본다
ALTER TABLE assets ADD COLUMN by_member boolean NOT NULL DEFAULT false;
ALTER TABLE asset_refs ADD COLUMN contribution_id uuid REFERENCES contributions(id) ON DELETE CASCADE;
ALTER TABLE asset_refs DROP CONSTRAINT asset_refs_check;
ALTER TABLE asset_refs ADD CONSTRAINT asset_refs_check CHECK (num_nonnulls(post_id, item_id, contribution_id) = 1);
CREATE INDEX asset_refs_contribution ON asset_refs (contribution_id);
