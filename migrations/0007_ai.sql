-- 07단계: AI 계정과 작업, 실행 기록, OpenClaw 연결. 모두 전체 관리자만 본다

-- 상태를 보내고 AI 작업을 시작할 수 있는 상대(OpenClaw 가 있는 컴퓨터, 서비스). 키는 해시만 둔다
CREATE TABLE ai_connections (
  id            serial PRIMARY KEY,
  name          text NOT NULL UNIQUE,
  purpose       text NOT NULL CHECK (purpose IN ('personal', 'service')),
  manage_url    text NOT NULL DEFAULT '',
  key_hash      text UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz,
  reported_at   timestamptz,
  report        jsonb
);

CREATE TABLE ai_accounts (
  id             serial PRIMARY KEY,
  name           text NOT NULL UNIQUE,
  provider       text NOT NULL CHECK (provider IN ('grok', 'chatgpt', 'gemini', 'other')),
  billing        text NOT NULL DEFAULT 'subscription' CHECK (billing IN ('subscription', 'free', 'paid')),
  audience       text NOT NULL DEFAULT 'personal' CHECK (audience IN ('personal', 'service')),
  connection_id  int REFERENCES ai_connections(id) ON DELETE SET NULL,
  auth_provider  text NOT NULL DEFAULT '',            -- 연결이 알려 주는 제공자 이름(xai, openai, google …)
  enabled        boolean NOT NULL DEFAULT false,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  -- 개인 구독으로 다른 사람의 요청을 처리하지 않는다
  CONSTRAINT ai_accounts_subscription_personal CHECK (billing <> 'subscription' OR audience = 'personal')
);
-- 연결 가능 여부와 허용된 용도를 확인하기 전이므로 모두 꺼 둔다
INSERT INTO ai_accounts (name, provider, auth_provider) VALUES ('Grok', 'grok', 'xai'), ('ChatGPT', 'chatgpt', 'openai'), ('Gemini', 'gemini', 'google');

CREATE TABLE ai_tasks (
  id              serial PRIMARY KEY,
  key             text NOT NULL UNIQUE,
  name            text NOT NULL,
  audience        text NOT NULL CHECK (audience IN ('personal', 'service')),
  enabled         boolean NOT NULL DEFAULT false,
  daily_limit     int NOT NULL DEFAULT 50 CHECK (daily_limit >= 0),
  max_attempts    int NOT NULL DEFAULT 2 CHECK (max_attempts BETWEEN 1 AND 5),
  allow_paid      boolean NOT NULL DEFAULT false,
  monthly_budget  numeric(10, 2) NOT NULL DEFAULT 0 CHECK (monthly_budget >= 0),
  call_cap        numeric(10, 4) NOT NULL DEFAULT 0 CHECK (call_cap >= 0),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- pos 0 이 먼저 쓰는 모델이고 나머지는 실패했을 때 차례로 쓰는 대체 모델
CREATE TABLE ai_routes (
  task_id     int NOT NULL REFERENCES ai_tasks(id) ON DELETE CASCADE,
  pos         int NOT NULL,
  account_id  int NOT NULL REFERENCES ai_accounts(id) ON DELETE RESTRICT,
  model       text NOT NULL,
  PRIMARY KEY (task_id, pos)
);

-- 요청 내용은 저장하지 않는다. blocked 는 규칙 때문에 시작하지 못한 요청
CREATE TABLE ai_runs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id        int NOT NULL REFERENCES ai_tasks(id) ON DELETE CASCADE,
  connection_id  int REFERENCES ai_connections(id) ON DELETE SET NULL,
  request        text NOT NULL,
  attempt        int NOT NULL,
  account_id     int REFERENCES ai_accounts(id) ON DELETE SET NULL,
  model          text NOT NULL DEFAULT '',
  paid           boolean NOT NULL DEFAULT false,
  session        text,
  state          text NOT NULL CHECK (state IN ('running', 'done', 'failed', 'blocked')),
  reason         text NOT NULL DEFAULT '',
  cost           numeric(12, 6) NOT NULL DEFAULT 0,   -- 끝나기 전에는 한 번에 쓸 수 있는 최대 금액을 잡아 둔다
  created_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz
);
CREATE INDEX ai_runs_task ON ai_runs (task_id, created_at DESC);
CREATE UNIQUE INDEX ai_runs_attempt ON ai_runs (task_id, connection_id, request, attempt) WHERE state <> 'blocked';

CREATE TABLE ai_commands (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id  int NOT NULL REFERENCES ai_connections(id) ON DELETE CASCADE,
  action         text NOT NULL,
  target         text NOT NULL DEFAULT '',
  label          text NOT NULL DEFAULT '',
  state          text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'sent', 'done', 'failed', 'expired', 'unknown')),
  requested_by   text NOT NULL DEFAULT '',
  message        text NOT NULL DEFAULT '',
  created_at     timestamptz NOT NULL DEFAULT now(),
  sent_at        timestamptz,
  finished_at    timestamptz
);
-- 같은 명령이 겹쳐 실행되지 않게 한다
CREATE UNIQUE INDEX ai_commands_open ON ai_commands (connection_id, action, target) WHERE state IN ('queued', 'sent');
