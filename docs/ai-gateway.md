# AI와 OpenClaw 연결

두 가지 API가 있습니다. 모두 `POST`, JSON이고 `Authorization: Bearer <연결 키>`가 필요합니다. 키는 관리 화면의 **OpenClaw**에서 연결마다 만들며 포탈에는 해시만 남습니다. 키마다 용도(개인용, 서비스용)가 있습니다.

오류는 `{ "error": "코드", "message": "설명" }`입니다.

## 1. 상태 보내기: `/api/ai/agent`

OpenClaw가 있는 컴퓨터의 연결 프로그램이 1분마다 부릅니다. 포탈은 그 컴퓨터에 접속하지 않습니다.

```jsonc
{
  "report": {                       // 5분마다, 그리고 명령을 실행한 뒤
    "version": "2026.12.21",
    "gateway": true,                // OpenClaw 가 답하고 있는지
    "session": { "scope": "per-sender", "dmScope": "per-channel-peer", "groupScope": "per-group", "reset": "매일 4시" },
    "model": { "primary": "xai/…", "fallbacks": [] },
    "auth": [{ "id": "xai", "state": "ok", "expiresAt": null, "windows": [{ "label": "Weekly", "used": 35, "resetAt": null }] }],
    "jobs": [{ "id": "…", "name": "…", "enabled": true, "state": "ok", "schedule": "…", "nextAt": null, "lastAt": null, "error": "", "failures": 0 }],
    "actions": ["cron.run"],        // 이 컴퓨터에서 허락한 명령
    "errors": []                    // 읽지 못한 부분과 이유
  },
  "results": [{ "id": "…", "ok": true, "message": "" }]
}
```

- `auth[].state`: `ok`, `static`(키가 있음, 동작은 확인하지 않음), `expiring`, `expired`, `missing`. `windows`가 비어 있으면 화면에 ‘조회 불가’로 나옵니다.
- 읽지 못한 부분은 `null`로 보냅니다. 포탈은 아는 필드만 저장합니다.
- 응답은 `{ "commands": [{ "id", "action", "target" }] }`입니다. 한 번 준 명령은 다시 주지 않고, 10분 안에 가져가지 않은 명령은 버립니다.
- 명령은 `gateway.restart`, `cron.run`, `cron.disable`, `cron.enable`뿐입니다. 포탈과 연결 프로그램이 각각 확인합니다.
- 5분 동안 소식이 없으면 끊긴 것으로 봅니다.

## 2. AI를 쓰기 전에 묻기: `/api/ai/runs`

서비스는 AI를 부르기 직전에 묻고, 끝나면 결과를 알립니다. 요청 내용이나 사용자 정보는 보내지 않습니다.

```jsonc
// POST /api/ai/runs
{ "task": "daily-story", "request": "요청마다 다른 8~80자" }
// 201
{ "run": "…", "state": "running", "attempt": 1, "provider": "gemini", "model": "…", "paid": false, "session": "nuni-…" }

// POST /api/ai/runs/<run>
{ "state": "done", "cost_usd": 0.003 }
{ "state": "failed", "error": "rate_limit" }   // auth, rate_limit, billing, timeout, network, refused, other
```

- 답으로 받은 모델만 씁니다. 거절되면 AI를 부르지 않습니다. 포탈에 연결되지 않을 때도 부르지 않습니다.
- `session`은 서비스용 요청마다 새로 만든 값입니다. 이 이름으로 새 세션을 열고 다시 쓰지 않습니다. 개인용은 `null`이며 그쪽의 기억 정책을 따릅니다.
- 실패를 알린 뒤 같은 `request`로 다시 물으면 다음 모델을 받습니다. 진행 중이거나 끝난 요청을 다시 물으면 같은 답(끝났으면 200)을 받습니다.
- 유료 실행은 시작할 때 ‘한 번에 쓸 최대 금액’을 예산에서 잡고, `cost_usd`를 받으면 실제 금액으로 바꿉니다. 금액을 알리지 않으면 최대 금액을 쓴 것으로 셉니다.
- 30분 동안 결과가 없으면 시간 초과로 실패 처리합니다.

| 코드 | HTTP | 뜻 |
|---|---|---|
| `audience` | 403 | 연결, 작업, 계정의 용도가 다름 |
| `daily_limit`, `attempts` | 429 | 하루 한도나 시도 횟수를 다 씀 |
| `task_off`, `no_route`, `account_off` | 409 | 꺼져 있거나 모델을 정하지 않음 |
| `disconnected`, `auth`, `quota` | 409 | 연결 끊김, 인증 필요, 제공자 사용량을 다 씀 |
| `paid_off`, `budget` | 409 | 유료 사용을 허용하지 않음, 예산이 모자람 |
| `task` | 404 | 등록하지 않은 작업 |

모델마다 막힌 이유는 `tried`에 있습니다.
