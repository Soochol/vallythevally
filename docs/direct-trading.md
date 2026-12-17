# 직결 시세

웹 키 사용자의 시세와 키움 계좌의 조회·주문을 키 주인 브라우저의 엔진에서 직접 처리하는 경로다. 금고 출처의 숨은 iframe 안 `tikk-engine` SharedWorker가 `direct-engine`(WASM)을 돌리고, 앱은 `postMessage`로만 말한다. 주문 감사 기록은 같은 워커가 `api`에 직접 보내며 게이트웨이를 거치지 않는다. 금고와 엔진 규약은 [`vault.md`](vault.md)를 따른다.

## 켜는 조건

meta `tikk-direct`가 `on`이고 `tikk-vault`가 있을 때만 켠다. 하나라도 없으면 금고 창도, 키 주인 요청도, 토큰 발급도 없고 조립은 허브·REST 대체 경로 그대로다. 로그인 상태(`signed_in`)일 때만 엔진 포트를 열고, 로그아웃하면 닫는다.

배포 HTML의 meta는 `deploy/multiuser-install`이 넣는다. `tikk-direct` meta는 늘 더하며 `TIKK_DIRECT`는 `on`(기본)만 받고 다른 값이면 게시 전에 멈춘다. 주입 뒤 검사가 meta가 들어갔는지 확인하고 없으면 배포를 멈춘다.

주문 런타임(`web/src/orders/start.ts`의 `ordersRuntime`)도 같은 조건에서만 생기고, 만들 때 소켓·공유 작업자·요청을 만들지 않는다. 주문 어댑터(`DirectOrders`)는 `DirectCaller`로 엔진에만 묻고, 엔진이 준비되지 않았으면 `not_connected`로 답한다. 키가 있는지는 `keyPresence` 스토어 하나로 판단한다. 공개 모드에서 허브가 켜져 있고 쓸 수 있는 직결 키가 없으면 키 없는 사용자로 보고 허브 중계를 안내한다. 직결이 켜져 있으면 `setUserKeyBars` 대체 길은 쓰지 않는다.

## 라우터 순서

1. 직결: 엔진이 자리를 준 종목만. 자리 사건은 엔진이 알린다.
2. 허브 보충: 자리가 없는 종목, 직결이 내려간 동안, 엔진이 싣지 않는 채널.
3. 실시간 아님: 허브가 `not_collected`·`subscription_limit`으로 거절하면 처음 받은 값에 머문다. 직결 자리가 잠깐 빈 것이면 15초 안에 돌아오는 동안 아무것도 보이지 않고, 넘기면 위 막대의 경고 버튼이 알린다([ADR 0101](adr/0101-realtime-stops-are-judged-once-and-shown-in-one-alert-button.md)).

엔진이 싣는 것은 통합(`combined`) 거래소의 체결·시간외 잔량(`after_hours`)·프로그램·거래원과 지수(`index`), 통합·KRX·NXT 호가와 분봉(`bars`)과 시세(`quote`)다. KRX·NXT 호가는 통합 `0D` 한 건에서 나누고 KRX·NXT 분봉은 통합 `0B` 체결마다 실린 거래소로 나누므로 자리를 더 쓰지 않는다. 지수는 하나가 자리 하나를 쓰고, 관심종목 지수는 관심종목 순위, 지수 차트는 차트(분봉) 순위다. 그 밖의 구독은 엔진 피드가 `unsupported_stream`으로 거절하고 허브로 간다. 코드는 `web/src/feed/router.ts`(`directFeedRoute`, `directBarRoute`, `directQuoteSource`)다.

## 자리와 우선순위

앱은 보고 있는 종목을 `SeatWants`(`web/src/feed/seats.ts`)로 엔진에 `want_symbols`로 보낸다.

- **직결 우선순위(키 사용자)**: `호가 → 체결 → 분봉 → 그 밖의 창 → 관심종목` 순으로 고유 종목당 자리를 1개만 센다. 화면별 고정 몫은 두지 않는다. 50ms 묶음으로 보내고 같은 목록은 다시 보내지 않으며 1000종목에서 자른다. 직결 자리는 쓸 수 있는 키마다 198개(`198 × 쓸 수 있는 키 수`)이고, 모자라면 뒤 종목이 밀려나 허브로 간다. 작업 영역에 있는 창의 종목은 탭 뒤에 있거나 다른 화면에 가 있거나 브라우저 탭을 가려도 창 순위를 지킨다(`web/src/features/workspace/workspaceSeats.ts`, `want_symbols.windows`). 닫은 창의 종목과 화면 밖으로 나간 관심종목 줄은 시간이 지나도 자리를 내놓지 않고 보이는 종목 뒤에 붙잡아 둔다(`want_symbols.held`). 자리가 모자라면 닫은 창의 종목, 화면 밖 관심종목 줄, 보이는 관심종목 줄, 창 종목 순으로 내놓고, 붙잡아 둔 종목끼리는 안 본 지 오래된 것부터 내놓는다. 붙잡아 둔 동안에도 엔진 피드가 시세를 계속 받아, 다시 열면 허브를 거치지 않고 직결에서 바로 이어진다. 붙잡아 둔 종목은 넘친 종목으로 세지 않는다. 늦게 연 탭에는 엔진 서비스가 지금까지 모은 자리 상태를 다시 알려 준다.
- **히트맵은 직결 자리를 쓰지 않는다**: 키 사용자도 히트맵(`tier: "heatmap"`)은 `publicWatchRoute`(`web/src/feed/quotes.ts`)에서 직결 대신 허브 `quote` 채널로 직접 구독해 최대 200종목까지 받는다.
- **허브 200종목 몫(키 없는 사용자)**: `FeedHub`(`web/src/feed/hub.ts`)가 열린 모든 탭의 고유 주식 종목을 `창(호가 → 분봉 → 체결 → 프로그램·거래원·시간외) → 관심종목 → 히트맵` 순으로 정렬해 200종목까지만 허브에 구독한다. 200종목을 넘는 종목은 허브 서버 한도에 닿기 전에 워커가 먼저 자르고 `subscription_limit`을 보낸다. 지수(`index`)·VI(`vi`)·고래(`whales`)는 200종목 몫에 넣지 않는다.
- **스크롤 시 같은 소켓에서 구독 교체**: 관심종목(`watchLease.ts`)은 뷰포트에 보이는 칸의 보이는 행만 lease한다. 스크롤하면 기존 WebSocket을 끊지 않고 같은 소켓에서 새 행을 등록한다. 벗어난 행은 허브에서는 바로 해제하고, 직결에서는 자리가 모자랄 때만 해제한다. 관심종목은 처음 열 때 `/api/quotes`로 초기값을 채워 두어 스크롤로 드러난 행이 초기값을 바로 보여 준다.
- **스크리너 결과**: 실시간 시세를 구독하지 않는다(직결·허브 모두). 현재가·등락률·거래대금은 검색 결과 값만 보이고, 다시 검색하거나 실시간 검색이 새 결과를 줄 때만 바뀐다.
- **키 사용자 관심종목 상한**: 공개 모드에서 직결 키를 쓸 수 있으면 관심종목 전체 상한을 `150 × 쓸 수 있는 키 수`로 두어(`useWatchlistSymbolCap`) 키마다 48자리를 창 몫으로 남긴다. 키를 끄거나 지워 쓸 수 있는 키 수가 줄어도 이미 들어 있는 종목은 지우지 않고 유지하며, 한도 초과 안내를 보이고 새 종목 추가만 막는다.

## 전환 규칙

- 직결에서 허브로(내려감)는 바로 한다. 화면은 마지막 값을 지킨다.
- 허브에서 직결로(올라감)는 직결이 5초(`UPGRADE_HYSTERESIS_MS`) 이어진 뒤에 한다. 오르내림 떨림을 막는다.
- 원천을 바꾸는 동안 새 원천의 첫 프레임을 받을 때까지 옛 원천을 최대 2초(`HANDOVER_MAX_MS`) 붙들어 빈틈을 줄인다. 옛 원천이 이미 끊겼으면 새 원천의 구독 확인이 오는 대로 넘어간다.
- 체결(`trades`)과 프로그램(`program`)은 창의 구독마다 화면에 보낸 최근 500줄을 기억해 두고(`web/src/feed/appendLog.ts`), 새 원천의 줄과 맞춰 빠진 줄만 잇고 겹친 줄은 버린다. 직결로 올라갈 때는 두 원천이 이어지는 줄을 찾을 때까지 허브를 붙든다. 맞는 줄이 없으면 끊김(`resync`)을 한 번 알리고 새 줄부터 잇는다.
- 원천을 바꾼 뒤 첫 봉이 마지막으로 보낸 봉과 다른 구간이면 `directBarRoute`가 `resync`를 보내 차트가 최신 봉을 한 번 다시 받는다. 원천이 비어 있던 사이의 봉은 이 조회가 채운다.
- 직결이 있으면 relayux의 "키 없음" 칩을 숨긴다. 직결이 쓸 수 있는 조건은 엔진이 `ready`이고, 풀이 돌고 있으며, 주인이 된 키 중 보기가 `ready`인 것이 하나 이상인 경우다. 풀 상태를 아직 모르면 도는 것으로 본다.

## 키 주인

키움 토큰은 키마다 하나만 산다. 그래서 엔진은 `claimFirst`로 시작하고, 앱이 키 주인 API에서 이긴 키만 `key_owner owned:true`로 풀어 준다. 풀기 전 키는 비활성으로 올라가 토큰을 받지 않는다. 한 브라우저에는 키 주인 조정기가 하나만 돈다(Web Lock `tikk-key-owner`).

- `POST /v1/key-owners/{claim,beat,release}`. 본문 필드는 camelCase다.
- claim 서명 입력은 `tikk-key-owner-claim-v1\n{broker}\n{hex}\nweb\n{holder}\n{takeover}\n{signedAtMs}`이고 `hex`는 키 지문 32바이트의 소문자 16진 64자다. 금고의 키 id(base64url 43자)와 다르다.
- 홀더는 `localStorage`의 `tikk.keyOwnerHolder`(16진 32자)다.
- 박동은 30초, 낡음은 90초다. `409 key_in_use`면 `owned:false`로 알리고 다른 곳에서 쓰는 중이라고 보고한다. `taken_over`는 뺏긴 것이고 `not_owner`는 다시 claim한다.
- `device_key_required`면 기기 키를 한 번 묶고 다시 claim한다.
- 놓기(release)는 키가 목록에서 사라질 때와 엔진이 못 쓸 때만 한다. 앱을 닫아도 놓지 않고 낡아서 풀리게 둔다.
- 금고 `ready`의 `status.brokers`는 게이트웨이에 연결된 증권사라서 엔진을 켜는 근거로 쓰지 않는다. 금고에 키가 있으면(`status.keys > 0`) 엔진 인사를 보낸다.
- 탭을 가려도 자리를 내놓지 않는다. 가린 탭은 `want_symbols.hidden`으로 알리고, 엔진 서비스는 보이는 탭의 창, 가린 탭의 창, 보이는 탭의 관심종목, 붙잡아 둔 종목(가린 탭의 관심종목 포함) 순으로 줄 세운다.
- 키움이 실시간 등록·해지를 거절해도 WebSocket을 닫지 않는다. 요청 한도 거절이면 1초 뒤 한 번 다시 보낸다. 그래도 거절되거나 다른 이유로 거절된 등록은 그 묶음의 종목만 허브로 보내고 60초 뒤 다시 등록한다. 거절된 해지는 해지된 것으로 친다. 인증 거절과 10초 무응답이면 WebSocket을 닫는다.
- 엔진이 10초 안에 `engine_ready`나 `engine_unavailable`을 주지 않으면 못 쓰는 것으로 보고 다시 시도하지 않는다.

## 진행 중 분봉

직결 체결로 1분봉을 만든다(`web/src/feed/direct/tradeMinutes.ts`).

- 과거 봉을 따로 받지 않고 체결만 쌓는다. `coveredFromMs`는 허브와 같이 첫 체결 시각에 1ms를 더한 값이고, 첫 부분 분봉도 내보낸다. 구간 앞부분은 차트 봉 경로가 그 주기의 봉으로 채운다([feed-hub.md](feed-hub.md)의 "차트 봉").
- 처음에는 `snapshot`, 이후는 바뀐 분만 `delta`로 보낸다.
- 같은 분에 늦게 온 체결은 고가·저가·거래량에는 반영하고 종가는 더 새 체결일 때만 바꾼다.
- 120분까지 들고 있는다.

## 시세 조회(REST)

키 주인이고 보기 상태가 `ready`인 키움 키가 하나 이상 있으면(`directKiwoomUsable`), 키움이 직접 주는 시세 REST 11종은 정문(`tikk-api`) 대신 직결 엔진으로 나간다([ADR 0090](adr/0090-key-users-query-kiwoom-market-rest-directly-with-front-door-fallback.md)).

- **경로표(`web/src/api/directMarketRoute.ts`)**: `classifyMarketRequest`가 `GET` 경로를 `direct`와 `front_door`로 가른다.
  - 직결 대상(오늘 자료): 분봉(`GET /api/bars`, `1m`~`60m`), 체결(`/trades`), 호가 스냅샷(`/order-book`), 현재가(`/day-summary`), 펀더멘털(`/fundamentals`), 프로그램 체결(`/program-trades`).
  - 직결 대상(과거 봉·수급·키움 테마): 365일 이내 `before`의 지난 분봉, 일·주·월·분기·연봉(`GET /api/bars`, 주식·지수), 외국인 보유(`/foreign-holdings`), 투자자 일별·순매수(`/investor-days`, `/investor-net-shares`), 키움 테마 목록·구성 종목(`/kiwoom-themes`, `/kiwoom-themes/:code`).
  - 정문 고정: 1년 넘은 분봉, `/api/bars/jump`, 지난 날 체결(`/trades/older`), 호가 복기, 거래원 이력, 미시 지표, 고래·VI·예상체결·장전 이력, 스크리너·백테스트, 재무, ETF, 순위, 시장 개요(장중 테마 포함), 전 종목 시세(`/api/quotes`), 종목 사전, 히트맵 바탕.
- **이음매와 폴백(`web/src/api/http.ts`, `web/src/feed/direct/marketClient.ts`)**: `startEnginePort`가 `DirectMarketClient`를 `installDirectMarketRoute`로 꽂는다. `http.ts`는 정문 `RetryHold`와 `fetch`보다 먼저 직결 조회를 시도한다. 직결이 성공하면 정문 호출은 0건이다. 직결 키가 없거나 잠김·IP 거절·연결 실패·시간 초과(25초)·`beyond_direct_range`·`unknown_symbol`(NXT 미지원 종목의 빈 `Venue::Nxt` 봉·호가·현재가·체결 응답 포함)이면 같은 요청을 정문 `fetch`로 넘겨 화면을 빈칸 없이 채운다. `AbortSignal` 중단은 `market_query_cancel`로 엔진 작업을 멈추고 폴백하지 않는다.
- **엔진 한도와 캐시(`crates/direct-engine/src/engine/market_rest/`)**: 워커의 `MarketQueryDesk`(`web/src/vault/engine/marketQueries.ts`)가 `market_query`·`market_query_cancel`을 엔진의 `QueryMarket`·`CancelMarketQuery`로 넘긴다. 엔진은 키별 `RateWindows`로 TR별 초당 5건(1,000ms + 50ms 창, ADR 0035)과 5단계 우선순위(`Order` > `Screen` > `ScreenBulk` > `Recovery` > `Background`, 화면 활성 10초 동안 2칸 예약)를 지킨다. 한 TR 창이 차도 다른 TR은 곧바로 보내고, 여러 키움 키에 라운드로빈 분산하며 연속조회(`cont-yn`·`next-key`)는 첫 쪽 키에 고정한다. `429`는 `유량=N`을 반영해 최대 2회 재시도한다. 봉 연속조회 커서는 최대 64시리즈까지 워커 메모리에 두고 KST 07:45에 비우며, 같은 시리즈의 동시 봉 조회는 시리즈별로 직렬화한다.

## 과거 자료 이음매

`web/src/feed/direct/pastBars.ts`의 `PastBars`가 진행 중 봉 씨앗(차트와 같은 주기, `limit:1`)을 받는 유일한 길이다. `serverPastBars`는 `fetchBarsPage`를 감싸 차트가 방금 받은 같은 주기의 봉(1분봉 3초, 그 밖 10초 안)을 씨앗으로 다시 쓴다. 1분봉은 쓸 것이 없으면 `MINUTE_SEED_DEFER_MS = 1000` 동안 본 차트 조회를 기다린다. 직결 키움 키가 준비돼 있으면 `fetchBarsPage`가 `http.ts`의 `DirectMarketClient`를 거쳐 직결 엔진으로 나가고, 안 되면 정문 `/api/bars`로 폴백한다. 라우터는 `PastBars` 밖의 사정을 모른다.

## 주문 길

`tikk-direct`가 켜져 있으면 모든 조회·주문이 금고 엔진으로 간다.

| 계좌 | 조회·주문 길 |
| --- | --- |
| `placement.web=direct`(키움) | 엔진이 `ready`면 금고 엔진(`EngineCaller`가 엔진 포트의 `query`·`order` 요청으로 바꾼다). 아니면 `not_connected` |
| `placement.web=app_only`(한투) — 브라우저 | 막힘(`unsupported`). 호가는 보이고 주문 단추는 잠기며 띠에 "이 계좌는 데스크톱 앱에서 주문할 수 있습니다"가 뜬다 |
| `placement.web=app_only`(한투) — 데스크톱 앱(한투 다리 준비) | 금고 엔진이 껍데기 한투 다리를 지나 직결한다(`place: "app"`, `origin: "app"`). 잠금 띠·웹 안내창 없이 조회·주문이 열리고, 다리가 없으면 `unsupported`로 남는다 |
| `lease`·`bars`·`detach` | `unsupported` |

- 실행 환경별 주문 가능 판정은 `web/src/shell/index.ts`의 `isBrokerAppOnlyHere`·`isBrokerDirectHere` 한 곳으로 모은다(브라우저는 `placement.web`, 데스크톱 앱은 `placement.app` 기준).
- `web/src/orders/transport.ts`의 `DirectCaller`가 `OrderCaller` 자리를 대신한다. 주문 로직(`DirectOrders`)은 그대로 쓰고, 멱등 키는 `commandId`다.
- 계좌 목록은 기다리지 않고 바로 답한다. 엔진 행(직결 가능한 키: 키움은 `key_account`로 배우고, 앱의 한투 등 저장 계좌번호가 있는 키는 워커가 `key_account`로 즉시 전파) 뒤에 앱 전용 행(`appOnlyRows`)을 이어 붙인다. 브라우저에서 앱 전용 행은 포트폴리오 표시용이고 주문 대상이 아니다. 주문 스위치는 없고 연결된 계좌는 늘 주문할 수 있다([ADR 0088](adr/0088-registered-accounts-are-always-orderable-and-the-order-switch-is-removed.md)). 데스크톱 앱에서는 한투 키만 있어도 `hasDirectAccount`가 참이 되어 `KeyGate`가 열리고 `SunsetNotice`는 뜨지 않는다.
- 키 보유 스토어(`stores/keyPresence.ts`)의 키 `account`는 쓸 수 있는 키에서만 나온다. 키가 쓰지 않음·다른 곳 사용(`elsewhere`·`taken_over`, 보기 `in_use_elsewhere`)이면 배운 계좌를 키 목록에서 가리고, 다시 쓸 수 있게 되면 새 사건 없이 돌려놓는다. 토큰 거절·끊김(`token_rejected`·`token_lost`)은 가리지 않는다. 가려진 동안은 계좌 서명이 바뀌어 주문 계좌 목록을 다시 읽고 키 연결 게이트가 닫혀 주문창의 조회 폴링이 멈춘다. 토큰 거절·끊김으로 막힌 키만 가진 계좌는 목록에 남지만 주문 접근이 "연결되지 않아 주문할 수 없습니다"로 닫혀 주문창의 조회 폴링이 멈춘다.
- 기간 체결(`fills_range`)은 지난 날도 준다. 호출기(`EngineCaller`)와 주문 어댑터(`DirectOrders.executionHistory`)는 받은 구간을 나누지 않고 한 번 묻는다. 구간을 나누는 곳은 일지의 `web/src/journal/publicHistory.ts` 흐름 하나이고, 증권사별 조각 계획은 `historyPlan.ts`, 첫 제공일 탐색은 `servedBoundary.ts`, 확정일 저장은 `historyLedger.ts`가 맡는다. 키움은 `kt00007`이 하루(`ord_dt`)만 받으므로 일지가 평일마다 한 번씩 최신 날부터 묻고 주말은 묻지 않는다. 지난 날의 체결 시각은 그 날짜를 기준일로 만든다. 휴장(`571489`)은 빈 날이고, 이력 한도(`500001`, 지난 날)는 엔진이 응답의 `unserved`에 `refused_day`(YYYYMMDD, 거절한 날 — 첫 제공일은 이보다 뒤라는 것만 안다)를 적는다. 한투는 구간 하나(`TTTC0081R`, 연속 조회)이고 오늘에서 89일 앞까지만 주며 그보다 앞은 `unserved`의 `served_from`(YYYYMMDD, 실제 첫 제공일)이다.
- 지난 날 조회는 낮은 우선순위다. 엔진은 요청 한도 창에서 두 칸(`HISTORY_SPARE_SLOTS`)을 남기고 보내므로 주문과 결과 대조(`Recovery`)가 이력 조회 뒤에 밀리지 않는다. 탭의 조회 대기는 60초(`HISTORY_WAIT_MS`)다.
- 못 받는 지난 날은 `PastCoverage`(`full` 또는 `cut`과 첫 제공일) 하나로 판정한다. `served_from`은 그 날을 그대로 경계로 쓰고, `refused_day`는 거절한 날 바로 뒤가 받은 날인지 모르면 일지가 그 사이를 이분 탐색해 실제 첫 제공일을 찾고(받은 날에서 거슬러 평일 400일 안에서 최대 9번, 20일 한도와 따로이며 한 번마다 낮은 우선순위로 쉬어 간다), 같은 날 안에서는 계좌마다 기억해 다시 찾지 않는다. 평일 400일 안이 모두 받은 날이면 첫 제공일을 지어내지 않고 거절한 날의 다음 날을 경계로 쓴다. 계좌를 고르지 않은 조회는 기본 계좌를 먼저 정한 뒤 그 계좌의 방식으로 묻는다. 그 날보다 앞은 빈 날로 저장하지 않고 화면 위에 "YYYY.MM.DD보다 앞선 체결은 받을 수 없습니다"를 보인다(`PastUnavailableNotice`). 조회 자체가 `unsupported`인 계좌에는 오류 대신 "이 계좌의 체결 내역은 오늘 것만 볼 수 있습니다"와 [오늘로 돌아가기] 단추를 보인다(`TodayOnlyNotice`).
- 브라우저에서 앱 전용 증권사(한투) 계좌는 `DirectCaller`가 모든 조회에 `unsupported`로 답하므로 웹 일지에서 그 계좌의 체결은 볼 수 없다. 89일 이내 기간 조회는 데스크톱 앱(한투 다리)에서만 된다.
- `resolve_order`는 `unsupported`다. 사용자 확정은 엔진·워커를 거치지 않고 탭이 서버에 직접 보낸다.
- 감사 기록: 금고 워커의 주문 데스크(`vault/engine/orderDesk.ts`)가 감사 경계(`orderAudit.ts`의 `HttpOrderAudit`)로 쿠키와 함께 `api`의 `POST /v1/orders/intent?ledger=1`, `POST /v1/orders/send-started`, `POST /v1/orders/result?ledger=1`, `GET /v1/orders/ledger`를 직접 부른다. 대기 시간은 `orderBudget.ts` 한 곳에 있다: 의도 4초(재시도 없음), 전송 마감 5초, 보냄 시작 표시 2초, 결과·장부 8초, 탭 주문 대기 30초. 같은 순간에 모인 의도(0ms)와 결과(25ms)는 `orderBatch.ts`가 `POST /v1/orders/intents?ledger=1`, `POST /v1/orders/results?ledger=1` 한 번(최대 20건)으로 보내고, 한 건뿐이면 위 한 건 경로를 쓴다. 사용자 확정 결과는 묶지 않으며, 의도를 보낼 때 모으고 있던 결과가 있으면 먼저 보낸다. 묶음 호출이 닿지 않으면 그 묶음의 주문은 모두 보내지 않는다. 주문은 의도 기록이 `recorded`로 끝난 같은 틱에 응답의 장부 스냅샷으로 엔진 보류를 맞추고(`sync_orders`) 엔진에 넘긴다.
- 보냄 시작 표시: 엔진은 `Place` 주문 TR 호출에만 `orderKey`를 싣는다(정정·취소·조회에는 없다). 실행기(`host.ts`)는 그 호출을 fetch하기 전에 데스크의 `markSendStarted(key)`를 기다리고, 데스크는 `POST /v1/orders/send-started`(`{idempotencyKey}`, 서명 없음)가 204로 확정돼야 보내도 된다고 답한다. 409 `order_intent_closed`·404·연결 실패·시간 초과, 표시 사이의 잠금·워커 dispose, 다시 보낼 수 있는 마지막 시각(전송 마감 + 다시 보냄 대기 상한) 넘김이면 보내지 않고 엔진에는 연결 실패로 답한다. 엔진은 그 키를 보내지 않은 주문으로 잊고, 데스크는 탭에 "보내지 않음" 문구와 `not_connected`로 답하며 `Refused{not_connected}`를 보고한다. 주문번호가 붙은 결과는 이 규칙으로 가리지 않는다. 요청 한도 뒤 다시 보냄은 같은 키의 표시를 한 번 더 부른다(서버는 처음 표시에만 버전을 올린다). 표시 확정 전에 잠기면 결과 모름이 아니라 보내지 않음으로 답한다. 정정·취소는 표시 대상이 아니라서 엔진에 넘긴 뒤 잠기면 키움으로 나갔는지 알 수 없으므로 결과 모름(`unknown`)으로 답하고, 정정·취소의 결과 모름 규칙대로 미체결을 다시 불러온다. 잠그면 워커가 엔진의 키를 빼므로, 그때 미체결 조회나 요청 한도 대기열에 있던 정정·취소는 TR을 새로 보내지 않고 연결 실패로 끝난다. 이미 fetch를 시작한 TR만 그대로 키움에 닿을 수 있다. 키가 빠지거나 꺼지거나 막히거나 IP 거절로 멈추기 전에 보낸 요청에 인증 거절(8005·8050 등)이 늦게 와도 그 요청만 거절로 끝내고, 다시 연결한 키는 막지 않는다. 키움이 분류에 없는 코드로 답한 새 주문은 결과 모름이 아니라 거절로 보고해 울타리를 만들지 않는다. 의도를 기록하지 못하면 보내지 않고 "주문을 보내지 않았습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요."로 답하며 뒤에서 `Refused{not_connected}`를 보고한다. 결과 보고는 메모리 대기열(`orderReporter.ts`) 한 곳에서 키와 결과 JSON 문자열로 한 번만 보내고 5초부터 60초까지 늘려 가며 다시 보낸다. 새 의도는 앞 보고를 기다리지 않는다. 같은 계좌에 다시 보낼 차례를 기다리는 보고가 있으면 새 주문 때 바로 함께 보낸다. 워커는 주문에 관해 디스크에 아무것도 쓰지 않으며 옛 주문 저널은 열 때 지운다. 옛 주문 스위치 저장값도 열 때 지운다.
- 증권사가 주문 불가 종목으로 거절하면 엔진이 중립 문구를 `engine_order_result.text`로 준다. 앱은 그 문구만 거절된 주문 기록에 남기고 원문·번호는 화면에 올리지 않는다.
- 주문창 열림: 엔진이 아는 직결 계좌가 있으면 키 연결 게이트가 열린다.
- 계좌 사건(`account`)은 금고가 앱에 넘기고 주문창은 기다리지 않고 잔고·미체결을 다시 읽는다.
- 계좌 사건 상세: 키움 실시간 알림은 선택 필드를 함께 싣는다. 값은 증분이 아니라 알림 시점의 절대값이다. 주문체결(`00`)은 `order{orderNo(9203), originalOrderNo(904, 0000000이면 없음), symbol(9001), side(907), price(901·906), quantity(900), remainingQuantity(902), state, fillPrice?(914), fillNo?(909), credit}`이고, `credit`은 주문구분(`905`)에 `"신용"`이 들었거나 신용구분(`922`)이 `"0"`·`"00"`이 아닐 때 참이다. `fillPrice`·`fillNo`는 `state`가 `filled`인 알림에만 싣는 그 체결 한 건의 가격과 번호다. 둘은 따로 빠지며, 그 체결의 수량은 `order_changed`의 `filledQuantity`(915), 누적 체결량은 `quantity - remainingQuantity`다. 체결 중복은 `orderNo`와 `fillNo`로 가른다. `state`는 주문상태(913)와 주문구분(905)으로 정한다. 값은 `accepted`(접수), `filled`(체결), `change_requested`(정정·취소 주문의 접수, 원주문은 아직 그대로), `cancelled`(취소, 또는 `originalOrderNo`가 있는 취소 주문의 확인), `amended`(정정 주문의 확인으로 `originalOrderNo`가 `orderNo`로 바뀜), `rejected`(거부)다. 잔고(`04`)는 현금 행과 신용 행을 모두 `holding{symbol(9001), quantity(930), sellableQuantity(933), averagePrice(931), credit, loanDate?}`로 싣는다. `credit`은 신용구분(`917`)이 비었거나 `"0"`·`"00"`이면 거짓이고 그 밖에는 참이며, `credit`이 참일 때 대출일(`916`, 8자리 `YYYYMMDD`)을 `loanDate`에 담는다. 필수 필드가 하나라도 비었거나 읽히지 않으면 상세를 싣지 않는다. 한투 알림과 정정·취소 결과 모름이 내는 사건에는 상세가 없다.
- 신용 조회·주문: `CreditBuyingPower` 조회는 키움 `kt00012` 성공 뒤 `kt20017`, 한투 `TTTC8909R`로 수행한다. 조회가 거절되거나 종목이 신용 불가면 `AccountQueryResult.text`나 `CreditBuyingPower.reason`으로 사유를 전달한다. 조회가 거절되면 신용 카드만 비활성화하고, 키움의 신용계좌 전용 거절(503721)이면 화면이 주기 조회를 멈춘다. 종목이 신용 불가면 신용 매수를 막는다. 어느 쪽이든 현금 조회와 현금 주문에는 영향을 주지 않는다. 신용 매도는 잔고(`kt00018`·`TTTC8434R`)의 대출일별 신용 매도 가능 수량을 읽어 단일(`33`/`25`), 키움 융자합(`99`/`99991231`, 계좌 전체 신용 행 5건 이하이며 명확한 업무 거절일 때만 오래된 대출일 순 분할 전환), 오래된 대출일 순 분할(`33`/`25`)로 처리한다. 분할 매도에서 일부만 접수되고 나머지가 거절되거나 중단되면 `OrderRefusal`에 접수·거절 수량을 실어 알린다. 응답 없음·시간 초과·읽을 수 없는 응답·일시·상위·프로토콜 오류처럼 결과를 알 수 없는 주문은 다른 방식이나 남은 구간으로 다시 보내지 않고 `OrderUnresolved`로 넘긴다([ADR 0093](adr/0093-order-window-supports-cash-and-credit-orders-with-automatic-margin.md)).
- 원주문 선반: 정정·취소에 필요한 원주문의 거래소 길, 남은 수량, 신용 구분(`credit`)은 엔진이 직접 읽은 답뿐 아니라 탭의 미체결 조회 답으로도 5초(`ORIGIN_REUSE_MS`) 동안 채운다. 키움 정정·취소는 `credit`에 따라 `kt10008`·`kt10009` 또는 `kt10002`·`kt10003`으로 보내며 거절 뒤 반대 API로 재시도하지 않는다. 한투는 현금·신용 모두 `TTTC0013U`를 보낸다. 알림 소켓이 살아 있을 때만 채운다. 조회가 나가 있는 동안 알림이 온 주문, 조회를 보낼 때 아직 답을 못 받은 정정·취소의 원주문, 조회 중에 보낸 정정·취소의 원주문은 빼고, 주문번호를 알 수 없는 알림이나 소켓 끊김이 있었으면 그 답으로는 채우지 않는다.
- 거두기(`withdraw_order{key}`): 요청 한도 대기 줄에서 아직 한 번도 증권사로 나가지 않은 주문을 빼고 `not_sent`로 끝낸다. 이미 나간 주문, 요청 한도 거절 뒤 다시 보내려고 기다리는 주문, 첫 구간이 이미 진행된 분할 신용 매도, 원주문 조회를 기다리는 정정·취소, 모르는 키에는 아무 일도 하지 않는다.
- 거두기 중계: 탭은 `withdraw(idempotencyKey)`로 주문과 같은 포트에 `order_withdraw{key}`를 보낸다. 워커가 의도를 기록하는 중이면 기록이 끝난 뒤 엔진에 넘기지 않고 `refused not_connected`로 닫으며, 이미 엔진에 넘겼으면 위 `withdraw_order`를 보낸다. 거둔 주문의 답은 `not_connected` 오류이고, 워커에 없는 키는 아무 일도 하지 않는다. 계좌 사건 상세는 `EngineCaller.watch`와 `useAccountUpdates`의 콜백 인자(`AccountUpdate`)로 탭에 넘긴다. 서버 경유 계좌의 콜백에는 인자가 없다.

### 결과 모름 주문

결과 모름으로 열려 있을 수 있는 것은 새 매수·매도(Place)뿐이다. 정정·취소의 결과 모름은 의도 행을 닫고 미체결을 다시 불러와 한 번만 알린다("정정·취소 결과를 확인하지 못했습니다. 미체결 목록을 다시 불러왔습니다."). 미해결 목록에는 넣지 않고 뒤따르는 새 주문도 막지 않는다.

- 엔진: 결과를 모르는 새 주문을 `OrderUnresolved`로 알리고 미체결·당일 체결을 조회해 `OrderResolved{by: probe|fill_notice}`를 낸다. 날이 바뀐 주문, 조회가 3번 읽히지 않은 주문, 후보가 둘 이상인 주문은 `OrderManual{key}`를 키마다 한 번 내고 사용자 해소를 기다린다. 같은 계좌·종목·방향·수량의 다른 새 주문이 아직 증권사 답을 기다리는 동안에는 판정하지 않고 3초 뒤 다시 조회한다. 그 주문의 번호를 결과 모름 주문에 붙이지 않기 위해서다. 엔진 보류는 서버 스냅샷으로만 생긴다: 워커가 `sync_orders{orders, claimed, announce?}`로 web 출처 열린 `Place` 가운데 진짜 결과 모름이거나 엔진이 이미 쥔 행의 집합(행마다 `sendStarted`)을 보내면 없는 것은 되살리고 목록에 없는 보류는 풀며, 워커가 보내는 중인 키는 목록에서 빠져 건드리지 않는다. 응답 마감 전의 진행 중 행(다른 탭·기기의 주문, 죽은 워커가 남긴 주문)은 되살리지 않고, 마감 시각에 워커가 장부를 다시 읽지 않고도 맞춘다. 의도 응답 전에 잠긴 키도 응답이 올 때까지 빠지지만, 그 전부터 장부에 열려 있던 키는 빼지 않아 수동으로 넘긴 단계가 남는다. 장부를 새로 읽어 맞출 때는 `announce`를 실어 이미 보류 중인 키의 단계(`OrderUnresolved`·`OrderManual`)를 다시 알리므로, 잠갔다 다시 연 데스크도 보기를 되찾는다. 보냄 시작 표시가 없는 행(`sendStarted: false`)은 되살릴 때 바로 `OrderManual`로 두어 울타리와 수동 확정 단추만 남기고, 미체결 조회·체결 통보·`claimed` 대조 어느 것으로도 번호를 붙이지 않는다. 같은 종목·수량·가격의 다른 HTS 주문이 있어도 마찬가지다. 같은 키가 뒤에 표시와 함께 다시 오면 보통의 조회로 넘긴다(날이 바뀌었으면 수동). 엔진이 스스로 수동으로 넘긴 주문은 표시가 와도 조회로 되돌리지 않는다. 엔진이 보내기 전에 거절한 주문(연결 없음·모르는 계좌·인증 막힘·업무 거절·지원하지 않음·결과 모르는 주문 울타리)도 보내지 않은 키로 기억해 뒤의 `sync_orders`가 표시와 함께 실어도 되살리지 않는다. 같은 키로 이미 보냈거나 진행 중인 주문이 있어 거절한 경우(`IdempotencyConflict`)는 그 주문의 조회를 막지 않도록 기억하지 않는다. `sync_orders`의 `claimed`는 워커가 받아들인 장부 스냅샷(의도·결과·거절 응답과 장부 조회 모두 `{version, open, claimed}`)의 것을 그대로 쓴다. 버전이 낮아 버린 스냅샷의 `claimed`는 쓰지 않는다. 같은 버전은 같은 상태라 갈아 끼워도 된다. 다시 열 때의 장부 읽기가 더 새 스냅샷에 밀려 버려져도 `announce`는 남겨 다음 `sync_orders`에 싣는다. 탭은 열린 행이 없어도 버전이 오르면 최근 10분 안에 주문번호 없는 확정(`resolved`, 서버가 번호 있는 결과로 바꿀 수 있는 유일한 결과)으로 닫힌 줄의 결과를 다시 묻는다. 결과 키를 실은 읽기가 실패하면 열린 줄이 없어도 장부 조회 주기 뒤 다시 묻고, 예약한 재조회는 그 사이의 다른 장부 알림에 밀리지 않는다. 장부 조회의 결과 키가 32개를 넘으면 32개씩 나눠 묻고 합친다. 조각들의 버전이 모두 같을 때만 합치고, 어긋나면 전체를 다시 묻는다. 세 번 다 어긋나면 이번 읽기를 건너뛰고, 탭은 장부 조회 주기 뒤 다시 묻는다.
- 진실은 서버 장부 하나다(ADR 0083). 워커 데스크는 장부 캐시(`orderLedger.ts`)에 버전이 같거나 높은 스냅샷만 받아 통째로 갈고, 받은 스냅샷을 모든 탭 포트에 `order_ledger`로 그대로 넘기며, 엔진 사건은 보기(`order_view`: `probing`·`manual`은 엔진의 지금 단계를 그대로 따라 오가고 — 늦게 온 보냄 시작 표시로 `manual`이 `probing`이 된다 — `decided`·`accepted`는 앞으로만)로만 넘긴다. 409 `unknown_pending`은 응답에 실린 스냅샷을 적용할 뿐 따로 되살리기 조회를 하지 않는다. 잠갔다 다시 열면 ready는 장부 읽기를 기다리지 않고, 읽은 장부가 오면 그때 엔진을 맞춘다. 다른 기기의 변화는 키 보유 박동 응답의 `orderVersion`이 캐시보다 높을 때만 읽는다. 이 브라우저가 키를 하나도 쥐지 못했고 다른 곳이 쥔 키가 있으면(`key_in_use`·`taken_over`) 박동이 없으므로 같은 30초 주기로 장부를 한 번 읽는다. 결과 보고가 서버에 닫히면(`recorded`·`conflict`) 데스크는 서버에 적힌 결과를 `order_closed{key, result}`로 모든 탭에 알리고, 탭은 결과를 기억하고, 화면에 줄이 그려졌던 주문만 확정 줄로 바꾼다. 1.5초 안에 끝난 정상 접수·거절은 줄 없이 상태 줄 한 줄·소리·호가 칸의 내 주문 표시로만 알린다. 보고 키가 이미 지워졌으면(404) 알리지 않는다.
- 탭 캐시(`orders/order/unresolved.ts`)와 감시(`orders/unresolvedWatch.ts`): 줄은 캐시의 열린 `Place`에서만 나오고, 열린 지 1.5초가 안 된 행은 그리지 않는다. 단계는 서버 행과 엔진 보기로 계산한다: 엔진 보기 `manual`은 수동, `accepted`는 "기록 중", 다른 기기·옛 게이트웨이 출처는 엔진 밖 주문, 엔진이 내려가 있으면 웹 주문도 수동이다. 그려진 줄이 스냅샷에서 빠지면 `GET /v1/orders/ledger?results=…`로 서버가 채택한 결과를 물어 30초 확정 줄로 바꾼다. 장부는 열린 줄이 그려져 있는 동안만 5초마다, 그 밖에는 워커 사건·엔진 준비·화면 다시 보임·박동 버전·결과를 못 받은 주문 때만 읽는다. 지연 계산은 서버 시각이 아니라 로컬 시계(`Date.now`)로 한다.
- 울타리: 엔진 길 계좌는 **진짜 결과 모름**만 새 주문을 `unknown_pending`으로 앱에서 막는다. 캐시의 그 계좌 열린 `Place`가 `unknownReported`이거나, 응답 마감(연 때부터 22.15초. 서버가 내린 남은 시간을 받은 PC 시각에 더해 잰다)이 지났거나, 엔진 보기가 `probing`·`manual`인 경우다. 진행 중인 주문과 기록 중인 접수는 막지 않는다. 막힌 계좌는 서버 스냅샷에서 행이 닫혀야 풀린다. 엔진 자체의 보류도 그대로라, 앞 주문이 방금 결과 모름이 되면 뒤 주문은 엔진이 보내지 않고 `unknown_pending`으로 답한다. 키움 초당 한도는 바뀌지 않는다. 정정·취소는 계좌 길에 상관없이 통과한다. 엔진 길 계좌의 "조회로 확인"은 줄을 해제하지 않고 미체결만 다시 읽는다.
- 화면: 호가 영역 아래쪽에 겹치는 층으로 결과 모름 줄(`UnresolvedOrders`)을 둔다. 층은 호가 영역 높이의 60%까지이고 넘으면 안에서 스크롤하며, 호가창의 배치는 밀지 않는다. 시세가 끊겨 호가가 흐려져도 이 층은 흐려지지 않는다. 확인 중은 돌아가는 표시, 기록 중은 "주문은 접수되었습니다. 기록을 마치는 중입니다.", 수동은 "결과를 확인하지 못했습니다. 미체결·체결 내역을 보고 정해 주세요"와 [주문됨으로 확정]·[주문 안 됨으로 확정]이다. 주문됨은 그 계좌 오늘 미체결·체결 가운데 같은 종목·방향 후보를 골라 확정하고, 후보가 없으면 주문번호(숫자)를 직접 넣는다. 주문 안 됨은 2초 안에 한 번 더 눌러야 나간다. 엔진 밖 주문은 "다른 기기에서 낸 주문입니다. 증권사 앱에서 접수 여부를 확인한 뒤 눌러 주세요."와 [확인했어요] 단추를 보인다. 확정은 어느 길이든 탭이 누른 순간 `signResolution`으로 서명한 `Resolved{by: user}`를 `/v1/orders/result?ledger=1`로 한 번 보내고(`confirmByUser`: 낡은 서명이면 한 번 다시 서명, 기기 키 미결합이면 한 번 결합), 응답의 결과로 확정 줄을 그리고 스냅샷으로 캐시를 간 뒤 워커에 버전 숫자만 알린다. 서버가 주문번호 있는 결과를 이미 채택했으면 그 결과를 그린다. 다른 기기 주문의 [확인했어요]는 "주문되지 않음"이 아니라 "확인함"으로 그린다. 기록하지 못하면 "확정을 기록하지 못했습니다. 잠시 뒤 다시 눌러 주세요."를 보이고 줄과 울타리를 그대로 둔다.
- 문구에는 증권사 이름·코드·원문·"점검"·"장애"·"게이트웨이" 표현이 없으며 금지어 목록은 `web/src/lib/publicCopy.ts` 한 곳에서 가져온다.

## 화면

모두 meta `tikk-direct`가 켜졌을 때만 보인다. 새 문구는 증권사 이름·코드(8005·8050·1904 등)·원문·"점검"·"장애" 표현을 쓰지 않는다(`vault-client/directFeedCopy.ts`의 문구 목록을 시험이 검사한다). 예외는 키 목록의 별칭과 증권사 표시 줄이다.

- 키 주인 대화(`KeyOwnerDialog`): 키의 `owner`가 `elsewhere`·`taken_over`로 바뀐 순간 키 id마다 세션에서 한 번만 묻는다. 세 선택을 결과와 함께 라디오로 보이고 고른 선택에 초점을 둔 뒤 아래 단추 하나로 실행한다. "여기로 가져오기"는 `takeover`(`takeover:true`로 서명한 claim, 200이면 금고에 `key_owner`, 엔진에 `retry_key`), "이 기기에서는 쓰지 않기"는 `keepOff`(`set_key_disabled` 뒤 release), "지금은 그대로 두기"와 닫기는 아무것도 하지 않는다. 같은 계정이면 자리(앱·다른 브라우저)와 시각을 쓰고 다른 계정이면 자리를 쓰지 않는다. 락(`tikk-key-owner`)이 없는 탭의 요청은 `BroadcastChannel`로 쥔 탭에 넘긴다. 이 대화와 앱 전용 계좌 안내(`SunsetNotice`)는 홈(`/home`)·수집 현황판(`/collector`)과 처음 설정 마법사가 열린 동안에는 띄우지 않는다. 안내는 계좌번호 없이 저장한 앱 전용 키도 별칭으로 보인다.
- 쓰지 않기: 금고가 기기 설정으로 저장하고(`engineDisabledKeys`) 키 목록 항목에 `disabled`로 실어 앱에 알린다. 쓰지 않는 키는 claim하지 않는다.
- 직결 키 목록(`DirectKeysPanel`, 시스템 설정 증권사 · 계좌 메뉴): 맨 위에 쓸 수 있는 실시간 자리 수(`usableDirectKeyCount` × 198)를 보이고, 계좌마다 이름에서 증권사나 tikk 중계까지 선을 긋는다. 직접 연결되면 실선과 "키움 직접", 아니면 점선과 "tikk 중계"이고 이유(쓰지 않음, IP 등록 필요, 다른 곳에서 쓰는 중, 키 확인 필요, 다시 연결 필요, 연결 중)를 함께 쓴다. 연결 중을 뺀 이유는 누르면 해결로 이어진다. 다시 연결 필요는 `retry_key`를 보낸다(자동 재발급은 없다). 스위치 "이 기기에서 쓰기"로 쓰지 않기를 켜고 끈다.
- 이 PC의 IP(`IpDetail`, 시스템 설정 창 안 상세): [IP 확인]은 엔진 포트로 금고 `public_ip`를 물어 IP를 크게 보이고 복사할 수 있게 한다. 엔진 풀이 `ip_registration_needed`이면 안내(`DirectIpCard`)와 [다시 연결]이 함께 나오고, [다시 연결]은 엔진에 `reconnect`를 한 번 보낸다. 상태 줄에는 같은 때 안내 칩이 뜨고 누르면 이 상세가 열린다. 마법사는 `DirectIpSection`을 쓴다. 그동안 실시간은 라우터가 허브로 넘긴다.
- 자리 칩(`DirectSeatChip`): 상태 줄에 "실시간 · 계좌 N개 · 198×N". 누르면 자리 사용 수와 넘친 종목 수를 보이고, 넘침이면 경고 점과 "실시간은 198×N종목까지입니다. 같은 증권사 키를 더하면 늘어납니다"를 보인다.

## 알려진 한계

- KRX·NXT 호가는 통합 10단 안에서 그 거래소의 잔량이 있는 단만 보인다. 남은 단이 양쪽 모두 3개 이하이면 화면이 단일가 호가로 그린다.
- 시간외 잔량은 호가 구독의 거래소와 관계없이 통합 스트림 하나이고, 통합·KRX 보기에서 호가와 같은 길(직결 또는 허브)로 받는다. NXT 보기는 시간외를 구독하지 않는다. 시간외 스트림의 끊김·거절은 호가의 연결 상태를 바꾸지 않는다.
- 엔진 피드는 체결·프로그램 구독의 첫 스냅샷을 비워서 보낸다. 직결로 바뀐 시점 이전의 체결은 허브·REST가 채운다.
- 금고가 잠기면 키 목록이 비고 직결은 못 쓴다고 보며 허브로 간다.
- VI와 고래는 엔진이 싣지 않아 허브에서 받는다.
- 직결 모드의 키 마법사에는 증권사와 관계없이 게이트웨이 출구 IP 칸·문구가 없고 이 PC IP 칸만 있다. 앱 전용 증권사는 경로를 "데스크톱 앱 → 증권사"로 보인다.
- 지난 날 체결은 증권사가 주는 범위까지만 본다. 키움은 평일 하루에 호출 한 번이라 처음 보는 긴 기간은 나눠 받으며 시간이 걸리고, 한투는 데스크톱 앱에서 89일까지다.

## 시험

`web/e2e/direct-ux.spec.ts`는 앱이 쥔 키 가져오기, 이 기기에서 쓰지 않기와 되돌리기, 발급 막힘의 IP 상세와 다시 연결, 자리 넘침, 허브가 거절한 ETF의 직결 수신과 자리 수, 증권사 · 계좌 화면의 조작, meta 없을 때의 불변, 새 문구의 낱말 규칙을 본다.

`web/e2e/direct-orders.spec.ts`는 엔진 조회로 채운 계좌 목록·주문 가능 수량, 의도 감사가 증권사 주문보다 먼저 나가는 순서, 의도 409 시 주문 없음, 주문 불가 거절의 중립 문구, 응답 끊김(결과 모름)과 미체결 조회로의 확인, 계좌 소켓 통지에 따른 재조회를 본다. `web/e2e/order-lock.spec.ts`는 한투 계좌의 잠금 띠와 meta가 없을 때의 불변을 본다. `web/e2e/direct-unknown.spec.ts`는 응답 끊김의 확인 중 줄과 띠, 대조로 주문됨·주문되지 않음 자동 확정과 재전송 0, 후보 둘의 수동 확정과 서명 감사, 울타리 중 취소 통과와 새 주문 차단, 진행 중 주문 뒤의 새 주문 통과, 서버 목록에만 있는 주문의 줄, 문구 낱말 규칙을 본다.

`web/e2e/direct-feed.spec.ts`가 합성 키움과 합성 허브로 다음을 확인한다. 키 주인 성공 시 직결, 409면 허브, 자리 부족 종목의 허브 이동, 토큰 발급 거절 시 허브 이동과 마지막 값 유지, 직결 체결로 만든 1분봉, 다른 화면에 가거나 탭을 가렸다 돌아와도 유지되는 직결 등록과 소켓, 탭 뒤 창 종목의 등록, meta가 없을 때의 불변. 상위 200종목 칩이 직결에서 사라지는 것도 첫 시나리오에서 본다.

`web/e2e/direct-seat-priority.spec.ts`는 키 없는 사용자의 허브 200종목 몫에서 창·관심종목이 유지되고 히트맵부터 잘리는 동작, 스크리너 결과가 허브 구독과 직결 등록에 들어가지 않고 결과 줄에 not-realtime 배지가 없는 동작, 키 사용자와 키 없는 사용자의 관심종목 스크롤 시 소켓 재연결 없는 새 행 등록(키 없는 사용자는 벗어난 행 해제, 키 사용자는 자리가 남으면 유지)과 즉시 초기값 표시, 키 사용자의 `150 × 쓸 수 있는 키 수` 관심종목 상한과 키 감소 시 기존 종목 보존 및 추가 차단을 확인한다.

`web/e2e/direct-market-rest.spec.ts`는 합성 직결 키움 세션에서 오늘 6종 조회(분봉·체결·호가·현재가·펀더멘털·프로그램)와 과거 봉·투자자·외국인·키움 테마 조회가 정문 요청 0건으로 채워지는지, 직결 실패(502·연결 끊김·8050) 시 같은 요청이 정문으로 폴백해 화면이 빈칸 없이 채워지는지를 확인한다. 경로표 분류는 `web/src/api/directMarketRoute.test.ts`, 폴백과 `RetryHold` 격리는 `web/src/api/directMarketFallback.test.ts`, TR별 초당 5건 한도와 가짜 시계 검증은 `crates/direct-engine/tests/market_rest.rs`와 `web/src/vault/engine/marketRestCross.node.test.ts`가 맡는다.

`web/e2e/direct-full.spec.ts`는 `tikk-gw`가 있을 때와 없을 때 두 회차로 같은 일곱 장면을 돈다. 키 주인과 직결 호가, 직결 체결로 자라는 1분봉, 주문 왕복(의도 감사 → 주문 → 결과 감사, 정정, 취소)과 게이트웨이 주문 0건, 결과 모름의 자동 확정, IP 거절 카드와 다시 연결, 두 번째 탭의 토큰 1건, 화면 전체의 금지 낱말을 본다. 문구 낱말은 `web/src/features/direct-feed/directCopy.test.ts`가 한곳에서 검사한다. 일지는 `web/e2e/journal-public.spec.ts`와 `web/e2e/operator-parity.spec.ts`가 직결 경로의 지난 날 체결과 확정일 캐시를, `web/e2e/direct-journal.spec.ts`가 증권사가 주지 않는 날의 안내를 확인한다. 오늘 것도 못 주는 계좌의 안내는 `JournalPage.dom.test.tsx`가 맡는다.

`web/e2e/desktop-login.spec.ts`는 데스크톱 앱 로그인 넘겨주기(`begin_login` → `/v1/app-login/finish`)를, `web/e2e/desktop-kis.spec.ts`는 앱 안에서 한투 키만으로 호가주문창을 열고 합성 한투 다리를 통해 조회·주문이 `place: "app"`·`origin: "app"`으로 왕복함을 확인한다.

## 측정

`web/e2e/direct-measure.spec.ts`(태그 `@measure`)는 기본 e2e에서 빠지고 `python3 scripts/web.py e2e --grep @measure --workers=1 e2e/direct-measure.spec.ts`로 단일 실행한다. 다른 e2e나 무거운 작업과 동시에 돌리지 않는다.

방식:
- `tikk-measure` meta가 `on`일 때만 워커·포트가 `window.__tikkMeasure`에 구간 시각(`t1`~`t5`, 주문 `tClick`~`tAppResult`)을 싣는다. 평소에는 싣지 않는다.
- 표본 중복을 없애기 위해 `MutationObserver`는 표시(마커)당 첫 관측만 세고 `표본 수 === 전송 수`를 단언한다.
- 같은 회차에서 빈 페이지의 DOM 값 변경 → `requestAnimationFrame` 바닥을 잰다. 바닥 p99가 17ms를 넘으면 회차를 무효로 보고 문서에 싣지 않는다.
- 주문 분해는 의도 왕복(`tAuditStart→tAuditEnd`)과 보냄 시작 표시 왕복(`tMarkStart→tMarkEnd`, 주문마다 첫 표시만)을 따로 싣고, 감사 제외 구간은 둘을 모두 뺀다. 로그 `MEASURE_ORDERS`의 `ok`는 감사 제외 p99 ≤ 20ms, `withAuditOk`는 감사 포함(두 왕복 포함) p50 ≤ 5.3ms·p99 ≤ 14.5ms다.
- 부하 꼴은 한 종목 한가함(100건), 200종목 체결·호가 고르게(2키 200종목 실등록·초당 200프레임·측정 마커 100건), 장 시작 몰림(200종목·파동당 12프레임·100파동) 세 가지다. 주문은 200건을 220ms 간격(엔진 주문 전송 한도 1,050ms당 5건 미만)으로 보내 감사 왕복과 내부 경로를 분리한다.

- 시세 전송 방식(`Transferable ArrayBuffer`): 금고(`vault.tikk.trading`, `Origin-Agent-Cluster: ?1`)와 앱(`tikk.trading`)은 서로 다른 출처·에이전트 클러스터이며 `deploy/multiuser/Caddyfile`에 COOP/COEP가 없다. 교차 출처 `MessagePort`에서는 `SharedArrayBuffer` 전송이 `DataCloneError`로 막히므로 `marketWire` v1 형식의 단일 `ArrayBuffer`를 `postMessage(msg, [buffer])`로 무복사 소유권 이전한다. 엔진 WASM(`EngineHandle.wsFrame` → `takeMarket`)이 실시간 WS 프레임에서 v1 바이트를 바로 내고, 워커의 `EngineService`는 `skimMarketBatch`로 항목 경계만 훑은 뒤 탭마다 `want_symbols`로 걸러 `joinMarketItems`로 다시 묶어 보낸다(빈·숨긴 탭 제외, 같은 부분 배치를 받는 탭끼리는 버퍼 공유로 단일 탭 복사 0, 동일 부분 배치 추가 탭 수만큼만 slice).
- 워커 배처는 선행 즉시 전송 + 4ms 창 배치이고, 프레임당 DOM 1회는 앱 쪽 `useFrameFold`가 맡는다. `useFrameFold`는 한가할 때 첫 갱신을 마이크로태스크로 즉시 반영하고 다음 `requestAnimationFrame`까지 추가 갱신만 접는다.
