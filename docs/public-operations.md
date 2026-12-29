# 공용 서비스 운영(`tikk-api`)

다중 사용자 정문 `tikk-api`(`crates/api`)의 로그인·한도·AI 보조·운영 경로 절차입니다([ADR 0084](adr/0084-the-api-store-is-one-sqlite-file-held-by-one-process-and-writes-are-serialized-globally.md), [ADR 0087](adr/0087-operators-use-the-front-door-with-read-only-ops-routes-and-ssh-admin-channel.md)). 전체 배포 설정은 [다중 사용자 배포](multiuser-deploy.md)와 [공개 입구](cloud-entry.md)를 따릅니다.

### 출처와 IdP 등록값

- **공용 서버 출처**: `TIKK_API_PUBLIC_ORIGIN=https://retrading.io`
- **Google Cloud OAuth 클라이언트("웹 애플리케이션")**: 승인된 도메인 `retrading.io`, 승인된 리디렉션 URI `https://retrading.io/v1/auth/google/callback`, 자바스크립트 원본 비움
- **네이버 개발자센터(PC 웹)**: 서비스 URL `https://retrading.io`, Callback URL `https://retrading.io/v1/auth/naver/callback`, 제공 정보는 회원 고유 번호·별명·이메일 세 가지다. 성별·연령대는 받지 않는다. 네이버 `id`는 애플리케이션마다 다르므로 운영 앱은 하나만 만들어 유지하고 개발용 앱을 따로 둔다.

사용자에게 보이는 개인정보 안내는 `web/public/privacy.html`, `web/public/terms.html`이다.

- **클라이언트 IP**: IP 한도는 `TIKK_API_CLIENT_IP_HEADER=CF-Connecting-IP`로 켜며, `deploy/multiuser/Caddyfile`이 직접 입구와 터널 입구 모두에서 그 헤더를 덮어쓴다. 거절하면 `journalctl`에 `IP 요청 한도로 거절했습니다` 경고가 IP마다 분당 한 번 남는다. 누적 수는 `GET /v1/ops/status`의 `reads.rejections`에서 `client_ip`다.

## 이메일 로그인 메일 발송(`tikk-api`)

비밀번호 없이 메일의 링크와 숫자로 로그인한다([ADR 0136](adr/0136-email-login-uses-a-mail-link-and-a-code-and-never-links-accounts-by-itself.md)). `TIKK_API_SMTP_HOST`가 비어 있으면 이메일 방식이 꺼지고 로그인 화면에는 Google·네이버만 보인다.

| 값 | 뜻 |
|---|---|
| `TIKK_API_SMTP_HOST` | 발송 업체의 SMTP 호스트 |
| `TIKK_API_SMTP_PORT` | 기본 `587` |
| `TIKK_API_SMTP_SECURITY` | `starttls`(기본)나 `tls`(보통 465). 평문 전송은 없다 |
| `TIKK_API_SMTP_USERNAME`, `TIKK_API_SMTP_PASSWORD` | 발송 전용 자격 |
| `TIKK_API_MAIL_FROM` | 보내는 사람. 예: `retrading <login@retrading.io>` |
| `TIKK_API_MAIL_DAILY_LIMIT` | 서버 전체의 24시간 발송 상한. 기본 `300`. 업체의 하루 한도보다 작게 둔다. `/ops`의 서비스 설정에서 1~10,000으로 바꾸면 그 값이 env보다 앞서고 다음 발송부터 적용된다 |

호스트를 주면 사용자 이름·비밀번호·보내는 사람이 모두 있어야 시작한다. 비밀번호는 env 파일에만 둔다.

- **발송 한도.** 24시간 상한과 별도로 주소마다 시간당 5통, 클라이언트 IP마다 시간당 20통이다. `TIKK_API_CLIENT_IP_HEADER`를 켜지 않으면 모든 요청이 한 IP로 세어져 서버 전체가 시간당 20통이 된다. 업체가 받지 않은 것이 확실한 메일(연결·TLS 실패, SMTP 4xx)은 한도에서 빼고, 5xx 거절과 시간 초과는 센다.
- **확인.** 보내지 못하면 사용자는 503 `mail_failed`를 받고 `journalctl`에 `로그인 메일을 보내지 못했습니다` 경고가 남는다. 업체의 응답 원문은 기록하지 않으므로 거절 이유는 업체의 발송 기록에서 본다.
- **끄기.** 호스트를 비우고 재시작한다. 이메일로만 가입한 계정은 다시 켤 때까지 새로 로그인하지 못한다.

### 발신 도메인 인증(SPF·DKIM·DMARC)

켜기 전에 `TIKK_API_MAIL_FROM` 도메인의 DNS에 세 가지를 넣는다. 값은 발송 업체가 도메인 등록 화면에서 준다.

1. **SPF.** 도메인의 `v=spf1` TXT 레코드에 업체의 `include:`를 넣는다. SPF 레코드는 도메인마다 하나이므로 이미 있으면 그 줄에 더한다.
2. **DKIM.** 업체가 준 selector의 `<selector>._domainkey` TXT나 CNAME을 그대로 넣고, 업체 화면에서 서명이 켜졌는지 확인한다.
3. **DMARC.** `_dmarc` TXT에 `v=DMARC1; p=none; rua=mailto:<보고 받을 주소>`를 넣는다. 보고에서 정상 메일이 모두 통과하는 것을 확인한 뒤 `p=quarantine`, `p=reject` 순서로 올린다.

넣은 뒤 Gmail과 네이버 메일로 로그인 메일을 한 번씩 받아 원문의 `Authentication-Results`에서 `spf=pass`, `dkim=pass`, `dmarc=pass`를 확인하고 스팸함에 들어가지 않는지 본다.

## 데스크톱 앱 로그인 넘겨주기(`tikk-api`)

데스크톱 앱은 기본 브라우저와 루프백 PKCE로 웹 세션을 넘겨받는다(`/v1/app-login/*`, `crates/api`). IdP에 등록한 callback 주소는 그대로 둔다. 로그인 도중 `tikk-api`가 재시작되면 진행 중이던 흐름은 무효가 되어 앱에서 다시 로그인한다.

## 사용자 읽기 한도(`tikk-api`)

묶음·값·거절 모양은 `crates/api/src/read_limit.rs`에 있다.

- **설정.** 시세 원천 묶음만 `TIKK_API_QUERY_PER_SECOND`(기본 20)·`TIKK_API_QUERY_BURST`(기본 120)로 바꾸고 재시작한다. 몰아 받는 수를 120보다 낮추면 큰 작업 공간을 열 때 거절이 날 수 있다.
- **확인.** 거절이 있으면 `journalctl`에 `계정 읽기 한도로 거절했습니다` 경고가 계정·묶음마다 분당 한 번 남는다. 누적 수는 `GET /v1/ops/status`의 `reads.rejections`다. 재시작하면 0부터다.

## AI 보조 운영(`tikk-api`)

백테스트 AI 도우미는 운영자 키 하나로 모든 계정이 쓴다([ADR 0077](adr/0077-ai-assist-runs-on-an-operator-key-with-an-atomic-usage-ledger.md)). 비용 통제는 세 겹이다.

- **개인 한도.** 계정당 하루 10회·한 달 100회·하루 30만·한 달 300만 토큰(`TIKK_API_AI_*`). 횟수는 `/ops`의 서비스 설정에서 하루 1~1,000, 한 달 1~10,000으로 바꾸면 그 값이 env보다 앞서고 다음 요청부터 적용된다. 계정별 덮어쓰기와 차단은 화면이 없어 `POST /internal/v1/ai/limits`로 한다. 본문은 `crates/api/src/script_assist/limits.rs`의 `LimitsChange`이고, 차단은 `tier`를 `blocked`로 보낸다. 보낼 때마다 그 계정의 설정을 통째로 바꾸므로 빼고 보낸 한도는 서버 기본값으로 돌아간다. 부르는 방법은 [운영 내부 경로](multiuser-deploy.md#운영-내부-경로)를 따른다. DB의 `ai_limits`는 직접 고치지 않는다.
- **전역 예산.** 하루(KST) 10달러(`TIKK_API_AI_DAILY_BUDGET_USD`). `/ops`의 서비스 설정에서 100달러까지 바꾸면 그 값이 env보다 앞선다. 80%에 처음 닿은 날 `AI 보조 하루 예산이 경고 비율에 닿았습니다` 경고 로그가 한 번 남는다. 닫히면 사용자는 503 `ai_budget_exhausted`를 받고 다음 KST 자정에 다시 열린다.
- **공급자 차단기.** 연속 실패가 `TIKK_API_AI_BREAKER_FAILURES`번이면 `TIKK_API_AI_BREAKER_COOLDOWN_SECS`초 동안 공급자를 부르지 않고 503 `ai_upstream_paused`를 준다. 키가 거절되면(401·403) 한 번에 열린다.

살펴볼 것.

- 지금 열린 예약이 오래 남으면(`ai_reservations`) `ai_expire`가 돌고 있는지 본다.
- 전체 계정의 오늘·이번 달 호출 수와 비용은 `/ops`의 서비스 상태에서 본다. 운영자가 계정별 사용량을 보는 화면이나 라우트는 없다. 시도별 결과·토큰·비용은 `ai_events`에 남으니 필요하면 SQL로 직접 집계한다.
- 바로 끄거나 다시 켜려면 `/ops`의 서비스 설정에서 `AI 보조`를 바꾼다. 다음 요청부터 적용되고, 진행 중인 요청은 끝까지 답한다.
- 키를 바꾸려면 env를 고치고 재시작한다. 키가 없으면 AI 보조만 `AI 보조 꺼짐`이 된다.

## 운영자 역할(`tikk-api`)

정문의 운영 화면 자료는 `/v1/ops/*`로 준다. 상태와 현황 조회는 읽기 전용이다. 서비스 설정(방문자 공개 범위, 가입, 실시간 연결 상한, AI 보조 켜기·끄기와 하루 예산)은 `/ops`에서 바꾸며 경로는 `crates/api/src/ops/service_settings.rs`에 있다. 커뮤니티 운영([ADR 0113](adr/0113-two-layer-navigation-communication-panel-and-community-moderation.md))과 요청사항 답변·상태 변경도 `/v1/ops/*`에 있다. 프로세스, 키, 환경 변수, 계정 차단 목록을 바꾸는 조작은 Tailscale SSH에서 한다([ADR 0087](adr/0087-operators-use-the-front-door-with-read-only-ops-routes-and-ssh-admin-channel.md)).

- **허용 목록.** `TIKK_API_OPERATORS`에 계정 ID(base64url)를 쉼표로 이어 적는다. 형식은 `TIKK_API_CATALOG_EDITORS`와 같고, 틀린 값이 있으면 시작하지 않는다. 시작할 때 읽으므로 바꾼 뒤에는 재시작한다. 비어 있으면 운영자가 없다.
- **포함 관계.** 운영자는 추천 테마 편집자를 포함한다. `TIKK_API_OPERATORS`에만 있는 계정도 카탈로그를 게시한다. 편집자 목록에만 있는 계정은 운영 경로를 열지 못한다.
- **서비스 상태.** `GET /v1/ops/status`(칸은 `crates/api`)의 `hub` 칸은 `TIKK_API_FEED_INTERNAL_URL`(예: `http://127.0.0.1:8792`)의 `/internal/v1/health`를 읽는다. 경로 없는 루프백 http 주소만 받고, 다른 값이면 시작하지 않는다. 비우거나 2초 안에 답이 없으면 `unknown`이다. `/ops`의 서비스 설정에서 고른 실시간 전체 연결 상한과 방문자 몫도 같은 주소의 `/internal/v1/limits`로 보낸다. 주소를 비우면 처음 고르는 상한은 저장되지 않고, 고른 적이 있는 상한은 저장만 되고 적용되지 않는다. 공개 입구에서는 `/internal/*`를 열지 않는다. 새 `hub` 값과 상한 적용은 `tikk-api`와 시세 노드를 둘 다 새 판으로 올려야 된다.
- **수집 현황.** `GET /v1/ops/collector/{status,coverage,disk}`는 수집 감독 데몬의 상태 API(`crates/collector/src/supervise/status.rs`)를 읽는다. `TIKK_API_COLLECTOR_SOCKET`에 데몬 소켓의 절대 경로를 적는다. 비우면 `404` `not_prepared`다. `tikk-api`를 돌리는 사용자가 그 소켓(권한 600)을 열 수 있어야 한다. 지금 운영 배치는 `tikk-api`가 수집기와 같은 사용자의 user 유닛이고 샌드박스가 없어 이 값만 주면 닿는다. 저장소의 `deploy/multiuser/tikk-api.service`(`DynamicUser=yes`, `ProtectHome=yes`) 배치로 옮길 때만, 수집 사용자로 도는 `systemd-socket-proxyd`가 그룹이 접근할 수 있는 소켓(0660)을 `/run` 아래에 열어 넘기고 `tikk-api`에 `SupplementaryGroups`를 주어야 한다. 데몬이 꺼지면 `coverage`와 `disk`는 `503`이다.
- **시세 지연.** `GET /v1/ops/feed-lag?range=today|week|month`는 연결 가운데 가장 밀린 값과 공유기·외부 인터넷의 응답 시간을 준다([ADR 0158](adr/0158-feed-lag-is-the-gap-between-the-quote-time-and-its-arrival-kept-as-minute-values.md)). 지연은 `TIKK_API_COLLECTOR_SOCKET`이 있어야 쌓인다. 응답 시간은 10초마다 TCP 연결 한 번으로 잰다. 외부 주소는 `TIKK_API_INTERNET_PROBE`(`IP:포트`)로 바꾸고 `off`면 재지 않는다. 비우면 `crates/api/src/config.rs`의 `DEFAULT_INTERNET_PROBE`다.

### 테마 CLI 작업 공간

`scripts/themes.py`([히트맵 테마 CLI](heatmap-themes-cli.md))가 쓰는 내부 경로(`crates/api/src/heatmap_catalog.rs`)다. `TIKK_API_CATALOG_TOKEN`과 `TIKK_API_CATALOG_WORKSPACE`(작업 공간 계정 하나, 운영자나 카탈로그 편집자)를 주고 재시작한다. `/internal/*`은 공개 호스트에서 404이므로 개발 PC에서는 SSH 포워드로 닿는다.

## 받아들일 한계

- **터널 입구의 TLS 종료.** [직접 입구](cloud-entry.md)는 서버 PC의 Caddy가 TLS를 끝낸다. 방패 모드로 터널을 쓰는 동안에는 Cloudflare 엣지가 TLS를 끝내므로 쿠키와 토큰이 엣지를 평문으로 지난다.
- **가입 상한 선점.** `TIKK_API_MAX_ACCOUNTS` 정원이 차면 새 가입이 막힌다. 차단 목록(`blocked_identities`)이 있으므로 받아들인다.
