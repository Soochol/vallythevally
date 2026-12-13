# 공개 리스너 운영

`vally-server`는 운영자 리스너와 따로 **공개 리스너**를 같은 프로세스에 열 수 있다. 공개 리스너는 Cloudflare Tunnel로 `https://tikk.trading`에 내놓는다([ADR 0059](adr/0059-public-entrance-is-tikk-trading-through-cloudflare-tunnel.md)). 공개 리스너 구조는 [ADR 0040](adr/0040-the-public-listener-serves-browser-logins-and-shared-data-apart-from-the-operator-listener.md)과 [ADR 0045](adr/0045-desktop-app-runs-a-personal-engine-and-the-server-keeps-login-and-shared-data.md)를 따른다. 이 문서는 켜고 조정하고 되돌리는 절차를 적는다.

공개 리스너가 주는 것은 로그인한 사용자에게 보이는 공용 자료(종목 목록·검색, 스크리너, 재무 읽기, ETF, 순위, 시장 개요)와 로그인·세션 경로다. 운영자 라우트(`/api/ws`, `/api/system/*`, `/api/trading/*`, `/api/account/*`, 차트 봉, 시세, 스크리너·재무 갱신 `POST` 같은 것)는 공개 리스너에 없다. 로그인한 요청에는 404이고, 로그인하지 않은 `/api/*` 요청에는 401이다. 수집 현황(`/api/collector/*`)은 로그인한 세션의 계정이 `VALLY_COLLECTOR_ADMINS`에 있을 때만 열린다.

## 켜기와 끄기

공개 리스너는 `VALLY_PUBLIC_BIND`와 `VALLY_PUBLIC_ORIGIN`이 **둘 다** 있을 때만 뜬다. 하나만 있으면 설정 오류로 시작하지 않는다. 둘 다 없으면 지금과 같고 두 번째 포트를 열지 않는다.

- `VALLY_PUBLIC_BIND`: 루프백 주소만 받는다(`VALLY_BIND`와 같은 규칙). `VALLY_BIND`와 같은 주소면 설정 오류다.
- `VALLY_PUBLIC_ORIGIN`: `https://<이름>` 또는 `https://<이름>:<포트>`다. 경로, 질의, 와일드카드, IP는 설정 오류다. 시험용으로 루프백 IP의 `http`만 더 받는다.
- 공개 리스너는 `VALLY_ACCOUNT_SERVER_URL`(커넥터 계정 모드), `VALLY_KIWOOM_ENV=mock`과 함께 쓸 수 없다. 둘 다 설정 오류다.
- 공개 설정이 있으면 `VALLY_SHARED_DATA_DIR`(절대 경로)도 있어야 한다. 없으면 서버가 뜨지 않고 그 이유를 한 줄로 낸다. 공개 요청은 그 폴더의 공용 자료에서만 답하고 키움을 부르지 않는다.

끄려면 공개 설정을 지우고 재시작한다. 지금과 같은 동작으로 돌아간다.

## 설정

값을 바꾸려면 env(`VALLY_ENV_FILE`이나 서비스 환경)를 고치고 **재시작**한다. 값이 틀리면 설정 오류로 시작하지 않는다. "한도 없음"은 `0`이고, `0`을 받는 항목은 표에서 `0 = 한도 없음`이라고 적은 것뿐이다.

### 계정과 로그인

| 설정 | 기본값 | 뜻 |
|---|---|---|
| `VALLY_PUBLIC_ACCOUNT_DB_PATH` | `VALLY_DB_PATH`와 같은 폴더의 `public-accounts.db` | 계정·세션 SQLite |
| `VALLY_PUBLIC_GOOGLE_CLIENT_ID`, `_CLIENT_SECRET` | 필수 | Google OAuth 클라이언트 |
| `VALLY_PUBLIC_NAVER_CLIENT_ID`, `_CLIENT_SECRET` | 필수 | Naver 앱 |
| `VALLY_PUBLIC_GOOGLE_AUTHORIZE_URL`, `_TOKEN_URL`, `VALLY_PUBLIC_NAVER_AUTHORIZE_URL`, `_TOKEN_URL`, `_PROFILE_URL` | 각 IdP의 실제 주소 | 시험용 IdP 주소 바꾸기. 운영에서는 쓰지 않는다 |
| `VALLY_PUBLIC_ACCOUNT_LIMIT` | 100 | 새 계정 수 상한. 차면 새 가입을 거절하고 기존 계정의 로그인은 받는다 |
| `VALLY_PUBLIC_PENDING_LOGIN_LIMIT` | 10000 | 대기 중인 로그인 흐름 수 |
| `VALLY_PUBLIC_BLOCKED_ACCOUNTS` | 없음 | 차단 계정. `provider:subject`를 쉼표로 잇는다 |

시크릿은 `VALLY_ENV_FILE`로도 읽는다. 파일 권한은 600으로 둔다. 시크릿은 로그에 나오지 않는다.

### 요청 제한과 동시 처리 (D7a)

| 설정 | 기본값 | 뜻 |
|---|---|---|
| `VALLY_PUBLIC_ACCOUNT_RATE`, `_ACCOUNT_BURST` | 초당 20, 100 | 계정 버킷. 같은 계정의 세션 여럿이 한 버킷을 쓴다 |
| `VALLY_PUBLIC_LIGHT_COST` | 0.1 | 메모리만 읽는 경로(종목 하나 조회, 종목 검색, 스크리너 상태, 스크리너 자동 갱신 `unchanged`, 서버 모드)가 한 번에 쓰는 양 |
| `VALLY_PUBLIC_TOTAL_RATE`, `_TOTAL_BURST` | 초당 200, 400 | 로그인한 요청 전체 버킷 |
| `VALLY_PUBLIC_ANON_RATE`, `_ANON_BURST` | 초당 5, 20 | 익명 요청 전체 버킷(로그인 시작, callback, 세션 조회, 401 응답) |
| `VALLY_PUBLIC_LOGIN_PER_MINUTE` | 30 | 로그인 시작 전체 버킷 |
| `VALLY_PUBLIC_CLIENT_IP_HEADER` | 없음 | 프록시가 채우는 단일 클라이언트 IP 헤더 이름(예: `CF-Connecting-IP`). 비어 있거나 없으면 IP 헤더를 읽지 않는다. 설정한 헤더 하나만 읽고 `X-Forwarded-For` 같은 다른 헤더는 무시한다 |
| `VALLY_PUBLIC_LOGIN_PER_IP_PER_MINUTE` | 10 | `VALLY_PUBLIC_CLIENT_IP_HEADER`가 설정됐을 때 같은 IP의 로그인 시작 분당 한도 |
| `VALLY_PUBLIC_MAX_IN_FLIGHT` | 64 | 전체 동시 처리 |
| `VALLY_PUBLIC_ACCOUNT_IN_FLIGHT` | 8 | 계정당 동시 처리 |
| `VALLY_PUBLIC_ANON_IN_FLIGHT` | 16 | 익명 동시 처리 |
| `VALLY_PUBLIC_REQUEST_TIMEOUT_SECS` | 60 | 요청 시간 상한 |

넘으면 기다리지 않고 바로 거절한다. 버킷이 모자라면 `429`, 동시 처리 자리나 시간이 모자라면 `503`이다. 두 경우 모두 `Retry-After` 헤더와 본문 `error.retryAt`(유닉스 초)이 같은 시각을 가리킨다. 화면 파일은 어느 한도에도 세지 않는다.

### 공용 자료만 읽는 경로

공개 리스너의 공용 자료 라우트(종목 검색, 스크리너 실행·상태, ETF, 재무 읽기, 순위, 시장 개요 여섯 칸, 히트맵 보드·흐름)는 수집 데몬이 `VALLY_SHARED_DATA_DIR`에 쓴 자료만 읽는다. **공개 요청은 키움 transport를 한 번도 부르지 않는다.** 그래서 공개 부하가 운영자 화면의 키움 요청을 늦추지 않고, 경로 묶음 동시 한도, 계정당 키움 경로 동시 1, TR 예산, 흐름 요청 안 동시 5, 흐름 분 맞춤 캐시, 시장 개요 응답 캐시, 순위 쪽 수 줄이기, `Gated` 처리, 스크리너 동시·전체 분당 한도는 없다. 코드는 `crates/server/src/public/shared_guard.rs`에 남은 것만 있다.

| 설정 | 기본값 | 뜻 |
|---|---|---|
| `VALLY_PUBLIC_SCREENER_ACCOUNT_PER_MINUTE` | 2 | 계정당 스크리너 1회 실행(`/api/screener/run`). 넘으면 `429` |
| `VALLY_PUBLIC_PATTERN_SIMILAR_ACCOUNT_PER_MINUTE` | 8 | 계정당 유사 패턴 검색(`/api/patterns/similar`). 전 종목 계산이라 따로 센다. 넘으면 `429` |
| `VALLY_PUBLIC_SCREENER_LIVE_JUDGES_PER_MINUTE` | 12 | 계정당 판정을 일으킨 스크리너 자동 갱신(`/api/screener/live`). 자료 세대가 같아 `unchanged`이거나 다른 요청의 판정 결과를 공유하면 세지 않는다. 넘으면 `429` |
| `VALLY_PUBLIC_SCREENER_LIVE_SCREENS_PER_ACCOUNT` | 4 | 계정당 최근 60초 안에 자동 갱신할 수 있는 서로 다른 조건식 수. 넘으면 `429` |
| `VALLY_PUBLIC_SCREENER_STATUS_CACHE_SECS` | 2 | 스크리너 상태 공용 캐시 |

- 걷은 한도의 설정 변수(`VALLY_PUBLIC_KIWOOM_ACCOUNT_IN_FLIGHT`, `_MARKET_CONCURRENCY`, `_RANKINGS_CONCURRENCY`, `_BOARD_CONCURRENCY`, `_FLOW_CONCURRENCY`, `_FLOW_TR_PER_MINUTE`, `_FLOW_ACCOUNT_TR_PER_MINUTE`, `_FLOW_FETCH_CONCURRENCY`, `_BOARD_TR_PER_WINDOW`, `_KIWOOM_SENDS_PER_WINDOW`, `_MARKET_CACHE_SECS`, `_RANKING_MAX_PAGES`, `_SCREENER_CONCURRENCY`, `_SCREENER_TOTAL_PER_MINUTE`)가 남아 있으면 시작할 때 경고 한 줄을 내고 무시한다. 설정에서 지운다.
- 스크리너 상태와 실행이 쓰는 거래일 달력은 공개 요청이 키움에서 받지 않는다. 서버가 5분마다 스스로 받아 두고(운영자 쪽 호출이 먼저 받아도 된다), 달력이 아직 없으면 공개 실행은 `404 not_prepared`다.
- 순위는 수집 데몬이 미리 만든 조건과 쪽 수(기본 5쪽)만 답한다. 판에 없는 조건이나 더 많은 쪽 수는 공개 리스너에서 `404 not_prepared`다. 시장 개요 칸이 판에 없어도 `404 not_prepared`다.
- 공개 오류 응답에는 키움 오류 원문이나 `manualActionRequired`가 없고 고정 문구와 `retryAt`만 있다. 시장 개요 응답 안의 실패한 칸의 `error`도 같은 고정 문구로 바뀐다.
- 흐름의 `symbols`는 세션 계정의 히트맵 테마 문서에 있는 종목만 받고, 없는 종목은 응답의 `notInThemes`로 돌려준다(운영자 리스너 응답에는 이 칸이 없다). 수집 데몬이 분봉을 모으지 않은 종목은 `notCollected`다.

### 본문 크기

공개 리스너는 모든 요청 본문을 8 MiB로 자른다. 넘으면 `413`이다. 라우트마다 더 작은 한도가 따로 있다.

### 계정별 사용자 자료

공개 리스너의 관심종목, 조건식, 히트맵 테마, 화면 상태, 레이아웃, 드로잉 라우트(`GET`·`PUT`·`DELETE`)는 운영자 리스너와 같은 경로·본문·응답이다. 저장은 로컬 SQLite가 아니라 세션 계정의 셋업 문서(`crates/account-server`의 `setup_documents`)에 하며, 코드는 `crates/server/src/public/user_data.rs`에 있다. 두 리스너의 저장소는 서로 보이지 않는다.

- 검증 함수와 크기 한도는 운영자 리스너와 같은 함수(`setup_documents.rs`)를 쓴다. 계정 전체 본문이 32MB를 넘으면 `413 payload_too_large`다.
- revision 규칙은 같다. 같거나 작으면 `409 stale_revision`이다. 삭제는 revision을 가진 삭제 표시이고, 삭제 revision은 `max(저장된 revision + 1, 서버 시각 밀리초)`다. 삭제 표시보다 크지 않은 revision은 다시 저장하지 못한다.
- 저장된 적 없는 계정은 새 로컬 DB와 같은 기본값(기본 레이아웃 하나, 빈 목록, 화면 상태 `dark`)을 본다. 기본 레이아웃은 그 계정이 레이아웃 라우트를 처음 쓸 때 셋업 문서로 저장되고, 마지막 레이아웃은 지울 수 없다. 레이아웃 목록은 만든 순서다.
- 드로잉 질의(`symbol=`)는 SQLite 표현식 색인(`setup_drawings_by_symbol`, 종목·`z`·`id`)으로 그 종목의 문서만 읽는다. 계정 전체 드로잉을 해석하지 않고 정렬도 색인 순서다. 레이아웃 이름 중복 검사도 색인(`setup_layouts_by_name`)을 쓴다.
- 운영자 리스너와 다르다: 레이아웃을 저장할 때 창이 사라진 칸 범위 드로잉을 레이아웃 범위로 넓히는 일, 드로잉이 걸린 레이아웃을 지울 때의 거절은 하지 않는다. 드로잉의 `scope`가 가리키는 레이아웃·차트 창이 있는지는 저장할 때 확인한다.

## 서버 PC 배포에 더할 값

서버 PC의 env 파일(권한 600)에 다음을 더한다. 값 자리는 자리 표시다.

```sh
VALLY_SHARED_DATA_DIR=<수집 데몬이 공용 자료를 쓰는 절대 경로>
VALLY_PUBLIC_BIND=127.0.0.1:<공개 포트>
VALLY_PUBLIC_ORIGIN=https://tikk.trading
VALLY_PUBLIC_CLIENT_IP_HEADER=CF-Connecting-IP
VALLY_PUBLIC_GOOGLE_CLIENT_ID=<Google client id>
VALLY_PUBLIC_GOOGLE_CLIENT_SECRET=<Google client secret>
VALLY_PUBLIC_NAVER_CLIENT_ID=<Naver client id>
VALLY_PUBLIC_NAVER_CLIENT_SECRET=<Naver client secret>
VALLY_COLLECTOR_ADMINS=<provider:subject>
ANTHROPIC_API_KEY=<운영자 Anthropic 키>
```

다중 사용자 `tikk-api`의 env 파일에는 `TIKK_API_ANTHROPIC_API_KEY`를 둔다(예: `deploy/multiuser/api.env.example`). 이 키도 서버 PC 환경에만 있다.

`VALLY_PUBLIC_ORIGIN`이 IdP callback 주소(`https://tikk.trading/v1/auth/google/callback`, `https://tikk.trading/v1/auth/naver/callback`)를 만든다. `VALLY_COLLECTOR_ADMINS`를 쓰면 `VALLY_COLLECTOR_SOCKET`도 필요하다. `ANTHROPIC_API_KEY`는 백테스트 AI 도우미의 운영자 키이고, 없으면 AI 도우미만 꺼진다. 모델·한도 설정은 [`backtest-api.md`](backtest-api.md)에 있다. 배포는 승인 뒤 `scripts/deploy.py`로 반영한다.

## 공개 입구: Cloudflare Tunnel (ADR 0059)

공개 리스너는 루프백 포트(`VALLY_PUBLIC_BIND`)만 연다. 인터넷 입구는 서버 PC에서 바깥으로 연결하는 `cloudflared`가 맡고, 서버 PC에 외부 인바운드 포트를 열지 않는다. 운영자 리스너(`VALLY_BIND`)는 `tailscale serve`(tailnet 전용, [ADR 0036](adr/0036-remote-access-goes-through-tailscale-serve-and-a-configured-tailnet-name.md))로만 두고 `cloudflared` ingress에 넣지 않는다. 웹 공개판은 운영하지 않는다([ADR 0045](adr/0045-desktop-app-runs-a-personal-engine-and-the-server-keeps-login-and-shared-data.md)). 과거 시험으로 브라우저에 키를 넣어 둔 적이 있으면 그 출처의 브라우저 자료(IndexedDB `vally-key-vault`)를 지워 없앤다.

### 출처와 IdP 등록값

- **공용 서버 출처**: `VALLY_PUBLIC_ORIGIN=https://tikk.trading` (데스크톱 앱 개인 엔진의 `VALLY_ACCOUNT_SERVER_URL`도 같은 값)
- **Google Cloud OAuth 클라이언트("웹 애플리케이션")**: 승인된 도메인 `tikk.trading`, 승인된 리디렉션 URI `https://tikk.trading/v1/auth/google/callback`, 자바스크립트 원본 비움, 정문 `tikk-api` 기준 범위 `openid profile email` 요청(`name`·`given_name`과 `email_verified=true`인 `email`만 저장, `picture` 무시. 커넥터 계정 서버 `account-server`는 기존처럼 `openid`만 유지)
- **네이버 개발자센터(PC 웹)**: 서비스 URL `https://tikk.trading`, Callback URL `https://tikk.trading/v1/auth/naver/callback`, 제공 정보는 회원 고유 번호(`response.id`)와 별명(`response.nickname`)·이메일(`response.email`) 세 가지다. 성별·연령대는 받지 않는다. 네이버 `id`는 애플리케이션마다 다르므로 운영 앱은 하나만 만들어 유지하고 개발용 앱을 따로 둔다.

공개 리스너 문(`crates/server/src/public/gate.rs`)이 `/api/*`를 세션 필요 경로로 분류하므로 callback은 `/api/auth/...`가 아니라 `/v1/auth/{provider}/callback`으로 등록한다. 커넥터 흐름, 브라우저 흐름, 데스크톱 앱 로그인 넘겨주기(`/v1/app-login/start`)는 모두 같은 callback을 쓴다.

### 개인정보 처리 안내

랜딩 화면의 "키와 개인정보" 칸(`web/src/features/landing/slides.ts`의 `SERVER_NOTES`)과 로그인 창 안내가 사용자에게 보이는 처리 안내다. 별도의 개인정보처리방침 화면은 아직 없다.

| 로그인 | 받는 정보 | 쓰임 |
|---|---|---|
| 네이버 | 고유 식별자, 닉네임, 이메일 | 계정 표시, 알림, 계정 찾기 |
| Google | 고유 번호(`sub`), 이름(`name`/`given_name`), 확인된 이메일(`email`) | 계정 표시, 알림, 계정 찾기 |

정문 `tikk-api` 기준 이름(닉네임)과 이메일은 로그인할 때마다 최신 값으로 계정 행(`accounts.nickname`, `accounts.email`)을 덮어쓴다. 공급자가 값을 주지 않거나 Google 이메일이 미확인(`email_verified != true`)이면 비워 둔다. 이름 값이 왔지만 쓸 수 없으면 기존에 저장한 이름을 그대로 둔다. 커넥터 계정 서버(`account-server`)는 기존처럼 `openid`만 쓰고 이름·이메일을 저장하지 않는다. 이메일로 다른 계정을 잇지 않는다. 로그·감사 기록에는 이름(닉네임)과 이메일을 남기지 않고, 계정을 지우면 행과 함께 사라진다.

### `cloudflared`와 Cloudflare 엣지 설정

- **터널 ingress**: `tikk.trading`을 `http://127.0.0.1:<공개 포트>`로만 연결하고 원래 `Host: tikk.trading` 헤더를 그대로 넘긴다. 공개 리스너는 모든 요청의 `Host`가 `tikk.trading`과 일치하는지 확인한다.
- **자격 증명 보호**: `cloudflared` 자격 증명 파일은 권한 `600`, 서비스 사용자 소유로 둔다. 유출이 의심되면 Cloudflare 대시보드에서 터널 토큰과 자격 증명을 즉시 폐기하고 재발급한다.
- **DNS와 TLS**: 네임서버를 Cloudflare로 옮기고 DNSSEC와 CAA 레코드를 켠다. TLS 최소 버전은 1.2, HTTP 요청은 HTTPS로 301 리다이렉트, HSTS는 `max-age=31536000`으로 둔다.
- **캐시 금지**: `/v1/*`와 `/api/*`는 Cloudflare 엣지에서 캐시하지 않는다. 302 응답과 `Set-Cookie`가 캐시되면 세션이나 로그인 흐름이 섞일 수 있다.
- **엣지 속도 제한**: `/v1/auth/*/start`, `/v1/session/*/start`, `/v1/app-login/start`를 IP당 분당 10회 안팎으로 제한한다. 서버 안 전체 로그인 시작 버킷(`VALLY_PUBLIC_LOGIN_PER_MINUTE`)은 그대로 유지한다.
- **집 IP 직접 입구**: [공개 입구](cloud-entry.md)로 DNS를 전환한 이름에는 위의 Cloudflare 엣지 설정(HTTP 리다이렉트, 캐시, 속도 제한)이 걸리지 않는다. 다중 사용자 `tikk-api`의 IP 한도는 `TIKK_API_CLIENT_IP_HEADER=CF-Connecting-IP`로 켜며, `deploy/multiuser/Caddyfile`이 두 입구 모두에서 그 헤더를 덮어쓴다(guard G1 배포 뒤).

공개 출처(`tikk.trading`)와 운영자 tailnet 이름(`*.ts.net`)은 서로 다른 등록 도메인이라 브라우저에서 다른 사이트(`cross-site`)로 분리된다. 호스트 전용 `__Host-` 쿠키는 `tikk.trading`에만 묶인다. 운영자 리스너의 `Host`·`Origin`·`Sec-Fetch-Site` 검사([ADR 0036](adr/0036-remote-access-goes-through-tailscale-serve-and-a-configured-tailnet-name.md), [ADR 0040](adr/0040-the-public-listener-serves-browser-logins-and-shared-data-apart-from-the-operator-listener.md))도 그대로 유지한다. 대안인 VPS + Caddy(Let's Encrypt) 구성은 [ADR 0059](adr/0059-public-entrance-is-tikk-trading-through-cloudflare-tunnel.md)와 [계정 서버 운영](account-server-operations.md)을 본다.

## 데스크톱 앱 로그인 넘겨주기(`tikk-api`)

데스크톱 앱은 내장 웹뷰 안에서 OAuth를 열지 않고 기본 브라우저와 루프백 PKCE로 웹 세션을 넘겨받는다. IdP에 등록한 callback 주소(`/v1/auth/{provider}/callback`)는 그대로 둔다.

- **`GET /v1/app-login/start`**: 질의 매개변수 `provider`(`google`·`naver`), `challenge`(S256 base64url 43자), `port`(`1024`~`65535` 정수), `state`(16~128자 unreserved)를 검증하고 임시 로그인 쿠키를 심은 뒤 IdP 인가 주소로 `302`한다. 대기 중인 앱 로그인 수는 `pending_login_limit`로 제한한다.
- **`GET /v1/auth/{provider}/callback` (앱 흐름)**: 기본 브라우저에 세션 쿠키를 심지 않는다. 임시 로그인 쿠키를 비우고 32바이트 난수 일회용 코드(유효 60초, 1회용, `challenge`에 묶임)를 만들어 `http://127.0.0.1:<port>/done?code=<코드>&state=<state>`로 `302`한다. 취소·IdP 실패·가입 상한 같은 거절은 `error=<사유>&state=<state>`로 돌려보낸다. 돌아가는 호스트는 `127.0.0.1` 고정이다.
- **`POST /v1/app-login/finish`**: `Origin`이 공개 출처와 같아야 하며 본문(`application/json` 또는 `application/x-www-form-urlencoded`, 4 KiB 상한)으로 `code`와 `verifier`를 받는다. 조회 시점에 일회용 코드를 바로 소진해 잘못된 `verifier` 시도가 같은 코드를 다시 쓰지 못하게 막고, S256 검증을 통과하면 웹과 같은 세션 쿠키(`__Host-tikk_session`, `Path=/; HttpOnly; SameSite=Lax; Secure`)를 실어 `/`로 `303 See Other`한다.
- **메모리 보관과 재시작**: 대기 중인 앱 로그인과 60초 일회용 코드는 `tikk-api` 메모리에 해시로만 둔다. 로그인 도중 `tikk-api`가 재시작되면 진행 중이던 흐름은 만료·무효 처리되어 기본 브라우저에 세션이 생기지 않으며 앱에서 다시 로그인한다. `/v1/*` 캐시 금지 규칙이 `/v1/app-login/*`도 함께 덮는다.

## 사용자 읽기 한도(`tikk-api`)

로그인한 계정의 공용 읽기 한도는 `api` 한 곳에서 건다. 묶음·값·거절 모양은 [계정별 읽기 한도](shared-reads.md#계정별-읽기-한도)에 있다.

- **설정.** 시세 원천 묶음만 `TIKK_API_QUERY_PER_SECOND`(기본 20)·`TIKK_API_QUERY_BURST`(기본 120)로 바꾸고 재시작한다. 이미 넣어 둔 값은 그대로 읽는다. 몰아 받는 수를 120보다 낮추면 큰 작업 공간을 열 때 거절이 날 수 있다.
- **확인.** 거절이 있으면 `journalctl`에 `계정 읽기 한도로 거절했습니다` 경고가 계정·묶음마다 분당 한 번 남는다(`account`는 지문, `class`는 묶음). 누적 수는 `GET /v1/ops/status`의 `reads.rejections`다. 재시작하면 0부터다.

## AI 보조 운영(`tikk-api`)

백테스트 AI 도우미는 운영자 키 하나로 모든 계정이 쓴다([ADR 0077](adr/0077-ai-assist-runs-on-an-operator-key-with-an-atomic-usage-ledger.md)). 비용 통제는 세 겹이다.

- **개인 한도.** 계정당 하루 30회·한 달 300회·하루 30만·한 달 300만 토큰(`TIKK_API_AI_*`). 시도마다 1회로 센다. 계정별 덮어쓰기와 차단은 `ai_limits`(등급 `free`·`plus`·`blocked`)에 넣는다. 화면이 없어 운영자가 DB에 넣는다.
- **전역 예산.** 하루(KST) 10달러(`TIKK_API_AI_DAILY_BUDGET_USD`). 시도 전에 최악 비용을 잡아 두므로 예산을 넘지 않는다. 80%에 처음 닿은 날 `AI 보조 하루 예산이 경고 비율에 닿았습니다` 경고 로그가 한 번 남는다. 닫히면 사용자는 503 `ai_budget_exhausted`를 받고 개인 사용량은 줄지 않는다. 다음 KST 자정에 다시 열린다.
- **공급자 차단기.** 연속 실패가 `TIKK_API_AI_BREAKER_FAILURES`번이면 `TIKK_API_AI_BREAKER_COOLDOWN_SECS`초 동안 공급자를 부르지 않고 503 `ai_upstream_paused`를 준다. 키가 거절되면(401·403) 한 번에 열린다. 닫힘 시간이 지나면 다음 요청 하나가 시험 호출이 된다.

살펴볼 것.

- 지금 열린 예약이 오래 남으면(`ai_reservations`) `ai_expire`가 돌고 있는지 본다. 프로세스가 죽어도 120초 뒤 잡아 둔 값으로 정산된다.
- 사용량 요약 도구나 라우트는 없다. 시도별 결과·토큰·비용·공급자 상태 코드·지연은 `ai_events`에 남으니 필요하면 SQL로 직접 집계한다. 말·코드·응답은 어디에도 저장하지 않는다.
- 키를 바꾸거나 끄려면 env를 고치고 재시작한다. 키가 없으면 AI 보조만 `AI 보조 꺼짐`이 되고 0층 해석기는 그대로 돈다.

## 운영자 역할(`tikk-api`)

정문의 운영 화면 자료는 `/v1/ops/*`로 준다. 이 경로는 읽기 전용이고, 서버 상태를 바꾸는 조작(수집기 재시작, 키 교체, 차단 목록)은 지금처럼 Tailscale SSH에서 한다.

- **허용 목록.** `TIKK_API_OPERATORS`에 계정 ID(base64url)를 쉼표로 이어 적는다. 형식은 `TIKK_API_CATALOG_EDITORS`와 같고, 틀린 값이 있으면 시작하지 않는다. 시작할 때 읽으므로 바꾼 뒤에는 재시작한다. 비어 있으면 운영자가 없다.
- **포함 관계.** 운영자는 추천 테마 편집자를 포함한다. `TIKK_API_OPERATORS`에만 있는 계정도 카탈로그를 게시한다. 편집자 목록에만 있는 계정은 운영 경로를 열지 못한다.
- **세션 표시.** `GET /v1/session`의 `roles`는 `operator`, `catalog_editor`를 담는다. 화면 표시용이며 서버는 요청마다 다시 확인한다.
- **404 규칙.** 로그인하지 않으면 `401`, 운영자가 아니면 어떤 메서드든 없는 경로와 같은 `404`다. 운영자가 `GET`·`HEAD` 밖의 메서드를 보내면 `405`다.
- **감사.** 운영 자료를 읽은 사실을 계정 감사에 `ops_viewed`(`surface`: `status`, `collector`)로 남긴다. 세션과 표면마다 1시간에 한 번이고, 응답을 늦추지 않게 따로 쓴다. 중복 판정은 프로세스 메모리에 있어 재시작 뒤 첫 조회는 다시 남는다.
- **한도.** 운영 경로 전체의 동시 처리는 2이고, 넘으면 기다리지 않고 `503`과 `retryAt`을 준다. 계정당 읽기는 초당 2, 몰아 10이며 넘으면 `429`와 `retryAt`이다. 두 한도는 사용자 읽기 한도와 따로 센다.
- **오류 본문.** `/v1/ops/*`와 `/internal/v1/*`의 오류는 평탄한 `{"code", "message"}`다. 다시 보낼 시각이 있으면 `retryAt`(Unix 초)을 더한다.
- **확인.** `GET /v1/ops/whoami`는 `{"roles": [...]}`만 답한다.

### 서비스 상태 `GET /v1/ops/status`

`api` 프로세스가 이미 가진 값을 한 번에 답한다. `{"state": "known", "value": …}` 또는 `{"state": "unknown"}`인 칸은 그 값만 못 읽어도 나머지가 온다. 시각은 Unix 초이고 나이는 화면이 계산한다. 계정·키·파일 경로는 싣지 않는다.

| 칸 | 내용 |
|---|---|
| `accounts` | 가입 상한 `limit`과 계정 수 `count` |
| `reads.rejections` | 이 프로세스가 시작한 뒤 [계정별 읽기 한도](shared-reads.md#계정별-읽기-한도)로 거절한 수. 분류는 `source`, `shared`, `pattern_search`, `backtest`, `backtest_sweep` |
| `reads.queryLanes` | 조회 풀 차선의 열림·냉각 수. 수집 감독 데몬의 상태에서 읽으며, 데몬이 없거나 정상이 아니면 `unknown` |
| `reads.backtest` | 실행 중·대기 중인 백테스트 수 |
| `sharedData` | 공용 자료 종류별 마지막 판의 시각 `asOf`. 읽은 판이 없으면 `null` |
| `screenerCopy` | 스크리너 사본의 켜짐 여부, 세대 번호, 파일 수정 시각 |
| `upstream` | 조회 응답에서 마지막으로 본 시세 원천 판정(`up`, `suspect`, `outage`, `probing`, `recovering`)과 본 시각. 시작 뒤 본 적이 없으면 `unknown` |
| `assist` | AI 보조 켜짐 여부와 오늘(KST) 호출 수·비용·예약 비용(백만분의 1달러). 이번 달(KST) 합계 `month` |
| `hub` | 시세 노드의 연결 수, 프레임을 보낸 묶음 수와 보낸 프레임 수, 느린 연결이 건너뛴 프레임 수, 수집 계획 적재·종목 수·끊긴 스트림 수, 고래 원천 켜짐 |
| `generatedAt` | 이 답을 만든 시각 |

- 답은 5초 동안 다시 쓴다. 그동안은 시세 노드와 저장소를 다시 부르지 않는다.
- `hub`는 `TIKK_API_FEED_INTERNAL_URL`(예: `http://127.0.0.1:8792`)의 `/internal/v1/health`를 읽는다. 경로 없는 루프백 http 주소만 받고, 다른 값이면 시작하지 않는다. 비우거나 2초 안에 답이 없으면 `unknown`이다. 묶음당 프레임 수는 `framesSent / batches`다.
- 시세 노드의 `/internal/v1/health`는 개수와 켜짐 여부만 답한다. 공개 입구에서는 `/internal/*`를 열지 않는다.
- 새 `hub` 값은 `tikk-api`와 시세 노드를 둘 다 새 판으로 올려야 보인다. 옛 시세 노드면 `hub`만 `unknown`이다.

### 수집 현황 `GET /v1/ops/collector/{status,coverage,disk}`

수집 감독 데몬의 [상태 API](collector-status-api.md)를 읽어, 운영자 리스너의 `/api/collector/*`와 같은 모양으로 답한다. 읽기 요청만 보내며 `access` 경로는 없다(화면은 세션의 `roles`로 판단한다).

- **설정.** `TIKK_API_COLLECTOR_SOCKET`에 데몬 소켓의 절대 경로를 적는다. 비우면 세 경로는 `404` `not_prepared`다. `tikk-api`를 돌리는 사용자가 그 소켓(권한 600)을 열 수 있어야 한다. 지금 운영 배치는 `tikk-api`가 수집기와 같은 사용자의 user 유닛이고 샌드박스가 없어 이 값만 주면 닿는다. 저장소의 `deploy/multiuser/tikk-api.service`(`DynamicUser=yes`, `ProtectHome=yes`) 배치로 옮길 때만, 수집 사용자로 도는 `systemd-socket-proxyd`가 그룹이 접근할 수 있는 소켓(0660)을 `/run` 아래에 열어 넘기고 `tikk-api`에 `SupplementaryGroups`를 주어야 한다.
- **제한 시간.** 데몬이 2초 안에 답하지 않거나 요청을 거절하면 `503` `collector_unavailable`과 `retryAt`이다.
- **다시 쓰기.** `status`는 5초, `coverage`와 `disk`는 30초 동안 같은 답을 쓴다. 겹친 요청은 앞의 읽기를 기다려 같은 답을 받고, 실패한 답은 5초 동안 다시 쓴다. 데몬이 받는 요청 수는 보는 사람 수와 무관하다.
- **데몬이 꺼진 때.** `status`는 `200`에 `judgment: "down"`과 마지막으로 본 상태를 준다. 마지막 상태는 `tikk-api` 프로세스 메모리에 있어, 아무도 보지 않던 동안의 상태는 남지 않는다. `coverage`와 `disk`는 `503`이다.
- **운영자 리스너와 다른 점.** 상시 감시 연결을 두지 않고 요청이 있을 때 묻는다. 그래서 `checking`·`unresponsive` 판정은 나오지 않고, 응답이 없으면 `503`이다. 데몬 알림(`collector_daemon`)은 보내지 않으므로 화면이 주기 조회한다.

### 테마 CLI 작업 공간

`scripts/themes.py`([히트맵 테마 CLI](heatmap-themes-cli.md))가 쓰는 [내부 경로](heatmap-catalog-api.md#내부-경로-cli)다. `TIKK_API_CATALOG_TOKEN`과 `TIKK_API_CATALOG_WORKSPACE`(작업 공간 계정 하나, 운영자나 카탈로그 편집자)를 주고 재시작한다. `/internal/*`은 공개 호스트에서 404이므로 개발 PC에서는 SSH 포워드로 닿는다.

## 운영 단계 P0~P5

★는 사용자 승인이 필요하다.

| 단계 | 누가 | 내용 |
|---|---|---|
| P0 ★ | 사용자 | 도메인 `tikk.trading` 소유와 자동 갱신을 확인하고 네임서버를 Cloudflare로 옮겨 DNSSEC·CAA를 켠다. Google OAuth 동의 화면(홈페이지·개인정보처리방침·이용약관 URL, `tikk.trading` 도메인 확인)과 네이버 검수 조건을 콘솔에서 확인한다 |
| P1 ★ | 사용자 | Google Cloud OAuth 클라이언트와 네이버 앱을 운영용으로 등록한다. callback은 `https://tikk.trading/v1/auth/google/callback`, `https://tikk.trading/v1/auth/naver/callback`이다. client id·secret은 서버 PC의 env 파일(권한 600)에만 둔다 |
| P2 ★ | 오케스트레이터 | 서버 PC 배포 env에 `VALLY_PUBLIC_ORIGIN=https://tikk.trading` 등 공개 설정을 더하고, 승인 뒤 `scripts/deploy.py`로 반영한다 |
| P3 | 오케스트레이터 | 터널을 인터넷에 열기 전 서버 PC 루프백에서 `Host: tikk.trading` 요청으로 공개 리스너, 운영자 라우트 404, `GET /api/public-usage` 계수를 확인한다 |
| P4 ★ | 사용자·오케스트레이터 | 사용자가 Cloudflare Tunnel(`cloudflared`)과 엣지 규칙(TLS 1.2+, HSTS, `/v1/*`·`/api/*` 캐시 끄기, 로그인 시작 IP당 분당 10회)을 켠다 |
| P5 | 오케스트레이터 | 되돌리기를 확인한다 |

P3 확인 목록:

- `Host: tikk.trading`으로 로그인 시작, 셋업 저장, 공용 자료 읽기가 동작하고 운영자 라우트(`/api/system/*`, `/api/trading/*`, `/api/ws`)가 404인지 본다.
- 공개 출처에서 운영자 `/api/ws`, 단순 `POST`, `no-cors` `GET`이 거절되는지 본다.
- `GET /api/public-usage`(운영자 리스너)의 계수가 쌓이는지 본다.

P4 확인 목록:

- `https://tikk.trading`으로 들어오는 요청의 `Host` 모양과 `CF-Connecting-IP` 헤더를 확인한다. `VALLY_PUBLIC_CLIENT_IP_HEADER=CF-Connecting-IP`로 앱 안 IP별 로그인 시작 버킷(`VALLY_PUBLIC_LOGIN_PER_IP_PER_MINUTE`)을 켜고 `X-Forwarded-For` 등 다른 헤더는 무시한다.
- 테스트 계정으로 Google·네이버 로그인 왕복과 실패 경로(취소, state 재사용, 만료 state, 다른 브라우저 callback), 탈퇴 뒤 재가입을 확인한다.
- 응답 헤더(`Set-Cookie`의 `__Host-`·`Secure`·`HttpOnly`·`SameSite=Lax`, HSTS)와 `journalctl` 로그에 secret·code·state·토큰이 남지 않는지 확인한다.
- 바깥망에서 운영자 라우트가 404이고 운영자 주소(`*.ts.net`)는 tailnet 전용으로 남아 있는지 확인한다.
- 터널 너머의 보드·스크리너 결과 전송 시간과 `GET /api/public-usage` 계수를 확인한다.

P5 되돌리기: `cloudflared` 서비스를 멈추고, 공개 설정(`VALLY_PUBLIC_*`)을 지우고, `vally-server`를 재시작한다. 지금과 같아야 한다.

## 계수 읽는 법

한도를 바꿀 근거는 두 곳에 있다.

- **운영자 리스너 전용 `GET /api/public-usage`.** 공개 리스너에서는 세션이 없으면 401, 세션이 있으면 404다. 시작 뒤 누적값을 낸다.
  - `bundles`: 묶음별 계수. 묶음은 `rankings`, `market_overview`, `screener_run`, `screener_live`, `board`, `flow`, `shared`(그 밖 공용 자료), `user_data`, `login`이다. 값은 `responses`(응답 수), `tooManyRequests`(429 횟수), `unavailable`(503 횟수), `rejectedSymbols`(테마에 없어 거절한 종목 수, 흐름만, 0이면 나오지 않는다).
  - `cacheHits`: 스크리너 상태 캐시의 적중 수(`screenerStatus`).
  - `screenerLive`: 스크리너 자동 갱신 계수. `unchanged`(자료 세대가 같아 판정 없이 돌려준 수), `judged`(이 요청이 판정한 수), `shared`(같은 자료 세대의 다른 요청 판정을 공유한 수), `rejected`(조건식 수·분당 판정 한도로 `429` 거절한 수).
  - `sharedData`: 공용 자료 종류별(`probe`, `kiwoom-themes`, `market-overview`, `snapshot-krx`, `snapshot-combined`, `snapshot-nxt`, `minute`, `rankings`) `ageSecs`(지금 쓰는 판의 기준 시각부터 흐른 초. 아직 읽은 판이 없으면 `null`. `minute`은 늘 `null`)와 `readErrors`(읽지 못해 이전 판을 둔 횟수).
  - `screenerResults`: 스크리너 결과 재사용 `hits`(다른 요청이 판정한 결과를 다시 쓴 횟수)와 `misses`(이 요청이 판정한 횟수). 공용 자료를 읽을 때만 있다.
  - `topAccounts`: 요청 수 상위 계정 10개(`provider:subject`).
  - `operatorKiwoomLatency`: 운영자 리스너의 키움 경로 응답 시간. 이번 분(`current`)과 지난 분(`lastMinute`)의 표본 수, p50, 최대(밀리초).
- **분마다 로그 한 줄.** 그 분에 공개 요청이 하나라도 있었을 때만 `공개 사용량 {…}` 한 줄에 위 JSON을 담는다.

429가 자주 나오는 묶음은 그 묶음의 한도를 올리거나 사용 패턴을 본다. 503이 늘면 동시 처리 한도를 본다. 자료 종류의 `ageSecs`가 그 자료의 주기(순위 10초, 보드 30초, 흐름·시장 개요 60초)의 몇 배를 넘거나 `readErrors`가 늘면 수집 데몬을 확인한다. `screenerResults`의 `hits`가 낮으면 사용자가 서로 다른 조건식으로 실행한다는 뜻이다.

### 차단 계정 넣는 법

1. `topAccounts`에서 요청이 유난히 많은 계정을 찾는다. 값이 `provider:subject`다.
2. env의 `VALLY_PUBLIC_BLOCKED_ACCOUNTS`에 쉼표로 이어 적는다. 예: `google:1234567890,naver:abcdefg`.
3. 재시작한다. 목록의 계정은 세션 확인에서 401이고 로그인도 거절된다.

## 받아들일 한계

- **같은 프로세스.** 공개 처리 중 panic이 운영자 쪽과 나눠 쓰는 `std::sync::Mutex`를 오염시키면 운영자 쪽도 계속 실패할 수 있다. 공개 라우터는 panic을 잡고(`500`), 동시 처리와 시간 상한으로 자원 고갈을 막지만 구조로 없애지는 못한다.
- **프록시 헤더 전제.** `VALLY_PUBLIC_CLIENT_IP_HEADER`를 설정하지 않으면 클라이언트 IP를 알지 못해 로그인 시작 전체 버킷을 한 사람이 다 쓸 수 있다. 설정할 때는 루프백에 묶인 공개 리스너 앞에 그 헤더를 덮어쓰는 프록시(예: Cloudflare Tunnel의 `CF-Connecting-IP`)만 연결해야 한다. 다중 사용자 구성에서는 `deploy/multiuser/Caddyfile`이 그 프록시다. 직접 연결이면 원격 주소로, 루프백 터널이면 터널이 준 값으로 `CF-Connecting-IP`와 `X-Tikk-Client-Ip`를 덮어쓴다.
- **엣지 TLS 종료.** Cloudflare Tunnel은 Cloudflare 엣지에서 TLS를 끝낸다. 쿠키와 토큰이 Cloudflare 엣지를 평문으로 지나고 서울 PoP 경유 구간이 더해진다([ADR 0059](adr/0059-public-entrance-is-tikk-trading-through-cloudflare-tunnel.md)). [집 IP 직접 입구](cloud-entry.md)로 전환한 이름은 서버 PC의 Caddy가 TLS를 끝내며, 방패 모드일 때만 이 한계가 돌아온다.
- **오래된 브라우저의 `no-cors` `GET`.** `Sec-Fetch-Site`를 보내지 않는 브라우저의 Origin 없는 `GET`은 운영자 리스너에 닿는다. 응답은 읽히지 않는다.
- **가입 상한 선점.** 가입 100명이 차면 새 가입이 막힌다. 차단 목록이 있으므로 받아들인다.
- **시작 시간.** 공개 리스너는 시작할 때 화면 파일을 읽고 br·gzip 사본을 만든다. 걸린 시간은 시작 로그의 `공개 화면 파일을 메모리에 올렸습니다`에 `elapsed_ms`로 남는다.
