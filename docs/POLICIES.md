# Vally / Tikk 전체 핵심 정책 총괄 기준서

최종 갱신: 2026-12-10 ([ADR 0085](adr/0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md) 게이트웨이 셀 퇴역 · [ADR 0087](adr/0087-operators-use-the-front-door-with-read-only-ops-routes-and-ssh-admin-channel.md) · [ADR 0089](adr/0089-serving-is-one-process-and-the-planes-stay-as-module-boundaries.md) 서빙 프로세스 통합 반영)

이 문서는 프로젝트 전반의 **아키텍처 · 로그인/계정/세션 · 사용자 DB/문서 동기화 · 사용자 키/금고/모으기 · 공용 데이터/조회 풀 · 워크스페이스 UX · 개발/리뷰/머지 파이프라인**의 핵심 정책을 빠짐없이 정리한 총괄 기준서입니다. 세부 설계 근거와 이력은 `docs/adr/`를 따르며, 인터랙티브 다이어그램은 `docs/architecture-and-policies.html`에서 확인할 수 있습니다.

---

## 1. 서비스 아키텍처 — 평면 분리 (ADR 0059 · 0060 · 0082 · 0085 · 0089)

불특정 다수가 `https://tikk.trading`에서 로그인해 시세·차트·스크리너·계좌·실주문을 모두 사용할 수 있도록, 서버는 **계정·문서**와 **공용 시세** 평면(및 수집 데몬 조회 풀)만 맡고 사용자 키와 주문·계좌·내 종목 실시간은 **별도 출처 금고와 사용자 PC 직결 엔진**에서 처리합니다([ADR 0082](adr/0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md), [ADR 0085](adr/0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md)). 서버의 `broker-gw` 게이트웨이 셀은 퇴역·삭제되었습니다.

| 평면 | 호스트 / 자리 | 경로 / 컴포넌트 | 인증 | 서버가 쥐는 비밀값 |
|---|---|---|---|---|
| **계정·문서** | `tikk.trading` | Cloudflare → `api`, 정적 자산 | `__Host-` 세션 쿠키 | 세션 해시 |
| **금고 · 직결 엔진** | `vault.tikk.trading` / 사용자 PC | 서울 원본 정적 번들 + WASM 엔진 워커 (Cloudflare 미경유) | iframe 출처 검사 | 없음 |
| **공용 시세** | `rt.tikk.trading` | 직결 WSS → `feed-hub` (`feed-ingest`) | 60초 Ed25519 입장권 | 없음 |

- **서빙은 프로세스 하나, 평면은 모듈 경계 (ADR 0089, 적용 예정)**: 서빙은 `tikk-server` 하나이고 계정·읽기·시세·edge가 그 안의 모듈입니다. 모듈은 크레이트 의존으로 갈라지고 서로는 계약 크레이트의 모듈 포트(`FeedStats`·`AccountGate`) 둘로만 말합니다. 호스트 이름·리스너·60초 입장권은 합치기 전과 같고, 시세 모듈은 전용 런타임·리스너를 갖습니다. 입구의 Caddy는 TLS와 입구만 맡고 호스트 가르기·경로 가드·정적 파일·응답 헤더는 edge 모듈이 맡습니다. 수집층은 합치지 않고 파일·Unix 소켓으로만 닿습니다. 시세 모듈은 `feed-hub` 실행 파일로 다시 별 프로세스가 될 수 있도록 이음매를 남깁니다. 서버 PC 전환 전까지는 `tikk-api`와 `feed-hub`가 따로 돌며, 아래 표의 평면 구분은 그대로 유효합니다.
- **엣지 분리**: 실시간 시세와 금고 번들은 Cloudflare를 거치지 않고 서울 원본에서 직접 TLS를 종료하며, 사용자 키 주문과 계좌 실시간은 사용자 PC에서 증권사로 직접 나갑니다.
- **정문 통일 및 병행 기동 현황**: `tikk-api`·`feed-hub`·`rest-pool`·`shared-reads`와 직결 엔진(`direct-engine`·`engine-wasm`)이 `main`에 반영되어 있으며, 게이트웨이 셀은 퇴역·제거되었습니다(입구의 `gw.` 호스트는 걷어냈고, 남은 웹·금고·`api`·`contract`의 죽은 게이트웨이 경로는 2차 `gw-retire-b`에서 정리). 백테스트(`/api/backtest/*`), 유사 패턴, 스크리너 읽기 사본(`TIKK_API_SCREENER_DB`), 고래 창(`feed-hub` `WHALE:ALL` + `hubWhaleRoute`), 문서 9종(`watchlists`·`screens`·`layouts`·`drawings`·`settings`·`heatmap_themes`·`accumulate_rules`·`similar_patterns`·`strategies`), 히트맵 카탈로그 게시는 이미 정문에 들어 있습니다. 운영자 서버 은퇴([ADR 0087](adr/0087-operators-use-the-front-door-with-read-only-ops-routes-and-ssh-admin-channel.md))를 위한 다섯 덩어리와 끄기 2단계는 다음과 같습니다.
  - 다섯 덩어리: (1) 운영 화면(`/v1/ops/status`·`/v1/ops/collector/*` 읽기 전용 운영 라우트와 `/ops` 페이지), (2) 매매 복기 공개 모드(직결 엔진 기간 조회 + 확정일 캐시, 브라우저 WASM 포렌식, `journal` 계정 문서), (3) 웹 셋업 내보내기·가져오기(문서 API 기반), (4) 히트맵 테마 CLI 작업 공간의 정문 내부 라우트 전환, (5) 백그라운드 작업 주체 단일화(스크리너 `vally-screener.service` 전환, ETF `vally-etf.service` 이전, 운영 알림 `vally-collector-alert.service` 이전).
  - 끄기 2단계: 단계 A(`tailscale serve --https=443 off`로 운영자 리스너 내림, `scripts/operator_parity.py --strict`·동등성 e2e·자료 이전·운영자 서버 키 비움 통과 뒤) → 5거래일 관찰 → 단계 B(`vally-server.service` 정지, 스크리너·ETF 쓰기 주체 전환 완료 뒤). 전환 완료 후 운영자도 `tikk.trading` 정문만 쓰며, Tailscale에는 서버 관리(SSH·수집기 제어·키 교체·테마 CLI 포워드)와 프리뷰(`:8443`)만 남깁니다.
- **공용 시세 허브 확장 (PR #1411 · #1421)**: `feed-hub`/`feed-ingest`는 체결·호가·분봉 외 5개 추가 채널(지수 `0J`·프로그램 `0w`·거래원 `0F`·장후시간외 `0E`·VI `1h`)과 `NxtListing` 기반 예상체결 이어 붙이기를 지원합니다. 원천은 수집기의 **수집 탭**입니다([ADR 0082](adr/0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md)). 계정당 동시 WebSocket 연결 상한은 `TIKK_FEED_MAX_CONNECTIONS_PER_ACCOUNT = 5`이며 초과 시 `4029 connection_limit`로 닫습니다.
- **데스크톱 앱**: 사용자 PC에서 네이티브 개인 엔진(Tauri 2)으로 증권사에 직접 연결하고, 로그인·문서·공용 시세·주문 장부는 `tikk.trading`·`rt.`와 연동합니다.

---

## 2. 로그인 · 계정 · 세션 · 인증 정책 (ADR 0023 · 0040 · 0060)

### 2.1 로그인 방식 (OAuth 전용)
- **IdP**: **Google**과 **Naver** OAuth(PKCE, `state`·`nonce`)만 지원하며, 비밀번호 로그인은 두지 않습니다.
- **계정 식별**: 계정은 `(provider, subject)` 쌍으로 유일하게 식별합니다. 이메일 주소로 서로 다른 IdP 계정을 자동 병합하지 않습니다.
- **리다이렉트 고정**: 로그인 성공 후 복귀 주소는 항상 공개 출처의 `/`로 고정해 오픈 리다이렉트를 구조적으로 차단합니다. 실패 시 `/?login=error&reason=<cancelled|idp_failed|account_limit|blocked>`로 이동합니다.

### 2.2 세션 쿠키 & 수명
- **쿠키 이름·속성**: 다중 사용자 `tikk-api`는 `__Host-tikk_session`(`crates/api/src/app.rs`, 구 `account-server`·공개 리스너는 `__Host-vally_session`)을 사용하며 속성은 `HttpOnly; Secure; SameSite=Lax; Path=/`입니다. `__Host-` 접두로 같은 도메인/서브도메인에서의 쿠키 덮어쓰기를 차단합니다.
- **토큰 저장**: 원문은 32바이트 난수이며, DB에는 **SHA-256 해시만** 저장합니다.
- **만료 규칙**: **30일 미사용(유휴 만료)** 또는 **생성 후 90일 경과(절대 수명)** 시 만료됩니다. 마지막 사용 시각(`last_used_at`)은 1시간 이상 지났을 때만 갱신해 DB 쓰기 부하를 줄입니다.
- **CSRF·출처 보호**: 모든 요청의 `Host`가 공개 출처와 일치해야 하며, `GET`·`HEAD`·`OPTIONS` 외 요청은 `Origin` 일치와 `Content-Type: application/json`이 필수입니다.

### 2.3 입장권 & 기기 서명
- **60초 입장권(Ticket)**: `api`가 Ed25519로 서명해 수명 60초, 대상(`rt`), 계정 ID, 기기 키 지문을 실어 발급합니다. `feed-hub`는 `api` 공개키로만 검증합니다. (`gw` 대상과 셀 배정은 게이트웨이 퇴역으로 사용하지 않습니다.)
- **기기 공개키 등록부 (`device_keys`)**: `/v1/device-key` 등록 시 계정별 `device_keys` 표에 기기 공개키를 보관합니다. 브라우저 주문은 30초 유효 기기 서명(`SignedOrder`)을 검증합니다(서버 모으기 자동 매수 실행 경로는 ADR 0085의 게이트웨이 퇴역으로 폐기되었으며 4.2절을 따릅니다).

### 2.4 가입 상한 · 차단 · 권한 · 계정 삭제
- **가입 상한 & 차단**: 새 다중 사용자 `api` 서버의 기본 가입 상한은 **`DEFAULT_MAX_ACCOUNTS = 10`명**(`TIKK_API_MAX_ACCOUNTS`, `crates/api/src/config.rs`)이며, ADR 0060 개시 순서(초대 10명 → 100명 → 공개)에 맞춰 환경변수로 단계 상향합니다 *(구 단일 서버 공개 리스너의 기본값은 100명)*. 상한을 초과하면 신규 가입만 거절하고 기존 계정 로그인은 허용합니다. `VALLY_PUBLIC_BLOCKED_ACCOUNTS`(`provider:subject`) 목록 계정은 세션 검증(401)과 로그인을 모두 차단합니다.
- **운영자 권한 (ADR 0074 · 0087)**: 역할은 닫힌 열거형 `Role { Operator, CatalogEditor }` 하나며 `Operator`는 `CatalogEditor`를 포함합니다. 허용 목록은 서버 설정 `TIKK_API_OPERATORS`(base64url `AccountId` 목록, `TIKK_API_CATALOG_EDITORS`와 같은 형식과 같은 파서)로 받아 시작 시 메모리 집합으로 판정합니다(DB 조회 0회). `SessionView.roles`는 UI 표시용이며 서버는 요청마다 다시 확인합니다. 운영 라우트(`/v1/ops/*`)는 `GET` 전용이고 비운영자에게는 `404`(세션 없으면 `401`)로 답하며 자체 동시 상한(2)·읽기 한도(계정당 2/초, 버스트 10)와 `AuditEvent::OpsViewed` 감사(표면·세션당 시간당 1회)를 둡니다. 서버 상태를 바꾸는 조작(수집기 재시작, 스크리너 강제 갱신, 키 교체, 차단 목록)은 Tailscale SSH 관리 채널에 남깁니다. 구 단일 서버 공개 리스너의 `VALLY_COLLECTOR_ADMINS`는 운영자 리스너 퇴역과 함께 대체됩니다.
- **계정 삭제 (`DELETE /v1/account`)**: 계정의 identity, 세션, 커넥터 토큰, 모든 사용자 문서(셋업), 기기 키, 동기화 암호문 등을 서버에서 일괄 삭제하고 세션을 즉시 폐기합니다. (브라우저 로컬 금고 삭제는 화면에서 별도 안내)

---

## 3. 사용자 DB · 문서 저장소 · 감사 로그 정책 (ADR 0006 · 0024 · 0060)

### 3.1 저장소 엔진 분리
- **1인용 로컬 서버 (`vally-server`)**: 로컬 SQLite(`data/vally.db`, `crates/server/src/config.rs` 기본 경로)에 사용자 셋업·매매일지 컨텍스트 등을 저장합니다.
- **다중 사용자 공용 서버 (`crates/api`)**: 사용자 DB에는 증권사 앱키·시크릿·토큰 평문을 담는 컬럼이 없으며, 예외적으로 금고 동기화 암호문(서버 복호화 불가)만 보관합니다. (과거 모으기 임대 표와 저장된 감사 출처 이름은 기록 호환용으로 유지합니다.)
- **시세 캐시 분리 (ADR 0003)**: 시세·일봉·분봉·호가 데이터는 사용자 DB에 섞지 않고 별도 캐시/디스크 저장소(DuckDB·Parquet·공용 파일)로 관리합니다.

### 3.2 사용자 문서 (Setup Documents, `/v1/documents/{kind}[/{id}]`)
- **문서 종류 (`DocumentKind`, 9종 + `journal` 예정)**: `watchlists`(관심종목·그룹), `screens`(스크리너 조건식), `layouts`(창 배치·연동 색), `drawings`(차트 드로잉), `settings`(화면 설정), `heatmap_themes`(히트맵 테마), `accumulate_rules`(서명된 모으기 규칙), `similar_patterns`(유사 패턴 보관), `strategies`(백테스트 전략). 매매 복기 진입 맥락·메모용 `journal`(월별)을 추가 예정입니다(ADR 0087).
- **원칙**:
  - 문서에는 **시세 원문이나 시세에서 파생된 계산값을 저장하지 않습니다**.
  - 모든 문서는 **`revision` 기반 낙관적 동시성 제어**, **삭제 표시(tombstone)**, **문서 크기 상한** 규칙(ADR 0024)을 따릅니다.
  - 문서 변경 이벤트는 `/v1/document-events`(SSE)로 같은 계정의 다른 탭/기기에 실시간 전파됩니다.
  - 공개 모드 웹은 요청 계층(`web/src/public-mode/documents.ts`)에서 기존 `/api/watchlists`·`/api/layouts`·`/api/drawings` 등을 `/v1/documents`로 투명하게 변환합니다.

### 3.3 감사 로그 (Audit Hash Chain)
- 로그인, 기기 키 등록/폐기, 주문 의도/확정 결과 등 중요 사건은 `/v1/audit`에 **해시 체인**으로 기록해 위변조를 탐지할 수 있게 합니다. 미해결 주문 열림·닫힘의 진실은 서버 주문 장부(`order_intents`, [ADR 0083](adr/0083-the-server-order-ledger-is-the-only-truth-of-unresolved-orders-and-clients-swap-in-versioned-snapshots.md))가 쥡니다.

---

## 4. 사용자 키 · 금고 · 모으기 보안 (ADR 0060 · 0082 · 0085)

### 4.1 브라우저 금고 (`vault.tikk.trading`)
- **기본값(로컬 금고 + 직결 엔진 워커)**: 사용자 증권사 앱키·시크릿·토큰은 별도 출처(`vault.tikk.trading`)의 브라우저 로컬 금고와 SharedWorker WASM 직결 엔진(`engine-wasm`) 안에만 둡니다. 서버는 사용자 키를 받지 않으며 주문과 계좌 실시간은 사용자 PC에서 증권사로 직접 나갑니다.
- **키 등록 마법사 & 거절 복구**: 공개 모드는 **준비·IP 등록 → 키 입력 → 보관·동기화 → 연결 테스트** 4단계 마법사(`web/src/features/key-wizard/`)와 금고 동기화 UI(`VaultSyncControls`)를 제공합니다. 키움 `8050` 거절 시 사용자 PC의 공인 IP(`api.ipify.org`) 확인과 `RecoveryCard` 복구 흐름으로 연결합니다.
- **금고 동기화(선택, 기본 꺼짐, ADR 0066)**: 사용자가 켤 경우 금고 비밀번호로 브라우저에서 직접 암호화한 암호문 한 덩어리만 서버(`vault_blobs`)에 보관합니다. 현재 구현은 WebCrypto 네이티브 **PBKDF2-SHA256 600,000회**를 사용하며(CSP `wasm-unsafe-eval` 회피), 계약·서버는 **Argon2id (64MiB·3회)** 하한도 함께 수용하도록 준비돼 있어 추후 확장할 예정입니다.
- **분실 복구**: 서버가 비밀번호를 모르므로 복구 불가하며, 「동기화 금고 초기화」 후 새 비밀번호로 증권사 키를 재등록합니다.

### 4.2 모으기 (ADR 0082 · 0085)
- **웹 다일 임대 퇴역**: 게이트웨이 셀 퇴역에 따라 서버가 `LeaseToGateway` 봉투로 웹 사용자의 모으기 주문을 대신 실행하는 경로(`/internal/v1/accumulate/run`)는 폐기했습니다. 공개 모드에서는 모으기 화면을 열지 않고 `api` 예약 실행을 끈 채 둡니다.
- **데스크톱 앱 모으기**: 데스크톱 앱의 모으기만 남기며, 실행 전에 서버 키 주인 표를 확인합니다.

---

## 5. 공용 데이터 · 조회 풀 · 공개 모드 읽기 (ADR 0040 · 0043 개정)

### 5.1 수집 데몬 & 조회 풀 (`rest-pool`, `B+` 정책)
- **수집 키 10개 풀 공유**: 별도 `role: rest` 키움 키를 두지 않고, 기존 수집 키 10개의 토큰 파일을 잠금 없이 감시하는 조회 풀(`collector query --child`)이 사용자 조회와 공용 자료 생성을 함께 처리합니다 (`role: rest`는 한투 전용).
- **공용 몫 15% 보장**: 풀 용량의 **15%(`G = ceil(15% × 차선 × 8)`)**를 공용 자료 일(30초 스냅샷·순위·시장개요·VI·장중 테마)에 보장합니다. 평소 미사용분은 사용자 조회가 100% 쓰고, 폭주 시에도 보장 몫은 `ScreenBulk`로 승격하되 화면 예약 칸(`SCREEN_RESERVED_SLOTS`)은 침범하지 않습니다.
- **장애 격리**: `rest-pool/src/breaker.rs` 회로 차단기는 특정 차선에서 **일시 오류 3연속** 또는 **분당 제한 응답(429) 10회**가 누적되면 그 차선만 **60초 냉각(`Cooling`)** 상태로 격리하고 나머지 정상 차선으로 자동 우회합니다.

### 5.2 공개 모드(키 없는 사용자) 데이터 제공 & 한도
- **전 창 열람 허용(주문만 잠금)**: 키 없는 사용자도 공용 조회 풀 + 수집 파일 + 시세 허브(`WHALE:ALL` 고래 창 포함) 기반으로 차트·호가·체결·프로그램·거래원·시초 전·체결 매트릭스·관심종목 현재가·고래 창을 모두 열람할 수 있으며, **주문(`order`) 창만 잠금**을 유지합니다.
- **수집기·공용 자료 및 스크리너 확장 (PR #1418 · #1420 · #1422 · #1424)**:
  - 장중 5초 `daily-micro-live` 오버레이(`LIVE_MICRO_EVERY = 5s`)로 장중 프로그램·고래·VI 미시 열을 보강합니다.
  - 동시호가·VI 예상체결은 허브 세션 보드(`ExpectedHistoryBoard`)와 수집기 `0H` 백필(`GET /api/symbols/{code}/expected-history`)로 복원하고 적응형 빈 행 도킹 패널로 표시합니다(ADR 0067).
  - 수집기 전종목 고래 JSONL(`whales/<YYYYMMDD>/<키 이름>.jsonl`, 1,000만 원 이상 부호 있는 체결)을 250ms 주기로 tail해 당일 고래 이력을 영속화합니다.
  - 스크리너는 닫힌 날 7주기 분봉 아카이브(`minute-closed/<YYYYMMDD>/<주기>.bin`, `1m`~`60m`, 주기당 약 780봉)와 오늘 1분봉 게시본(`MinuteBook`)을 읽어 증권사 호출 없이 분봉 조건식을 판정합니다(ADR 0068). 스크리너 주기적 자동 실행(ADR 0069 예정)은 진행 중입니다.
- **요청 제한 & 오류 마스킹**:
  - 조회 풀(`query.sock`) 경로는 `TIKK_API_QUERY_PER_SECOND = 5`·`TIKK_API_QUERY_BURST = 20` 토큰 버킷, `api` 경로별 읽기 한도(`read_limit.rs`: 운영자 경유 6/초·버스트 60, 공용 30/초·버스트 150)와 공개 리스너 동시 처리 상한(전체 64 / 계정당 8 / 익명 16)이 걸리며, 초과 시 `429`/`503` + `retryAt`(1~5초 클램프)으로 답합니다.
  - 공용 미시 지표 10일, `watch/micro` 40종목, 투자자별 자료 365~366일 하한.
  - `SharedFailure` 타입 경계에서 5xx 내부 진단·키움 원문 오류·`manualActionRequired=true`를 고정 문구로 마스킹합니다.

---

## 6. 워크스페이스 & UX 핵심 규칙

- **관심종목 (ADR 0018)**: 한 종목이 여러 그룹에 중복 소속 가능. 우클릭 **그룹 체크리스트 피커**(연속 다중 토글·검색·즉석 새 그룹 생성)와 순위/스크리너 **드래그 앤 드롭 추가** 지원.
- **연동 색 (`A~J` / 끔) — 스마트 시드**: 대상 색에 종목이 있으면 합류, 비어 있으면 현재 창 종목을 자동 시드(주식 전용 창은 `IDX:` 시드 차단). 마지막 창이 떠난 색은 즉시 정리(prune).
- **일봉 과거 보기 시점 차단 (ADR 0070, PR #1426)**: 일봉(`D`)은 클라이언트(`web/src/chart/dayCutoff.ts` `cutHistory`)에서 기준일 끝까지만 봉 열을 잘라 지표·Y축·재무 패널(`cutFinancialsPage`)에 미래 봉·공시가 섞이지 않게 막습니다. 과거 보기 컨트롤은 고스트 인라인 C안(`ChartJumpChip`)으로 통일하고, 봉 우클릭 "이 날로 과거 보기"·단축키(`Alt+←`·`Alt+Shift+G`·`Alt+→`)·달력 단추로 진입합니다.
- **창 밀집도·탐색·시각 통일 (PR #1427 · #1428 · #1429)**: 10호가 최소 `220×200`, 호가주문 최소 `280×360`(`<440px` 높이에서 빈 상태 줄·요약 접기), 순위 창 키보드 탐색(`ArrowUp`/`ArrowDown`/`Home`/`End`), 불필요한 호버 테두리 라인 제거, 모든 우클릭·드롭다운 메뉴(`.ui-popover[role=menu]`) 배경을 지표설정 기준 불투명 `var(--raised)`로 통일했습니다. 색상 팝오버는 즉시 적용·바깥 클릭/닫기/Enter 확정·Esc 복구로 통일했고, 검색창은 변경 대상 바를 없애고 단축키를 `/`로 단일화했으며, 인라인 종목 검색 결과·트리거에서 관심종목 등 드롭 대상로의 드래그 앤 드롭을 지원합니다.

---

## 7. 개발 · 리뷰 · 머지 파이프라인 (`$BOLT` + `chute`)

- **저장소 규칙 (`AGENTS.md`)**: `GLOSSARY.md`·`docs/adr/` 준수, 새 코드 주석 줄 금지, `cargo fmt` 미실행, 키움 시험은 합성 transport만 사용, 결정적 부하/타이밍 시험, 모든 머지는 `chute` 전용.
- **`$BOLT` 시리즈 파이프라인 (`land-once` + `pre-land` + `post-merge` 묶음 리뷰)**:
  1. **의존성 분할 & 사전 충돌 차단**: 플래너 PR 묶음 중 순차 의존 묶음은 구현자 1명이 `land-once`(step 1→N)로, 파일이 안 겹치는 독립 묶음은 병렬 구현자(`fan-out`)로 분할합니다. `bolt.py plan --touch` & `overlap`으로 핫 파일 겹침·`git merge-tree` 충돌을 사전 차단(`--land-after`)합니다.
  2. **논스톱 구현**: `bolt.py report --kind step`으로 `step 1→N` 논스톱 커밋·보고 (`rebase`/`amend` 금지, 겹침 시에만 step 경계 `git merge origin/main`). pstack 구현 단계는 `deslop`·`no-comments`만 필수로 수행해 속도를 높입니다.
  3. **선머지 후 묶음 리뷰 (`mode = "post-merge"`, 기본)**: 개별·시리즈·fan-out PR 모두 구현 검증(Rust/`web.py`/E2E/`deslop`/`no-comments`/`chute preflight`)을 통과하면 사전 리뷰 없이 `bolt.py ready` → `gate.py` → `chute submit`으로 바로 머지합니다. 미리뷰 머지 PR이 10개(`batch_size = 10`) 모이면 `origin/main`에서 `--batch --prs <PR목록> --range <기준커밋>..origin/main`으로 **묶음 리뷰 1회**(`/thermos` + `/interrogate`)를 돌리고 나온 결함만 수정 PR 1개로 해결합니다. 10개 미만이라도 누적 변경량이 `batch_max_changed_lines = 8000`줄 이상이면 오케스트레이터가 조기 묶음 리뷰를 제안합니다(`high_risk_pre_merge = true` 설정 시 고위험 경로만 사전 리뷰 예외).
  4. **직렬 착지 & 선제 `resync`**: `bolt.py land --next`로 PR 1개씩 `chute` 머지 → 머지 직후 대기열 자동 선제 `resync`(무충돌 시 기존 리뷰 승계).
  5. **자동 범인 탐색**: `post_failed` 시 `bolt.py bisect`가 실패 시험만 step 단위 이진 탐색해 `fix` 지시에 범인 step 자동 첨부.
