# 누니 저장소에서 프로그램 가져오기

포탈 서버가 누니 저장소(knhanul/Repo)의 읽기 전용 API를 부릅니다. 브라우저와 방문자는 저장소에 접속하지 않습니다.

## 연결

1. `openssl rand -hex 32`로 키를 만듭니다.
2. 저장소 `.env`의 `PORTAL_API_KEY`와 포탈 `.env`의 `REPO_API_KEY`에 같은 값을 넣고 둘 다 다시 시작합니다.
3. 관리 화면 **다운로드 → 저장소에서 가져오기**에 목록이 나오는지 봅니다.

키를 비우면 저장소는 404로 답하고 포탈은 연결 안내만 보여 줍니다.

## 주고받는 내용

모든 요청에 `Authorization: Bearer <키>`가 필요합니다.

- `GET /api/portal/programs`

```json
{ "programs": [ { "id": 1, "name": "예시", "slug": "sample", "description": "", "platforms": ["Windows"],
  "releases": [ { "id": 3, "version": "1.2.0", "notes": "", "latest": true, "prerelease": false, "created_at": "2026-12-01T00:00:00+00:00",
    "files": [ { "id": 7, "name": "setup.exe", "size": 1024, "sha256": "…", "primary": true } ] } ] } ] }
```

- `GET /api/portal/files/{id}`: 파일 내용

## 포탈의 처리

- 화면에서 받은 이름이나 검증값은 믿지 않고, 가져올 때 목록을 다시 읽습니다.
- `.exe .msi .msix .zip .7z .apk`만, `MAX_RELEASE_MB`까지 받습니다. 크기와 첫 바이트를 확인하고 SHA-256을 저장소 값과 대조합니다.
- 버전과 파일은 모두 받은 뒤 한 번에 기록합니다. 중간에 실패하면 남기지 않습니다.
- 항상 초안입니다. 새로 추가한 프로그램도 비공개이므로 프로그램과 버전을 각각 공개해야 합니다.
- 저장소에서 버전을 바꾸거나 지워도 포탈에 가져온 파일은 그대로입니다.
