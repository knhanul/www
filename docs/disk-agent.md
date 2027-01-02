# 디스크 정리 에이전트와의 약속

포탈은 `DISK_AGENT_SOCKET`의 유닉스 소켓으로 HTTP 요청을 보냅니다. 에이전트는 포탈 밖에서 실행되며 보호 규칙, 대상 계산, 중복 실행 방지를 모두 맡습니다. 포탈은 파일 경로나 명령을 보내지 않습니다.

| 요청 | 내용 |
|---|---|
| `GET /v1/status` | 디스크 사용률, 스왑 사용량(`swap`, 표시만), 보여 주기만 하는 용량(`info`: maps 게시 안 된 지도 등), 항목별 크기와 예상 확보량, 실행 중인 정리. `?fresh=1`이면 다시 잽니다 |
| `POST /v1/plans` `{action}` | 미리보기. 대상과 남기는 이유를 돌려주고 아무것도 바꾸지 않습니다 |
| `POST /v1/runs` `{plan, items, by}` | 미리보기에 있던 대상만 실행합니다. 미리보기 하나는 30분 안에 한 번만 쓸 수 있습니다. 실행은 뒤에서 이어집니다(202) |
| `GET /v1/runs`, `GET /v1/runs/<번호>` | 실행 이력과 대상별 결과 |
| `POST /v1/auto` `{by}` | 위험이 낮은 항목만 실행합니다. 에이전트 설정에서 켜야 합니다 |

거절은 409와 `{error}`로 답하고, 포탈은 그 이유를 화면에 그대로 보여 줍니다. 
항목은 에이전트가 정해 `actions`로 보내고, 포탈은 받은 순서대로 보여 줍니다. 항목이 늘어도 포탈은 바꾸지 않습니다.

- `auto`: 자동 정리에 들어가는 항목입니다. 안 쓰는 도구 이미지처럼 사람이 골라야 하는 항목은 `false`입니다.
- `moves`: 지우지 않고 NAS로 옮기는 항목입니다. 현황과 미리보기에 모두 들어가고, 화면의 버튼과 확인 문구가 바뀝니다.
- 미리보기의 `selected`가 `false`인 대상은 체크하지 않은 채로 보여 줍니다. `detail`이 같은 대상끼리 묶습니다.
- 남길 개수와 용량은 에이전트의 `config.json`에서 바꿉니다.

응답 모양은 `src/ops/disk.ts`, 예시 값은 `dev/fake-disk-agent.ts`에 있습니다.

## n8n이 부르는 API

`OPS_TOKEN`을 `Authorization: Bearer`로 보냅니다. 리버스 프록시를 거친 요청(`X-Forwarded-For`가 있는 요청)은 토큰이 맞아도 거절합니다.

- `GET /api/ops/disk`: 사용률, 기준, 기준을 넘었는지, 항목별 예상 확보량. 파일 경로는 넣지 않습니다.
- `POST /api/ops/disk/auto`: 자동 정리 실행. 끝날 때까지 기다린 뒤 결과를 돌려줍니다.

## 항목

| 항목 | 하는 일 | 자동 |
|---|---|---|
| `docker-images` | 컨테이너(멈춘 것 포함), compose 파일, CURRENT·PREVIOUS·current-tag·previous-tag 가 가리키는 이미지는 남기고, 저장소마다 현재와 되돌리기용만 남깁니다. compose 의 태그가 변수면 서비스 폴더의 버전 파일에 적힌 태그를 씁니다 | 아니오 |
| `build-cache` | 최근에 쓴 빌드 캐시를 cacheKeepGB GB 만 남깁니다 | 예 |
| `tool-images` | 어떤 컨테이너와 compose 도 쓰지 않는 이미지(playwright 등). 직접 고른 것만 지웁니다 | 아니오 |
| `build-volumes` | 어느 컨테이너와 빌더도 쓰지 않는 buildx 빌더 저장 볼륨(buildx_buildkit_*_state). 직접 고른 것만 지웁니다. 다음 빌드가 느려집니다 | 아니오 |
| `backups` | /var/backups/<서비스>/*, /srv/<서비스>/backups/*, /srv/<서비스>/.pre-*, /srv/stock-backups, /srv/stock.bak-* 가운데 서비스마다 최근 backupKeep 개를 빼고 NAS disk-archive/<서비스>/ 로 옮깁니다. 덤프와 .sha256 은 한 벌로 다룹니다 | 예 |
| `stock-daily` | /srv/stock/data/live/backups 의 매일 백업 최근 stockDailyKeep 개를 빼고 NAS 로 옮깁니다 | 아니오 |
| `old-sources, tmp, journal` | 옛 배포 소스, 임시 파일, 시스템 로그 | tmp·journal 예 |
