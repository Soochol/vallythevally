# 공용 서비스 운영(`tikk-api`)

다중 사용자 정문 `tikk-api`(`crates/api`)의 로그인·한도·AI 보조·운영 경로 절차입니다([ADR 0084](adr/0084-the-api-store-is-one-sqlite-file-held-by-one-process-and-writes-are-serialized-globally.md), [ADR 0087](adr/0087-operators-use-the-front-door-with-read-only-ops-routes-and-ssh-admin-channel.md)). 전체 배포 설정은 [다중 사용자 배포](multiuser-deploy.md)와 [공개 입구](cloud-entry.md)를 따릅니다.

### 출처와 IdP 등록값

- **공용 서버 출처**: `TIKK_API_PUBLIC_ORIGIN=https://tikk.trading`
- **Google Cloud OAuth 클라이언트("웹 애플리케이션")**: 승인된 도메인 `tikk.trading`, 승인된 리디렉션 URI `https://tikk.trading/v1/auth/google/callback`, 자바스크립트 원본 비움, 정문 `tikk-api` 기준 범위 `openid profile email` 요청(`name`·`given_name`과 `email_verified=true`인 `email`만 저장, `picture` 무시)
- **네이버 개발자센터(PC 웹)**: 서비스 URL `https://tikk.trading`, Callback URL `https://tikk.trading/v1/auth/naver/callback`, 제공 정보는 회원 고유 번호(`response.id`)와 별명(`response.nickname`)·이메일(`response.email`) 세 가지다. 성별·연령대는 받지 않는다. 네이버 `id`는 애플리케이션마다 다르므로 운영 앱은 하나만 만들어 유지하고 개발용 앱을 따로 둔다.

### 개인정보 처리 안내

랜딩 화면의 "키와 개인정보" 칸(`web/src/features/landing/slides.ts`의 `SERVER_NOTES`)과 로그인 창 안내가 사용자에게 보이는 처리 안내다. 개인정보처리방침과 이용약관은 `web/public/privacy.html`·`terms.html`이다.

| 로그인 | 받는 정보 | 쓰임 |
|---|---|---|
| 네이버 | 고유 식별자, 닉네임, 이메일 | 계정 표시, 알림, 계정 찾기 |
| Google | 고유 번호(`sub`), 이름(`name`/`given_name`), 확인된 이메일(`email`) | 계정 표시, 알림, 계정 찾기 |

정문 `tikk-api` 기준 이름(닉네임)과 이메일은 로그인할 때마다 최신 값으로 계정 행(`accounts.nickname`, `accounts.email`)을 덮어쓴다. 공급자가 값을 주지 않거나 Google 이메일이 미확인(`email_verified != true`)이면 비워 둔다. 이름 값이 왔지만 쓸 수 없으면 기존에 저장한 이름을 그대로 둔다. 이메일로 다른 계정을 잇지 않는다. 로그·감사 기록에는 이름(닉네임)과 이메일을 남기지 않고, 계정을 지우면 행과 함께 사라진다.

- **클라이언트 IP**: 다중 사용자 `tikk-api`의 IP 한도는 `TIKK_API_CLIENT_IP_HEADER=CF-Connecting-IP`로 켜며, `deploy/multiuser/Caddyfile`이 직접 입구와 터널 입구 모두에서 그 헤더를 덮어쓴다. 한도는 IP당 초당 50, 몰아 200이다. 한도를 넘은 요청은 `429`와 평탄한 `{"code", "message", "retryAt"}`, `Retry-After`를 받고, 웹은 `retryAt` 뒤에 조회를 다시 보낸다. 로그인 경로는 JSON 대신 안내 화면을 받는다. 거절하면 `journalctl`에 `IP 요청 한도로 거절했습니다` 경고가 IP마다 분당 한 번 남는다. IP는 지문(`client`, 해시 앞 8자리)으로만, 경로는 앞 두 마디(`route`, 예: `/api/bars`)만 적는다. 누적 수는 `GET /v1/ops/status`의 `reads.rejections`에서 `client_ip`다.
- **터널 입구의 TLS 종료**: [직접 입구](cloud-entry.md)는 서버 PC의 Caddy가 TLS를 끝낸다. 방패 모드로 터널을 쓰는 동안에는 Cloudflare 엣지가 TLS를 끝내므로 쿠키와 토큰이 엣지를 평문으로 지난다.

## 데스크톱 앱 로그인 넘겨주기(`tikk-api`)

데스크톱 앱은 내장 웹뷰 안에서 OAuth를 열지 않고 기본 브라우저와 루프백 PKCE로 웹 세션을 넘겨받는다. IdP에 등록한 callback 주소(`/v1/auth/{provider}/callback`)는 그대로 둔다.

- **`GET /v1/app-login/start`**: 질의 매개변수 `provider`(`google`·`naver`), `challenge`(S256 base64url 43자), `port`(`1024`~`65535` 정수), `state`(16~128자 unreserved)를 검증하고 임시 로그인 쿠키를 심은 뒤 IdP 인가 주소로 `302`한다. 대기 중인 앱 로그인 수는 `pending_login_limit`로 제한한다.
- **`GET /v1/auth/{provider}/callback` (앱 흐름)**: 기본 브라우저에 세션 쿠키를 심지 않는다. 임시 로그인 쿠키를 비우고 32바이트 난수 일회용 코드(유효 60초, 1회용, `challenge`에 묶임)를 만들어 `http://127.0.0.1:<port>/done?code=<코드>&state=<state>`로 `302`한다. 취소·IdP 실패·가입 상한 같은 거절은 `error=<사유>&state=<state>`로 돌려보낸다. 돌아가는 호스트는 `127.0.0.1` 고정이다.
- **`POST /v1/app-login/finish`**: `Origin`이 공개 출처와 같아야 하며 본문(`application/json` 또는 `application/x-www-form-urlencoded`, 4 KiB 상한)으로 `code`와 `verifier`를 받는다. 조회 시점에 일회용 코드를 바로 소진해 잘못된 `verifier` 시도가 같은 코드를 다시 쓰지 못하게 막고, S256 검증을 통과하면 웹과 같은 세션 쿠키(`__Host-tikk_session`, `Path=/; HttpOnly; SameSite=Lax; Secure`)를 실어 `/`로 `303 See Other`한다.
- **메모리 보관과 재시작**: 대기 중인 앱 로그인과 60초 일회용 코드는 `tikk-api` 메모리에 해시로만 둔다. 로그인 도중 `tikk-api`가 재시작되면 진행 중이던 흐름은 만료·무효 처리되어 기본 브라우저에 세션이 생기지 않으며 앱에서 다시 로그인한다. `/v1/*` 캐시 금지 규칙이 `/v1/app-login/*`도 함께 덮는다.

## 사용자 읽기 한도(`tikk-api`)

로그인한 계정의 공용 읽기 한도는 `api` 한 곳에서 건다. 묶음·값·거절 모양은 계정별 읽기 한도(`crates/api/src/read_limit.rs`)에 있다.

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
| `reads.rejections` | 이 프로세스가 시작한 뒤 계정별 읽기 한도(`crates/api/src/read_limit.rs`)로 거절한 수. 분류는 `source`, `shared`, `pattern_search`, `backtest`, `backtest_sweep`이고, `client_ip`는 IP 요청 한도로 거절한 수다 |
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

수집 감독 데몬의 상태 API(`crates/collector/src/supervise/status.rs`)를 읽어, 운영자 리스너의 `/api/collector/*`와 같은 모양으로 답한다. 읽기 요청만 보내며 `access` 경로는 없다(화면은 세션의 `roles`로 판단한다).

- **설정.** `TIKK_API_COLLECTOR_SOCKET`에 데몬 소켓의 절대 경로를 적는다. 비우면 세 경로는 `404` `not_prepared`다. `tikk-api`를 돌리는 사용자가 그 소켓(권한 600)을 열 수 있어야 한다. 지금 운영 배치는 `tikk-api`가 수집기와 같은 사용자의 user 유닛이고 샌드박스가 없어 이 값만 주면 닿는다. 저장소의 `deploy/multiuser/tikk-api.service`(`DynamicUser=yes`, `ProtectHome=yes`) 배치로 옮길 때만, 수집 사용자로 도는 `systemd-socket-proxyd`가 그룹이 접근할 수 있는 소켓(0660)을 `/run` 아래에 열어 넘기고 `tikk-api`에 `SupplementaryGroups`를 주어야 한다.
- **제한 시간.** 데몬이 2초 안에 답하지 않거나 요청을 거절하면 `503` `collector_unavailable`과 `retryAt`이다.
- **다시 쓰기.** `status`는 5초, `coverage`와 `disk`는 30초 동안 같은 답을 쓴다. 겹친 요청은 앞의 읽기를 기다려 같은 답을 받고, 실패한 답은 5초 동안 다시 쓴다. 데몬이 받는 요청 수는 보는 사람 수와 무관하다.
- **데몬이 꺼진 때.** `status`는 `200`에 `judgment: "down"`과 마지막으로 본 상태를 준다. 마지막 상태는 `tikk-api` 프로세스 메모리에 있어, 아무도 보지 않던 동안의 상태는 남지 않는다. `coverage`와 `disk`는 `503`이다.
- **운영자 리스너와 다른 점.** 상시 감시 연결을 두지 않고 요청이 있을 때 묻는다. 그래서 `checking`·`unresponsive` 판정은 나오지 않고, 응답이 없으면 `503`이다. 데몬 알림(`collector_daemon`)은 보내지 않으므로 화면이 주기 조회한다.

### 테마 CLI 작업 공간

`scripts/themes.py`([히트맵 테마 CLI](heatmap-themes-cli.md))가 쓰는 내부 경로(`crates/api/src/heatmap_catalog.rs`)다. `TIKK_API_CATALOG_TOKEN`과 `TIKK_API_CATALOG_WORKSPACE`(작업 공간 계정 하나, 운영자나 카탈로그 편집자)를 주고 재시작한다. `/internal/*`은 공개 호스트에서 404이므로 개발 PC에서는 SSH 포워드로 닿는다.

## 받아들일 한계

- **터널 입구의 TLS 종료.** [직접 입구](cloud-entry.md)는 서버 PC의 Caddy가 TLS를 끝낸다. 방패 모드로 터널을 쓰는 동안에는 Cloudflare 엣지가 TLS를 끝내므로 쿠키와 토큰이 엣지를 평문으로 지난다.
- **가입 상한 선점.** `TIKK_API_MAX_ACCOUNTS` 정원이 차면 새 가입이 막힌다. 차단 목록(`blocked_identities`)이 있으므로 받아들인다.
