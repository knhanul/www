-- 06단계: 관리 링크, 프로젝트, 배포 이력, 운영 알림. 모두 전체 관리자만 본다
CREATE TABLE projects (
  id          serial PRIMARY KEY,
  name        text NOT NULL UNIQUE,
  summary     text NOT NULL DEFAULT '',
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'done')),
  repo_url    text NOT NULL DEFAULT '',
  docs_url    text NOT NULL DEFAULT '',
  site_url    text NOT NULL DEFAULT '',
  service     text NOT NULL DEFAULT '',              -- 서버 에이전트가 알려 주는 서비스 이름
  item_id     uuid REFERENCES items(id) ON DELETE SET NULL,
  note        text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX projects_service ON projects (service) WHERE service <> '';

CREATE TABLE project_tasks (
  id          serial PRIMARY KEY,
  project_id  int NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title       text NOT NULL,
  state       text NOT NULL DEFAULT 'todo' CHECK (state IN ('todo', 'doing', 'done')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  changed_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX project_tasks_project ON project_tasks (project_id);

-- 서버에서 버전이 바뀐 것을 확인한 기록(service)과 직접 적은 기록(project_id)
CREATE TABLE deploys (
  id           bigserial PRIMARY KEY,
  service      text,
  project_id   int REFERENCES projects(id) ON DELETE CASCADE,
  version      text NOT NULL,
  deployed_at  timestamptz NOT NULL,
  note         text NOT NULL DEFAULT '',
  CHECK ((service IS NULL) <> (project_id IS NULL))
);
CREATE INDEX deploys_service ON deploys (service, id DESC);
CREATE INDEX deploys_project ON deploys (project_id);

CREATE TABLE admin_links (
  id          serial PRIMARY KEY,
  title       text NOT NULL,
  url         text NOT NULL UNIQUE,
  category    text NOT NULL DEFAULT '',
  project_id  int REFERENCES projects(id) ON DELETE SET NULL,
  note        text NOT NULL DEFAULT '',
  favorite    boolean NOT NULL DEFAULT false,
  sort        int NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ops_alerts (
  id           bigserial PRIMARY KEY,
  key          text NOT NULL,
  title        text NOT NULL,
  detail       text NOT NULL DEFAULT '',
  mark         text NOT NULL DEFAULT '',             -- 같은 문제가 새로 일어났는지 구분하는 값. 바뀌면 확인 표시를 지운다
  opened_at    timestamptz NOT NULL DEFAULT now(),
  seen_at      timestamptz NOT NULL DEFAULT now(),
  resolved_at  timestamptz,
  acked_at     timestamptz,
  acked_by     text
);
CREATE UNIQUE INDEX ops_alerts_open ON ops_alerts (key) WHERE resolved_at IS NULL;
