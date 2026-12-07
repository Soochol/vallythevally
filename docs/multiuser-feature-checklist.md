# 단일 사용자 기능 대 다중 사용자 경로 대조표 (초안)

PR 14의 머지 조건("1인용 화면 기능 목록 대조표에 빈 칸 없음")을 재기 위한 초안이다. 빈 칸을 어떻게 나눠 채울지는 결정을 받은 뒤 이 문서를 고친다.

기준 커밋: `origin/main` (`52cf413fa`, 2026-12-06 갱신). 화면 목록은 `web/src/features/*`, 호출 경로는 `web/src/api/*.ts`, `crates/shared-reads/src/lib.rs`, `crates/contract/src/documents.rs`, `crates/feed-hub/src/stream.rs`, `web/src/stores/realtime.ts`를 대조해 갱신했다. 운영자 리스너 경로 전체 분류표는 [`docs/operator-parity.toml`](operator-parity.toml)을 따른다.

## 읽는 법

- 상태: **연결됨**(서버·웹 둘 다 있음) / **부분**(서버만 있거나 일부만 있음) / **빈 칸**(다중 사용자 경로 없음) / **운영자·해당 없음**.
- `SR` = `crates/shared-reads/src/lib.rs` `Reads::router`(53~91행 부근에서 경로 등록, 재무는 `crates/server/src/financials/routes.rs`, ETF는 `server::reads::etf_routes`)
- `DOC` = `crates/api/src/documents/mod.rs` `/v1/documents/{kind}[/{id}]`, 종류 `crates/contract/src/documents.rs` `DocumentKind` 9개(`watchlists`, `screens`, `layouts`, `drawings`, `settings`, `heatmap_themes`, `accumulate_rules`, `similar_patterns`, `strategies`). 매매 복기 메모·진입 맥락용 `journal` 추가 예정(ADR 0083).
- `GW` = `crates/contract/src/gateway.rs` `GatewayCall`(balance, holdings, open_orders, watch_account, unwatch_account, order, order_switch, lease, accounts, buying_power, fills, detach), 웹 어댑터 `web/src/gateway/orders.ts`
- `HUB` = `crates/feed-hub`(`FeedChannel` 10종: `Trades`·`Book`·`Bars`·`Quote`·`Index`·`Program`·`Brokers`·`AfterHours`·`Vi`·`Whales`), 웹 라우팅 `web/src/feed/legacy.ts`·`quotes.ts`·`vi.ts`·`whale.ts`
- 웹 어댑터: 공개 모드에서만 `web/src/public-mode/documents.ts`가 `web/src/api/http.ts`의 요청 계층에서 옛 `/api/watchlists`·`/api/screens`·`/api/heatmap/themes`·`/api/ui-state`·`/api/layouts`·`/api/drawings`·`/api/strategies`·`/api/setup/similar-patterns` 호출을 `/v1/documents`로 바꿔 보낸다. 호출처 코드와 응답 모양은 그대로이고 로컬 모드는 옛 경로를 그대로 쓴다. 본문은 `revision`까지 그대로 문서 본문에 저장한다(서버 히트맵 읽기가 `HeatmapThemes` 모양을 읽는다).
- 확인 필요: 코드를 읽고도 단정하지 못한 행.

## 1. 로그인·계정·감사

| 기능 | 기존 경로 | 다중 사용자 경로 | 상태 |
|---|---|---|---|
| 로그인(Google/Naver)·세션 | `/api/account`, `/api/account/login`·`logout`·`refresh` | `/v1/auth/{provider}/start`·`callback`, `/v1/session/{provider}/start`, `/v1/session`, `/v1/session/logout` (`crates/api/src/app.rs`), 웹 `web/src/public-mode/session.ts`, `features/landing/useLoginStart.ts` | 연결됨 |
| 계정 삭제 | `/api/account/delete` | `DELETE /v1/account` (`app.rs`) | 연결됨 (웹 호출처 확인 필요) |
| 최초 동기화·로컬 교체 | `/api/account/initial-sync`, `replace-local`, `sync` | 해당 없음(계정이 곧 문서 저장소, 동기화 개념 없음) | 운영자·해당 없음 |
| 서버 모드 판별 | `/api/server-mode`, `/api/public-usage` | `GET /api/server-mode` (`crates/api/src/app.rs`, 비인증 `{"mode":"public"}`), `/api/public-usage`는 운영자 전용 | 연결됨 |
| 감사 기록 | (없음) | `/v1/audit`, `/internal/v1/audit` | 연결됨 (신규) |
| 입장권 | (없음) | `POST /v1/tickets`, `/v1/device-key`, `/v1/ticket-key` | 연결됨 (신규) |

## 2. 차트(`features/grid`, `chart/`, `jump`, `chart-settings`, `indicator-*`)

| 기능 | 기존 경로 | 다중 사용자 경로 | 상태 |
|---|---|---|---|
| 실시간 봉(통합 거래소, 1~60분) | `/api/ws` `subscribe`(bar/confirmed) | HUB 분봉 채널 + `hubBarRoute` (`web/src/feed/legacy.ts`) | 연결됨 |
| 실시간 일·주·월·분기·년봉 | `/api/ws` `subscribe` | HUB 분봉으로 합침, 시드는 SR `/api/bars?limit=1` | 연결됨 |
| 거래소별(KRX/NXT) 실시간 봉 | `/api/ws` `subscribe` venue | 없음(`docs/feed-hub.md`: 한투 수집은 거래소별 체결 없음) | 빈 칸 |
| 과거 봉 페이지 | `GET /api/bars` | SR `/api/bars`(오늘 분봉=수집 파일, 과거=운영자 키+캐시). SR이 `kiwoom_unavailable`(503)이면 게이트웨이 `bars`로 사용자 키움 키에서 한 쪽씩(낮은 우선순위, 키움만·지수 제외) | 연결됨 |
| 날짜 점프 | `GET /api/bars/jump` | SR `/api/bars/jump`(운영자 키+캐시) | 연결됨 |
| 재무 지표 오버레이 | `/api/symbols/{code}/financials`, `financial-source` | SR 재무(`TIKK_API_FINANCIAL_DB` 켰을 때) | 연결됨 |
| 투자자 순매수 지표 | `/api/symbols/{code}/investor-net-shares` | SR `investor-net-shares`(운영자 키) | 연결됨 (웹 공개 모드는 REST 주기 조회) |
| 틱 CVD·프로그램 시계열·체결 속도·외국계 거래원·매물대 | `/api/symbols/{code}/tick-cvd`, `program-series`, `tape-velocity`, `foreign-broker-series`, `volume-profile` | SR 수집 저장소 읽기(일별 프로그램은 운영자 키 먼저) | 연결됨 (웹 공개 모드는 REST 주기 조회) |
| 호가 합계·깊이 시계열 | `/api/symbols/{code}/quote-totals`, `quote-depth` | SR `quote-totals`, `quote-depth`(공용 분 호가 파일, 보관소 없음) | 연결됨 (웹 공개 모드는 REST) |
| 신규 호가벽 | `/api/symbols/{code}/fresh-walls`, ws `feed_fresh_wall` | SR `fresh-walls`(수집 저장소), 실시간 없음 | 부분 (REST만, 실시간 없음) |
| 미시 이벤트 | `/api/symbols/{code}/micro-events` | SR `micro-events`(수집 저장소) | 연결됨 (웹 공개 모드는 REST) |
| 비교 종목 | `/api/bars` | SR `/api/bars` | 연결됨 |
| 지표 설정·보조 지표 연산 | 클라이언트(`indicators-wasm`) | 서버 경로 불필요 | 운영자·해당 없음 |
| 지표·차트 설정 저장 | `/api/ui-state`, 레이아웃 | DOC `settings`, `layouts` | 연결됨 (공개 모드 웹 어댑터) |

## 3. 호가(`features/book`, `market-window`)

| 기능 | 기존 경로 | 다중 사용자 경로 | 상태 |
|---|---|---|---|
| 실시간 호가 | `/api/ws` `subscribe_feed` book | HUB 호가 채널 + `hubFeedRoute` | 연결됨 |
| 호가 초기 스냅샷(REST) | `GET /api/symbols/{code}/order-book` (`features/book/useBookFeed.ts:80`) | SR `order-book`(운영자 키) | 연결됨 (웹 공개 모드는 REST 주기 조회) |
| 예상 체결(동시호가·VI) | ws book `expected` | HUB 호가 프레임 `expected` (pr14b) | 연결됨 |
| 시간외 합계 | ws `feed_after_hours` | HUB `AfterHours` 채널 + `legacyAfterHours`(`web/src/feed/legacy.ts`) | 연결됨 |
| 종목 일 요약·시세 정보 | `GET /api/symbols/{code}/day-summary` | SR `day-summary`(운영자 키) | 연결됨 (웹 공개 모드는 REST 주기 조회) |
| 펀더멘털(시세 정보 창) | `GET /api/symbols/{code}/fundamentals` | SR `fundamentals`(운영자 키) | 연결됨 (웹 공개 모드는 REST 주기 조회) |
| VI 상태·VI 예상가 | ws `vi_snapshot`·`vi_update`·`vi_expected_snapshot` | HUB `Vi` 채널 + `hubViRoute`(`web/src/feed/vi.ts`), SR `/api/market-overview/vi` | 연결됨 |
| 종목 정보·시세 REST | `GET /api/quotes?symbols=` | SR `/api/quotes`(공용 스냅샷 먼저, 운영자 키 있으면 나머지를 키움, 없으면 스냅샷만) | 연결됨 |

## 4. 체결(`features/trades`, `tape-matrix`, `whale`)

| 기능 | 기존 경로 | 다중 사용자 경로 | 상태 |
|---|---|---|---|
| 실시간 체결 테이프 | `/api/ws` `subscribe_feed` trades | HUB 체결 채널 | 연결됨 |
| 당일 체결 초기값 | `GET /api/symbols/{code}/trades` | SR `trades`(운영자 키, 한 요청 3쪽 상한, 같은 질의 5초 캐시) | 연결됨 (웹 공개 모드는 REST 주기 조회) |
| 더 오래된 체결 | `GET /api/symbols/{code}/trades/older` | SR `trades/older`(수집 저장소, 없으면 운영자 키 3쪽) | 연결됨 (웹 공개 모드는 REST 주기 조회) |
| 체결음 | 클라이언트(`onFeedTap`) | HUB 체결을 그대로 탐 | 연결됨 |
| 체결 매트릭스 | `GET /api/symbols?q=`, ws trades | SR 검색 + HUB 체결 | 연결됨 (확인 필요: 종목 수 상한 200) |
| 고래(대량 체결) | ws `subscribe_whales`, `whale_snapshot`·`whale_tick` | HUB `Whales` 채널(`WHALE:ALL`, `TIKK_FEED_SHARED_DIR` 설정 시) + `hubWhaleRoute`(`web/src/feed/whale.ts`, `stores/realtime.ts`) | 연결됨 |

## 5. 프로그램·거래원·미시(`program`, `brokers`, `order`의 micro)

| 기능 | 기존 경로 | 다중 사용자 경로 | 상태 |
|---|---|---|---|
| 프로그램 실시간 | ws `subscribe_feed` program | HUB `Program` 채널 + `hubFeedRoute`(`web/src/feed/legacy.ts`) | 연결됨 |
| 프로그램 당일 타임라인 | `GET /api/symbols/{code}/program-trades` | SR `program-trades`(수집 저장소, 없으면 운영자 키 3쪽·당일 캐시) | 연결됨 (웹 공개 모드는 REST 주기 조회) |
| 거래원 실시간 | ws `subscribe_feed` brokers | HUB `Brokers` 채널 + `hubFeedRoute`(`web/src/feed/legacy.ts`) | 연결됨 |
| 거래원 일자별 | `GET /api/symbols/{code}/brokers`, `brokers/days` | SR 수집 저장소 읽기 | 연결됨 (웹 공개 모드는 REST 주기 조회) |
| 미시 지표 피드(OFI 등) | ws `subscribe_feed` micro, `feed_ofi` | 없음 | 빈 칸 |
| 투자자별 기록(`investors`) | `/api/symbols/{code}/investor-net-shares` | SR `investor-net-shares`(운영자 키) | 연결됨 (웹 공개 모드는 REST 주기 조회) |

## 6. 관심종목·검색·순위·스캐너

| 기능 | 기존 경로 | 다중 사용자 경로 | 상태 |
|---|---|---|---|
| 관심종목 목록 저장 | `GET/PUT /api/watchlists` | DOC `watchlists` | 연결됨 (공개 모드 웹 어댑터, 문서가 비면 빈 "기본" 목록) |
| 관심종목 실시간 시세 | ws `watch`, `quotes`, `watch_limited` | 웹 공개 모드는 SR `/api/quotes` 5초 주기 조회(`restWatchRoute`), 허브 시세 채널 라우팅은 없음 | 부분 (REST 주기 조회) |
| 관심종목 프로그램·고래 열 | `GET /api/watch/micro` | SR `watch/micro`(수집 저장소) | 연결됨 (웹 공개 모드에서 엶) |
| 종목 검색 | `GET /api/symbols?q=` | SR `/api/symbols` | 연결됨 |
| 종목 정보 | `GET /api/symbols/{code}` | SR `/api/symbols/{code}` | 연결됨 |
| 검색 미리보기 차트 | `GET /api/bars` | SR `/api/bars` | 연결됨 |
| 순위 창 | `POST /api/rankings` | SR `/api/rankings`(수집기가 미리 만든 조건만) | 부분 (임의 조건은 `not_prepared`) |
| 스캐너(`scanner`) | 순위·`quotes` 조합 | SR 순위 + 시세 없음 | 부분 (확인 필요) |
| 종목 끌어놓기·링크 색상 | 클라이언트 | `layouts` 문서에 담김 | 부분 |

## 7. 스크리너(`screener`, `screen-dialog`)

| 기능 | 기존 경로 | 다중 사용자 경로 | 상태 |
|---|---|---|---|
| 조건 실행 | `POST /api/screener/run` | SR(스크리너 사본 `TIKK_API_SCREENER_DB` 켰을 때) | 연결됨 |
| 분봉 조건 실행 | `POST /api/screener/run` (`1m`~`60m`) | SR(공용 자료 오늘 1분봉 `MinuteBook` + 닫힌 날 분봉 판 `minute-closed`, 확정 봉 단위 결과 재사용, 증권사 호출 없음) | 연결됨 |
| 상태 | `GET /api/screener/status` | SR | 연결됨 |
| 저장된 조건 | `/api/screens` | DOC `screens` | 연결됨 (공개 모드 웹 어댑터, 문서가 비면 빈 목록) |
| 업데이트·취소 | `POST /api/screener/update`, `update/cancel` | 없음(운영자 작업) | 운영자·해당 없음 |
| 실행 한도(동시·계정당) | 공개 리스너 `shared_guard` | `docs/shared-reads.md`: 아직 없음 | 빈 칸 |

## 8. 시장 페이지(`market-page`, `themes`)

| 기능 | 기존 경로 | 다중 사용자 경로 | 상태 |
|---|---|---|---|
| 지수·업종·수급·거래대금·연속 | `/api/market-overview/{index,sectors,flow,turnover,streaks}` | SR 같은 경로 | 연결됨 |
| 테마 | `/api/market-overview/themes` | SR | 연결됨 |
| VI 발동 | `/api/market-overview/vi` | SR | 연결됨 |
| 파생 카드 | `/api/market-overview/derived` | SR(공개 정책, 장 마감 뒤 대체 스냅샷은 `api` 프로세스 메모리) | 연결됨 |
| 프로 카드 | `/api/market-overview/pro` | SR(공개 정책, 공시 레이더는 `TIKK_API_FINANCIAL_DB` 읽기 전용, 대체 스냅샷은 메모리) | 연결됨 |
| 장중 수급 | `/api/market-overview/flow/intraday` | SR(공용 자료 장중 표본, 대체 스냅샷은 메모리) | 연결됨 |
| 키움 테마 순환 | `/api/kiwoom-themes`, `/api/kiwoom-themes/{code}` | SR `kiwoom-themes`(운영자 키움 REST, 45초 캐시) | 연결됨 |

## 9. 히트맵(`heatmap-page`)

| 기능 | 기존 경로 | 다중 사용자 경로 | 상태 |
|---|---|---|---|
| 보드 | `GET /api/heatmap/board` | SR(계정 `heatmap_themes` 문서 읽음) | 연결됨 |
| 흐름 | `GET /api/heatmap/flow` | SR | 연결됨 |
| 테마 편집·저장 | `GET/PUT /api/heatmap/themes` (`web/src/api/heatmapThemes.ts`) | DOC `heatmap_themes` | 연결됨 (공개 모드 웹 어댑터, 문서가 비면 빈 테마, 본문은 `HeatmapThemes` 그대로) |
| 키움 출처 보드 | `source=kiwoom` | SR(공용 자료 `kiwoomThemes`) | 연결됨 |
| 테마 CLI(`heatmap-themes-cli`) | 운영자 도구 | 해당 없음 | 운영자·해당 없음 |

## 10. ETF(`etf-page`)

| 기능 | 기존 경로 | 다중 사용자 경로 | 상태 |
|---|---|---|---|
| 펀드 목록·상세·변경·이력·좌수·유사 | `/api/etf/funds…` | SR `etf_routes`(ETF 폴더 설정 시) | 연결됨 |
| 종목별 보유 ETF | `/api/etf/stocks/{code}` | SR | 연결됨 |
| 누적·자금 흐름 | `/api/etf/accumulation`, `/api/etf/flows` | SR | 연결됨 |
| ETF 원자료 수집 | 기존 서버가 폴더에 모음 | `shared-reads.md`: 수집 데몬 이전은 PR 14 이후 | 부분 |

## 11. 주문·계좌(`order`, `account`, `status`, `topbar`)

| 기능 | 기존 경로 | 다중 사용자 경로 | 상태 |
|---|---|---|---|
| 계좌 목록·상태 | `/api/system/orders`, `/api/system/kiwoom` | GW `accounts` (`orders.ts` `status`) | 연결됨 |
| 주문 스위치 | `PUT /api/system/orders` | GW `order_switch` | 연결됨 |
| 계좌번호 확인 | `/api/trading/account-number`, `/api/system/orders/check-account` | GW `accounts` | 연결됨 |
| 잔고·보유 | `/api/trading/balance` | GW `balance`, `holdings` | 연결됨 |
| 미체결 | `/api/trading/open-orders` | GW `open_orders` | 연결됨 |
| 신규·정정·취소·일괄 취소 | `/api/trading/commands/place`·`modify`·`cancel`·`cancel-batch` | GW `order` (서명 `signing.ts`) | 연결됨 |
| 명령 목록·조회 확인 | `/api/trading/commands`, `commands/reconcile` | 브라우저 `localStorage` 명령 저장소(서버 저장 없음) | 부분 (기기를 바꾸면 사라짐) |
| 주문 가능 금액 | `/api/trading/orderable` | GW `buying_power` (`orders.ts:309`) | 연결됨 (`docs/broker-gw.md`는 아직 "거절"이라고 적혀 있어 문서가 뒤처짐) |
| 당일 체결 | `/api/trading/executions` | GW `fills` (`orders.ts:289`) | 연결됨 |
| 계좌 실시간 알림 | ws `trading_account_changed` | GW `watch_account` | 연결됨 |
| 미수 정책 | `PUT /api/system/orders/margin` | 웹 `GatewayOrders.setMarginPolicy`(계좌별, 이 기기 저장). 주문 가능 금액을 GW `buying_power` 증거금 값으로 표시, 계좌 증거금률 100%면 현금 기준 | 부분 (기기마다 따로) |
| 증권사 키 연결 | `/api/system/kiwoom/*` | 금고 출처 `web/src/vault/*` + `POST /v1/keys` (`docs/vault.md`) | 연결됨 (잠금 비밀번호는 아직 `unsupported`) |
| 키 삭제 시 Actor 즉시 종료 | `/api/system/kiwoom/keys/{id}` | 금고 `changed` 알림 → 앱이 GW `detach`와 임대 끄기, api가 임대 종료·계정 삭제 때 GW `/internal/v1/revoke` | 연결됨 (앱이 열려 있어야 금고 삭제가 즉시 반영) |
| 사용량·IP 확인·등록 IP | `/api/system/kiwoom/usage`, `ip-check`, `registered-ip` | 없음 | 빈 칸 (사용자 키 기준 필요, 확인 필요) |
| 시세 출처(마켓 키) | `/api/system/market-source`, `market-key` | 공용 수집으로 대체 | 운영자·해당 없음 |
| 실시간 재시작 | `/api/system/realtime/restart` | 해당 없음 | 운영자·해당 없음 |

## 12. 매매일지(`journal-page`)

| 기능 | 기존 경로 | 다중 사용자 경로 | 상태 |
|---|---|---|---|
| 체결 기간 기록 | `/api/trading/executions/history` | GW `fills_range`(최대 31일, 키움 요일별 kt00007, 한투 기간 한 번), 웹 `GatewayOrders.executionHistory`. 서버에 저장하지 않음 | 부분 (31일 창, 확정일 캐시 없음, 공개 모드 일지는 아직 잠금) |
| 체결 포렌식 | `/api/trading/executions/forensics` | 없음. 체결 내역을 공용 서버로 보내 계산해야 해 개인정보 결정이 먼저 필요 | 빈 칸 (결정 필요) |
| 일지 속 캔들 차트 | `/api/bars`, `/api/bars/jump` | SR `/api/bars`, `/api/bars/jump` | 연결됨 |
| 일지 메모·노트 | 서버 저장 여부 확인 필요 | DOC에 해당 종류 없음 | 빈 칸 (확인 필요) |

## 13. 백테스트·전략·셋업(`backtest-page`, `setup-wizard`)

| 기능 | 기존 경로 | 다중 사용자 경로 | 상태 |
|---|---|---|---|
| 백테스트 실행·판정·후보·추적·스윕 | `POST /api/backtest/{run,verdict,candidates,trace,sweep}` | SR `BacktestService`(스크리너 사본 판, 소유 차선 `account:<계정>`, ADR 0061) | 연결됨 |
| 화면 결과로 백테스트 | `POST /api/backtest/from-screen` | SR `backtest_from_screen` | 연결됨 |
| VI 구간 조회 | `GET /api/backtest/vi` | SR `backtest_vi`(수집 저장소 읽기) | 연결됨 |
| 분봉 백테스트(브라우저 연산) | 클라이언트 + `/api/bars` | 연산은 클라이언트, 봉은 SR `/api/bars` | 연결됨 |
| 전략 저장 | `/api/strategies`, `/api/strategies/{id}` | DOC `strategies`(ADR 0062) + 공개 모드 웹 어댑터(`web/src/public-mode/documents.ts`) | 연결됨 |
| 유사 패턴 검색·보관 | `POST /api/patterns/similar`, `/api/setup/similar-patterns*` | SR `similar_patterns` + DOC `similar_patterns`(ADR 0065) + 공개 모드 웹 어댑터 | 연결됨 |
| 스크립트 도움(LLM) | `/api/script/assist` | `tikk-api`의 `/api/script/assist`(운영자 키·Postgres 원장·전역 예산, ADR 0063·0077) | 연결됨 (사용자 키 BYOK는 다음 단계) |
| 셋업 내보내기·가져오기 | `/api/setup/export`, `import` | DOC로 대체 가능하나 웹 경로 없음 | 빈 칸 |
| 최초 설정 마법사 | `/api/system/*`, `/api/account` | 금고 연결 + `/v1/session` | 부분 (확인 필요) |

## 14. 사용자 저장물: 레이아웃·그리기·설정

| 기능 | 기존 경로 | 다중 사용자 경로 | 상태 |
|---|---|---|---|
| 레이아웃 목록·저장 | `/api/layouts`, `/api/layouts/{id}` | DOC `layouts` | 연결됨 (공개 모드 웹 어댑터, 목록은 문서 id 순서, 같은 이름·마지막 레이아웃 삭제 거절은 어댑터가 흉내) |
| 화면 상태 | `/api/ui-state` | DOC `settings` | 연결됨 (공개 모드 웹 어댑터, id `main`) |
| 그리기 도구 | `/api/drawings`, `/api/drawings/{id}` (`chart/drawings/sync.ts`) | DOC `drawings` | 부분 |
| 변경 알림(다른 탭) | ws `setup_changed` | `/v1/document-changes`, `/v1/document-events` | 부분 (웹 소비 없음) |
| 테마·밀도·단축키 | 로컬 저장 | `settings` 문서 | 부분 (확인 필요) |

## 15. 적립식(`accumulate-page`)·자동주문(`topbar`·`autoGuard`)·알림(`toast`)

| 기능 | 기존 경로 | 다중 사용자 경로 | 상태 |
|---|---|---|---|
| 적립 규칙·설정·실행 기록 | `/api/accumulate*` | DOC `accumulate_rules`(기기 서명 규칙), API `/v1/accumulate/{lease,runs}`, api 예약기 → GW `/internal/v1/accumulate/run`(ADR 0065) | 연결됨 (공개 모드 모으기 화면, 일일 한도·이월·모의 실행은 없음) |
| 자동주문 규칙·마스터 | `/api/trading/auto-orders*`, ws `auto_order_*` | 없음 | 빈 칸 |
| 알림·토스트 | 클라이언트, ws 이벤트 | GW 계좌 이벤트는 오지만 자동주문 이벤트 없음 | 부분 |
| 임대(장 마감까지 유지) | (없음) | 여러 날 모으기 임대: 금고가 `LeaseToGateway` 봉투를 봉하고 api가 보관(ADR 0065), 키 연결 패널의 임대 켜기·끄기 | 부분 (모으기만, 자동 감시 임대는 없음) |

## 16. 복기·수집(`book-replay`, `tick-replay`, `replay-core`, `premarket`, `collector-board`)

| 기능 | 기존 경로 | 다중 사용자 경로 | 상태 |
|---|---|---|---|
| 호가 복기 | `/api/symbols/{code}/book-replay`, `span`, `meta`, `days` | SR 수집 저장소 읽기 | 연결됨 (웹 공개 모드에서 엶) |
| 복기 체결·프로그램 | `/api/symbols/{code}/book-replay/trades`, `program` | SR 수집 저장소 읽기 | 연결됨 (웹 공개 모드에서 엶) |
| 복기 접근 확인 | `/api/book-replay/access`, `catalog` | SR 수집 저장소 읽기 | 연결됨 (웹 공개 모드에서 엶) |
| 틱 복기 | 위 복기 경로 + `/api/bars`, `quote-minutes` | 없음 | 빈 칸 |
| 시초 전 비교·일 목록 | `/api/symbols/{code}/premarket/days`, `compare`, `/api/premarket/snapshot` | SR 수집 저장소 읽기 | 연결됨 (웹 공개 모드는 REST 주기 조회) |
| 수집 현황판 | `/api/collector/status`, `coverage`, `disk`, `access` | 해당 없음(수집기 운영자 화면) | 운영자·해당 없음 |
| 수집 데몬 알림 | ws `collector_daemon` | 해당 없음 | 운영자·해당 없음 |
| 연결 상태 표시줄 | ws `kiwoom_link`, `market_source`, `status`, `hello` | HUB `link`/`source` 메시지, GW `ConnectReply` | 부분 |

---

## 요약: 빈 칸 행을 채우는 일의 종류

### A. 과거 자료를 REST로 읽는 길(SR 확장 또는 수집기 자료)
가장 큰 덩어리다. 차트가 막힌다.
- ~~`GET /api/bars`, `/api/bars/jump`~~ 14d에서 연결(오늘 분봉=수집 파일, 과거=운영자 키+캐시). 사용자 키 폴백은 14h
- ~~`/api/symbols/{code}/trades`, `order-book`, `day-summary`, `/api/quotes`, `quote-totals`, `quote-depth`~~ 14e에서 연결
- ~~`trades/older`, `tick-cvd`, `program-series`, `tape-velocity`, `foreign-broker-series`, `volume-profile`, `fresh-walls`, `micro-events`, `investor-net-shares`, `program-trades`, `brokers`, `brokers/days`, 복기 `book-replay/*`, 시초 전 `premarket/*`, `/api/watch/micro`~~ 14e-2에서 서버 연결, 14e-3에서 웹 공개 모드 창 잠금 해제(주문 창만 잠금)
- `fundamentals`, `/api/kiwoom-themes*`(시장 개요 `derived`·`pro`·`flow/intraday`는 14e에서 연결)

### B. `/api/ws` 실시간 종류를 허브에 더 싣기
- ~~`program`, `brokers`, `feed_after_hours`, 고래(`subscribe_whales`), 종목별 VI(`vi_*`)~~ 허브 10채널에 연결됨
- 남음: `micro` 피드, `feed_ofi`, `feed_fresh_wall`, 관심종목 시세(`hubWatchRoute` 보강), 거래소별 봉(KRX/NXT, 키 사용자는 직결 엔진)

### C. 사용자 문서 종류와 웹 어댑터
- 웹 어댑터: `watchlists`, `screens`, `layouts`, `drawings`, `settings`(ui-state), `heatmap_themes`, `strategies`, `similar_patterns`와 `accumulate_rules`까지 9종이 `DocumentKind`에 등록됐다. 드로잉은 종목 문서(id=종목코드)의 `items`에 항목 PATCH로 저장한다. 옛 `stale_revision`은 문서 버전 충돌(`version_conflict`)과 본문 `revision` 비교로 흉내 낸다. 남은 일: 변경 알림(`document-events`) 연결 확인, 셋업 묶음 내보내기·가져오기, 일지 메모·진입 맥락용 `journal` 문서 추가(ADR 0083).

### D. 게이트웨이 호출 추가
- 기간별 체결 이력, 포렌식(`executions/history`, `forensics`)
- 미수 정책(`orders/margin`)
- 키 삭제 때 Actor 즉시 종료(`api`가 `revoke`를 부르는 내부 경로)
- 명령 목록의 서버 저장(지금은 `localStorage`)

### E. 서버 쪽 스케줄러·임대 실행
- 적립식·자동주문: ADR 0082·0083에 따라 데스크톱 앱 개인 엔진 전용으로 둔다
- ~~백테스트 실행(`crates/backtest`를 `shared-reads`에 붙이기), 스크립트 도움(LLM)~~ 연결됨. 스크리너 실행 한도는 확인 필요

### F. 운영자 전용·해당 없음(채울 필요 없음)
- `/api/system/*`(키움 키·재시작·시장 출처), `/api/collector/*`(정문 운영 라우트 `/v1/ops/collector/*`로 이전 예정, ADR 0083), 스크리너 업데이트, 히트맵 테마 CLI(정문 내부 라우트로 이전 예정), `/api/account/*` 동기화 계열, `/api/public-usage`(정문 `/v1/ops/status`로 이전 예정)

## 집계(대략)

- 표의 행 117개: 연결됨 84, 부분 16, 빈 칸 9, 운영자·해당 없음 8 (2026-12-06 기준 스크립트로 센 값). 행을 묶거나 쪼개는 방식에 따라 달라질 수 있다.
- 확인 필요 행: 계정 삭제 웹 호출처, 체결 매트릭스 종목 수 상한, 스캐너, 일지 메모 저장, 마법사, 사용량·IP 확인.
