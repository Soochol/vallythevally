# Vally / Tikk 전체 핵심 정책 총괄 기준서

이 문서는 프로젝트 전반의 **아키텍처 · 로그인/계정/세션 · 사용자 DB/문서 동기화 · 사용자 키/금고/모으기 · 공용 데이터/조회 풀 · 워크스페이스 UX · 개발 규칙**의 핵심 정책을 정리한 총괄 기준서입니다. 세부 설계 근거는 `docs/adr/`를 따르며, 인터랙티브 다이어그램은 `docs/architecture-and-policies.html`에서 확인할 수 있습니다.

---

## 1. 서비스 아키텍처 — 평면 분리 (ADR 0082 · 0085)

불특정 다수가 `https://tikk.trading`에서 로그인해 시세·차트·스크리너·계좌·실주문을 모두 사용할 수 있도록, 서버는 **계정·문서**와 **공용 시세** 평면(및 수집 데몬 조회 풀)만 맡고 사용자 키와 주문·계좌·내 종목 실시간은 **별도 출처 금고와 사용자 PC 직결 엔진**에서 처리합니다([ADR 0082](adr/0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md), [ADR 0085](adr/0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md)). 서버에는 주문을 대신 내는 게이트웨이 셀이 없습니다.

| 평면 | 호스트 / 자리 | 경로 / 컴포넌트 | 인증 | 서버가 쥐는 비밀값 |
|---|---|---|---|---|
| **계정·문서** | `tikk.trading` | `api`, 정적 자산 | `__Host-` 세션 쿠키 | 세션 해시 |
| **금고 · 직결 엔진** | `vault.tikk.trading` / 사용자 PC | 별도 출처 정적 번들 + WASM 엔진 워커 | iframe 출처 검사 | 없음 |
| **공용 시세** | `rt.tikk.trading` | 직결 WSS → `feed-hub` (`feed-ingest`) | 60초 Ed25519 입장권 | 없음 |

- **입구**: 세 호스트는 `deploy/multiuser/Caddyfile` 한 파일의 같은 호스트별 처리를 씁니다. 평시 입구는 집 IP로 직접 들어오는 `:8444`이고, Cloudflare 터널은 루프백 `:8081`의 예비 입구입니다([`cloud-entry.md`](cloud-entry.md)). 사용자 키 주문과 계좌 실시간은 사용자 PC에서 증권사로 직접 나갑니다.
- **정문**: `tikk-api`·`feed-hub`·`rest-pool`·`shared-reads`와 직결 엔진(`direct-engine`·`engine-wasm`)이 정문을 이룹니다. 백테스트(`/api/backtest/*`), 유사 패턴, 스크리너 읽기 사본(`TIKK_API_SCREENER_DB`), 고래 창(`feed-hub` `WHALE:ALL` + `hubWhaleRoute`), 문서 10종, 히트맵 카탈로그 게시가 정문에 있습니다.
- **운영자**: 운영자도 `tikk.trading` 정문을 씁니다. 운영 화면은 읽기 전용 `/v1/ops/*`와 `/ops` 페이지이고, 서버 상태를 바꾸는 조작은 Tailscale SSH 관리 채널에 둡니다([ADR 0087](adr/0087-operators-use-the-front-door-with-read-only-ops-routes-and-ssh-admin-channel.md)). 운영자 라우터 경로의 분류는 `docs/operator-parity.toml`과 `scripts/operator_parity.py`가 맞춥니다.
- **공용 시세 허브**: `feed-hub`/`feed-ingest`는 체결·호가·시세(`quote`, 수집 탭 `0B` 체결 기반 통합·KRX·NXT 시세)·분봉 외에 지수 `0J`·프로그램 `0w`·거래원 `0F`·장후시간외 `0E`·VI `1h` 채널과 `NxtListing` 기반 예상체결 이어 붙이기를 지원합니다. 원천은 수집기의 **수집 탭**입니다([ADR 0082](adr/0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md)). 계정 허브 몫은 `DEFAULT_ACCOUNT_SYMBOLS = 200`(창·관심종목·히트맵 합계, 같은 종목은 1, 지수·VI·고래와 수집 종목 밖은 제외), 연결당 구독 상한은 주식 스트림 `HubConfig::max_subscriptions = 600`과 비주식 스트림(`index`·`vi`·`whales`) `MAX_NON_STOCK_SUBSCRIPTIONS = 64`로 분리하고, 계정당 동시 WebSocket 연결 상한은 `DEFAULT_MAX_CONNECTIONS_PER_ACCOUNT = 5`(초과 시 `4029 connection_limit`로 닫음)입니다.
- **데스크톱 앱**: 사용자 PC에서 웹 UI와 WASM 엔진을 열고, 로그인·문서·공용 시세·주문 장부는 `tikk.trading`·`rt.`와 연동합니다([ADR 0086](adr/0086-desktop-app-opens-the-web-ui-and-wasm-engine-while-the-shell-only-bridges-login-kis-and-updates.md)).

---

## 2. 로그인 · 계정 · 세션 · 인증 정책

### 2.1 로그인 방식 (OAuth 전용)
- **IdP**: **Google**과 **Naver** OAuth(PKCE, `state`·`nonce`)만 지원하며, 비밀번호 로그인은 두지 않습니다.
- **계정 식별**: 계정은 `(provider, subject)` 쌍으로 유일하게 식별합니다. 이메일 주소로 서로 다른 IdP 계정을 자동 병합하지 않습니다.
- **리다이렉트 고정**: 로그인 성공 후 복귀 주소는 항상 공개 출처의 `/`로 고정해 오픈 리다이렉트를 구조적으로 차단합니다. 실패 시 `/?login=error&reason=<cancelled|idp_failed|account_limit|blocked>`로 이동합니다.

### 2.2 세션 쿠키 & 수명
- **쿠키 이름·속성**: `tikk-api`는 `__Host-tikk_session`(`crates/api/src/app.rs`)을 사용하며 속성은 `HttpOnly; Secure; SameSite=Lax; Path=/`입니다. `__Host-` 접두로 같은 도메인/서브도메인에서의 쿠키 덮어쓰기를 차단합니다.
- **토큰 저장**: 원문은 32바이트 난수이며, DB에는 **SHA-256 해시만** 저장합니다.
- **만료 규칙**: **30일 미사용(유휴 만료)** 또는 **생성 후 90일 경과(절대 수명)** 시 만료됩니다(`SESSION_IDLE_SECONDS`·`SESSION_ABSOLUTE_SECONDS`). 마지막 사용 시각(`last_used_at`)은 일정 간격이 지났을 때만 갱신해 DB 쓰기 부하를 줄입니다.
- **CSRF·출처 보호**: 모든 요청의 `Host`가 공개 출처와 일치해야 하며, `GET`·`HEAD`·`OPTIONS` 외 요청은 `Origin` 일치와 `Content-Type: application/json`이 필수입니다.

### 2.3 입장권 & 기기 서명
- **60초 입장권(Ticket)**: `api`가 Ed25519로 서명해 수명 60초(`TICKET_LIFETIME_SECS`), 대상(`rt`), 계정 ID, 기기 키 지문을 실어 발급합니다. `feed-hub`는 `api` 공개키로만 검증합니다.
- **기기 공개키 등록부 (`device_keys`)**: `/v1/device-key` 등록 시 계정별 `device_keys` 표에 기기 공개키를 보관합니다. 주문 감사와 주문 전환은 기기 서명을 검증합니다.

### 2.4 가입 상한 · 권한 · 계정 삭제
- **가입 상한**: `tikk-api`의 기본 가입 상한은 **`DEFAULT_MAX_ACCOUNTS = 10`명**(`TIKK_API_MAX_ACCOUNTS`, `crates/api/src/config.rs`)이며 환경변수로 올립니다. 상한을 초과하면 신규 가입만 거절하고 기존 계정 로그인은 허용합니다.
- **운영자 권한 (ADR 0074 · 0087)**: 역할은 닫힌 열거형 `Role { Operator, CatalogEditor }` 하나며 `Operator`는 `CatalogEditor`를 포함합니다. 허용 목록은 서버 설정 `TIKK_API_OPERATORS`(base64url `AccountId` 목록, `TIKK_API_CATALOG_EDITORS`와 같은 형식)로 받아 시작 시 메모리 집합으로 판정합니다(DB 조회 0회). `SessionView.roles`는 UI 표시용이며 서버는 요청마다 다시 확인합니다. 운영 라우트(`/v1/ops/*`)는 `GET` 전용이고 비운영자에게는 `404`(세션 없으면 `401`)로 답하며 자체 읽기 한도(계정당 `OPS_READS_PER_SEC = 2`/초, 버스트 `OPS_READ_BURST = 10`)와 `AuditEvent::OpsViewed` 감사를 둡니다. 서버 상태를 바꾸는 조작(수집기 재시작, 스크리너 강제 갱신, 키 교체, 차단 목록)은 Tailscale SSH 관리 채널에 남깁니다.
- **계정 삭제 (`DELETE /v1/account`)**: 계정의 identity, 세션, 커넥터 토큰, 모든 사용자 문서(셋업), 기기 키, 동기화 암호문 등을 서버에서 일괄 삭제하고 세션을 즉시 폐기합니다. (브라우저 로컬 금고 삭제는 화면에서 별도 안내)

---

## 3. 사용자 DB · 문서 저장소 · 감사 로그 정책 (ADR 0024 · 0084)

### 3.1 저장소 엔진 분리
- **1인용 로컬 서버 (`vally-server`)**: 로컬 SQLite(`data/vally.db`, `crates/server/src/config.rs` 기본 경로)에 사용자 셋업·매매일지 컨텍스트 등을 저장합니다.
- **다중 사용자 공용 서버 (`crates/api`)**: 계정·문서·감사·주문 장부는 한 프로세스가 쥔 SQLite 파일 하나에 둡니다([ADR 0084](adr/0084-the-api-store-is-one-sqlite-file-held-by-one-process-and-writes-are-serialized-globally.md)). 사용자 DB에는 증권사 앱키·시크릿·토큰 평문을 담는 컬럼이 없으며, 예외적으로 금고 동기화 암호문(서버 복호화 불가)만 보관합니다.
- **시세 캐시 분리 (ADR 0003)**: 시세·일봉·분봉·호가 데이터는 사용자 DB에 섞지 않고 별도 캐시/디스크 저장소(DuckDB·Parquet·공용 파일)로 관리합니다.

### 3.2 사용자 문서 (Setup Documents, `/v1/documents/{kind}[/{id}]`)
- **문서 종류 (`DocumentKind`, 10종)**: `watchlists`(관심종목·메모), `screens`(스크리너 조건식), `layouts`(창 배치·연동 색), `drawings`(차트 드로잉), `settings`(화면 설정), `heatmap_themes`(히트맵 테마), `accumulate_rules`(서명된 모으기 규칙), `similar_patterns`(유사 패턴 보관), `strategies`(백테스트 전략), `journal`(월별 매매 복기 진입 맥락·메모).
- **원칙**:
  - 문서에는 **시세 원문이나 시세에서 파생된 계산값을 저장하지 않습니다**.
  - 모든 문서는 **`revision` 기반 낙관적 동시성 제어**, **삭제 표시(tombstone)**, **문서 크기 상한** 규칙(ADR 0024)을 따릅니다.
  - 문서 변경 이벤트는 `/v1/document-events`(SSE)로 같은 계정의 다른 탭/기기에 실시간 전파됩니다.
  - 공개 모드 웹은 요청 계층(`web/src/session/documents.ts`)에서 기존 `/api/watchlists`·`/api/layouts`·`/api/drawings` 등을 `/v1/documents`로 투명하게 변환합니다.

### 3.3 감사 로그 (Audit Hash Chain)
- 로그인, 기기 키 등록/폐기, 주문 의도/확정 결과 등 중요 사건은 `/v1/audit`에 **해시 체인**으로 기록해 위변조를 탐지할 수 있게 합니다. 미해결 주문 열림·닫힘의 진실은 서버 주문 장부(`order_intents`, [ADR 0083](adr/0083-the-server-order-ledger-is-the-only-truth-of-unresolved-orders-and-clients-swap-in-versioned-snapshots.md))가 쥡니다.

---

## 4. 사용자 키 · 금고 · 모으기 보안 (ADR 0066 · 0082 · 0085)

### 4.1 브라우저 금고 (`vault.tikk.trading`)
- **기본값(로컬 금고 + 직결 엔진 워커)**: 사용자 증권사 앱키·시크릿·토큰은 별도 출처(`vault.tikk.trading`)의 브라우저 로컬 금고와 SharedWorker WASM 직결 엔진(`engine-wasm`) 안에만 둡니다. 서버는 사용자 키를 받지 않으며 주문과 계좌 실시간은 사용자 PC에서 증권사로 직접 나갑니다.
- **키 등록 마법사 & 거절 복구**: 공개 모드는 **준비·IP 등록 → 키 입력 → 보관·동기화 → 연결 테스트** 4단계 마법사(`web/src/features/key-wizard/`)와 금고 동기화 UI(`VaultSyncControls`)를 제공합니다. 키움 `8050` 거절 시 사용자 PC의 공인 IP(`api.ipify.org`) 확인과 `RecoveryCard` 복구 흐름으로 연결합니다.
- **금고 동기화(선택, 기본 꺼짐, ADR 0066)**: 사용자가 켤 경우 금고 비밀번호로 브라우저에서 직접 암호화한 암호문 한 덩어리만 서버(`vault_blobs`)에 보관합니다. 브라우저는 WebCrypto 네이티브 **PBKDF2-SHA256 600,000회**를 사용하며, 계약(`VaultKdf`)은 Argon2id도 수용합니다.
- **분실 복구**: 서버가 비밀번호를 모르므로 복구 불가하며, 「동기화 금고 초기화」 후 새 비밀번호로 증권사 키를 재등록합니다.

### 4.2 모으기
- 서버가 웹 사용자의 모으기 주문을 대신 실행하는 경로는 없습니다([ADR 0085](adr/0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md)). 모으기 실행은 데스크톱 앱에서만 하며, 실행 전에 서버 키 주인 표를 확인합니다.

---

## 5. 공용 데이터 · 조회 풀 · 공개 모드 읽기

### 5.1 수집 데몬 & 조회 풀 (`rest-pool`)
- **수집 키 풀 공유**: 별도 `role: rest` 키움 키를 두지 않고, 수집 키들의 토큰 파일을 잠금 없이 감시하는 조회 풀(`collector query --child`)이 사용자 조회와 공용 자료 생성을 함께 처리합니다 (`role: rest`는 한투 전용).
- **공용 몫 15% 보장**: 풀 용량의 **15%**(`PoolSettings.shared_percent`, 올림)를 공용 자료 일(30초 스냅샷·순위·시장개요·VI·장중 테마)에 보장합니다. 평소 미사용분은 사용자 조회가 쓰고, 화면 예약 칸(`SCREEN_RESERVED_SLOTS`)은 공용 몫이 침범하지 않습니다.
- **장애 격리**: 차선마다 게이트가 있어 실패나 제한 응답이 이어지면 그 차선만 냉각(`Cooling`)하고 나머지 차선으로 우회하며, 상류가 내려가면 스스로 풀리는 게이트가 닫힙니다([ADR 0078](adr/0078-kiwoom-upstream-down-is-a-gate-that-heals-itself.md)).

### 5.2 공개 모드(키 없는 사용자) 데이터 제공 & 한도
- **전 창 열람 허용**: 키 없는 사용자도 공용 조회 풀 + 수집 파일 + 시세 허브(`WHALE:ALL` 고래 창 포함) 기반으로 차트·호가·체결·프로그램·거래원·시초 전·체결 매트릭스·관심종목 현재가·고래 창을 열람할 수 있습니다. 주문 가능 여부는 [ADR 0088](adr/0088-registered-accounts-are-always-orderable-and-the-order-switch-is-removed.md)을 따릅니다.
- **실시간 현재가 경로**: 공개 모드 관심종목·히트맵 현재가는 되풀이 REST 조회 없이 처음 값만 `/api/quotes`로 한 번 받고(`/api/heatmap/board`도 열 때 한 번만 조회), 실시간 갱신은 직결 WS(`quote`·`index`)나 허브 WS(`quote`·`index`)로만 받습니다. 키 사용자의 직결 엔진이 끊기면 같은 거래소 줄이 허브로 넘어가고, 다시 붙으면 직결로 돌아옵니다. 지수도 직결 `index`를 우선 쓰고 직결 자리가 없거나 끊기면 허브 `index`로 폴백합니다. 실시간 자리를 받지 못한 줄은 처음 받은 값만 보이며, 줄에는 표시하지 않고 상태 줄 칩의 종목 목록에 보입니다([ADR 0091](adr/0091-public-mode-realtime-uses-direct-or-hub-only-with-no-quote-polling.md), [ADR 0101](adr/0101-realtime-stops-are-judged-once-and-shown-in-one-alert-button.md)).
- **수집기·공용 자료 및 스크리너**:
  - 장중 5초 `daily-micro-live` 오버레이(`LIVE_MICRO_EVERY = 5s`)로 장중 프로그램·고래·VI 미시 열을 보강합니다.
  - 동시호가·VI 예상체결은 허브 세션 보드(`ExpectedHistoryBoard`)와 수집기 `0H` 백필(`GET /api/symbols/{code}/expected-history`)로 복원합니다(ADR 0067).
  - 수집기 전종목 고래 JSONL(`whales/<YYYYMMDD>/<키 이름>.jsonl`)을 tail해 당일 고래 이력을 영속화합니다.
  - 스크리너는 닫힌 날 분봉 아카이브(`minute-closed/<YYYYMMDD>/<주기>.bin`, `1m`~`60m`)와 오늘 1분봉 게시본(`MinuteBook`)을 읽어 증권사 호출 없이 분봉 조건식을 판정합니다(ADR 0068 · 0069).
- **요청 제한 & 오류 마스킹**:
  - `api` 경로별 읽기 한도(`crates/api/src/read_limit.rs`)는 운영자 경유 읽기 `OPERATOR_READS_PER_SEC = 20`/초·버스트 `120`, 공용 읽기 `SHARED_READS_PER_SEC = 30`/초·버스트 `150`이며, 조회 풀(`query.sock`) 토큰 버킷 기본값(`TIKK_API_QUERY_PER_SECOND`·`TIKK_API_QUERY_BURST`)은 운영자 경유 읽기 한도와 같습니다. 초과 시 `429`/`503` + `retryAt`으로 답합니다.
  - `SharedFailure` 타입 경계에서 5xx 내부 진단·키움 원문 오류·`manualActionRequired=true`를 고정 문구로 마스킹합니다.

---

## 6. 워크스페이스 & UX 핵심 규칙

- **관심종목 (ADR 0018 · 0076 · 0102)**: 줄 우클릭으로 위에 종목이나 **빈칸/메모**를 넣어 나눈다. 한 종목이 여러 메모 아래에 들 수 있다. 차트·순위·스크리너의 우클릭 **넣을 곳 피커**(연속 다중 토글·검색·즉석 새 메모)와 순위/스크리너 **드래그 앤 드롭 추가** 지원.
- **연동 색 (`A~J` / 끔) — 스마트 시드**: 대상 색에 종목이 있으면 합류, 비어 있으면 현재 창 종목을 자동 시드(주식 전용 창은 `IDX:` 시드 차단). 마지막 창이 떠난 색은 즉시 정리(prune).
- **일봉 과거 보기 시점 차단 (ADR 0070)**: 일봉(`D`)은 클라이언트(`web/src/chart/dayCutoff.ts` `cutHistory`)에서 기준일 끝까지만 봉 열을 잘라 지표·Y축·재무 패널(`cutFinancialsPage`)에 미래 봉·공시가 섞이지 않게 막습니다. 과거 보기 컨트롤은 `ChartJumpChip`이며 봉 우클릭 "이 날로 과거 보기"·단축키(`Alt+←`·`Alt+Shift+G`·`Alt+→`)·달력 단추로 진입합니다.
- **창 밀집도·탐색·시각 규칙**: 모든 우클릭·드롭다운 메뉴(`.ui-popover[role=menu]`) 배경은 불투명 `var(--raised)`입니다. 모양 규칙은 [`design/ui-scale.md`](design/ui-scale.md)를 따릅니다.

---

## 7. 개발 규칙

- **저장소 규칙 (`AGENTS.md`)**: `GLOSSARY.md`·`docs/adr/` 준수, 새 코드 주석 줄 금지, `cargo fmt` 미실행, 키움 시험은 합성 transport만 사용, 결정적 부하/타이밍 시험, 머지는 GitHub에서 PR CI(`ci-ok`) 통과 뒤 하고 main에 직접 push하지 않습니다.
