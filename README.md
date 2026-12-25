# 누니 포탈

www.nuni.co.kr 에 쓸 홈페이지와 관리 화면입니다. 글, 서비스, 프로그램 다운로드를 한곳에서 보여 주고 관리합니다.

- Node.js 22.18 이상(TypeScript를 빌드 없이 실행), Fastify, PostgreSQL
- 화면은 서버에서 만들고, 로그인은 누니 ID(OIDC)를 씁니다.
- 로고는 [knhanul/Logo](https://github.com/knhanul/Logo)의 공식 파일입니다.

## 화면 바로 보기

```bash
npm ci
docker compose -f docker-compose.dev.yml up -d   # 개발용 PostgreSQL
npm run demo                                     # http://127.0.0.1:8090
```

휴대폰에서 볼 때는 PC와 같은 와이파이에 연결하고 PC의 내부 IP를 넣습니다. PC 방화벽에서 8090, 8091 포트를 허용해야 할 수 있습니다.

```bash
npm run demo -- --host 192.168.0.10              # 휴대폰에서 http://192.168.0.10:8090
```

demo의 로그인은 개발용 대역입니다. 전체 관리자, 브랜드 관리자, 작성자, 일반 회원 중 하나를 골라 화면을 비교할 수 있습니다. 예시 글과 파일은 `nuni_www_demo` DB와 `var/demo`에만 저장합니다. 운영 이미지에는 `dev/` 폴더가 들어가지 않습니다.

## 개발과 실행

`.env.example`을 `.env`로 복사해 값을 채운 뒤 실행합니다.

```bash
npm run dev       # 파일을 고치면 다시 시작
npm run migrate   # DB 구조와 초기 자료만 적용
npm start         # 운영 실행. 시작할 때 마이그레이션도 적용
```

| 환경변수 | 쓰임 |
|---|---|
| `HOST`, `PORT` | 서버가 여는 주소 |
| `PUBLIC_ORIGIN` | 방문자가 보는 주소. `https`이면 보안 쿠키를 씁니다 |
| `DATABASE_URL` | PostgreSQL 접속 주소 |
| `DATA_DIR` | 이미지와 설치 파일 보관 폴더 |
| `TRUST_PROXY` | 리버스 프록시 뒤에서만 `1` |
| `MAX_RELEASE_MB` | 설치 파일 하나의 최대 크기 |
| `NUNI_ID_ISSUER`, `NUNI_ID_INTERNAL_URL` | 누니 ID 공개 주소와 서버 간 주소(선택) |
| `NUNI_ID_CLIENT_ID`, `NUNI_ID_CLIENT_SECRET`, `NUNI_ID_BRAND` | 누니 ID에 등록한 클라이언트 |
| `SESSION_SECRET` | 32자 이상의 무작위 값 |

클라이언트 값을 비우면 로그인만 꺼지고 공개 화면은 그대로 열립니다.

## 권한

| 누니 ID 역할 | 할 수 있는 일 |
|---|---|
| 전체 관리자 | 모두 |
| 브랜드 관리자 | 글 쓰기와 공개, 홈 편집, 서비스·프로그램·버전 관리 |
| 직원 | 자기 초안 쓰기와 고치기 |
| 회원 | 관리 화면에 들어갈 수 없음 |

역할은 누니 ID에서 바꾸며 다음 로그인부터 적용됩니다.

## 테스트

```bash
npm run typecheck
npm test                 # API와 권한
npm run test:e2e         # 브라우저. SHOTS=shots 를 주면 화면을 저장
npm run test:nuni-id     # 실제 누니 ID 서버 코드와 연동. 준비할 값은 파일 첫머리 참고
```

테스트는 이름이 `_test`로 끝나는 DB만 비웁니다. 기본값은 `nuni_www_test`이고 `TEST_DATABASE_URL`로 바꿀 수 있습니다.

## 백업과 되돌리기

DB와 `DATA_DIR`을 같은 시점에 함께 백업합니다. 둘 중 하나만 되돌리면 글의 이미지나 설치 파일이 맞지 않을 수 있습니다.

프로그램을 되돌릴 때는 이전 커밋의 이미지로 다시 실행합니다. 적용한 마이그레이션 파일은 고치지 않고 새 파일을 추가합니다. DB 구조가 바뀐 버전을 되돌릴 때는 배포 직전 백업을 씁니다.

잘못 올린 설치 파일은 관리 화면에서 **배포 중지**를 누르면 직접 주소로도 받을 수 없습니다. 이전 버전은 **기본 버전으로 바꾸기**로 다시 지정합니다.
