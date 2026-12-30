# 키 사용자의 키움 시세 REST 조회는 직결 엔진으로 보내고 실패하면 정문으로 받는다

[ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md) 이후 키 사용자의 주문·계좌 조회·실시간 시세는 사용자 PC의 직결 엔진(`direct-engine`)으로 옮겨 갔지만, REST 시세 조회는 모두 정문(`tikk-api`)과 운영자 조회 풀을 거쳤다. 실측상 사용자 화면 TR은 운영자 키 전송의 약 1.6%(대기 p50 0ms)에 그쳐 서버 부담이나 속도는 이유가 아니다. 이 결정의 이유는 장애 격리와 공용 제한 해제다.

정문이나 수집기 조회 풀이 멈추거나 공용 읽기 한도에 걸려도, 자기 키움 키가 살아 있는 사용자는 차트·체결·호가·현재가·펀더멘털·프로그램·수급·키움 테마를 끊김 없이 볼 수 있어야 한다. 반대로 직결 키가 끊기거나 실패하면 같은 요청이 정문으로 넘어와 화면이 비지 않아야 한다.

## 정한 것

- **키움이 직접 주는 시세 REST 11종은 키 사용자의 직결 엔진으로 보낸다.**
  - 오늘 자료: 분봉(`ka10080`·`ka20005`), 체결(`ka10003`), 호가 스냅샷(`ka10004`), 현재가(`ka10095`, `day-summary`), 펀더멘털(`ka10001`), 프로그램 체결(`ka90008`, 키움이 요청 날짜와 상관없이 당일만 준다).
  - 과거 봉: 약 1년 이내 분봉(`ka10080`·`ka20005` 연속조회), 일·주·월·분기·연봉(`ka10081`~`ka10083`·`ka10094`·`ka20006`~`ka20008`·`ka20019`, 분기는 월봉 집계).
  - 수급·키움 테마: 일별 투자자·순매수(`ka10059`), 외국인 보유(`ka10008`), 키움 테마 목록·구성 종목(`ka90001`·`ka90002`).
- **키움이 주지 않는 자료와 모두가 같은 값을 봐야 하는 공용 자료는 계속 정문으로 보낸다.**
  - 키움 미제공: 1년 넘은 분봉(`before`가 365일을 넘거나 직결 분봉 연속조회가 원점에 닿아 범위 밖인 경우), 날짜 점프(`/api/bars/jump`), 지난 날 체결(`/trades/older`), 호가 복기, 거래원 이력, 미시 지표(`tick-cvd`·`program-series`·`watch/micro`·`tape-velocity`·`foreign-broker-series`·`volume-profile`·`micro-events`·`fresh-walls`·`quote-totals`·`quote-depth`), 고래·VI·예상체결·장전 이력, 스크리너·백테스트·유사 패턴·전략 도우미, 재무, ETF.
  - 공용 일치 필요: 순위, 시장 개요(장중 테마 포함), 전 종목 시세(`/api/quotes`), 종목 사전, 히트맵 바탕.
- **경로 판정은 웹 경로표 한 곳에서 하고, 실패·끊김은 정문으로 자동 폴백한다.**
  - `web/src/api/directMarketRoute.ts`의 `classifyMarketRequest`가 모든 경로를 `direct`와 `front_door`로 가른다.
  - `web/src/api/http.ts`가 `GET` 요청에서 정문 `RetryHold`와 `fetch`보다 먼저 `DirectMarketClient`를 부른다. 직결이 성공하면 정문 요청은 0건이고 정문의 `RetryHold`에 막히지 않는다.
  - 직결 키가 없거나 준비 전이거나 잠김·IP 거절·연결 실패·시간 초과·`beyond_direct_range`·`unknown_symbol`(NXT 미지원 종목의 빈 `Venue::Nxt` 봉·호가·현재가·체결 응답 포함)이면 `null`을 돌려 정문 `fetch`로 이어진다. 사용자 중단(`AbortSignal`)은 폴백하지 않고 즉시 취소한다.
- **코덱은 `kiwoom-core::market` 한 벌만 둔다.**
  - 시세 TR 요청 생성기와 응답 파서를 `broker-io`에서 순수 Rust(`kiwoom-core::market`, `tokio`·`reqwest`·`tracing` 없음)로 옮겨 `broker-io`와 `direct-engine`이 같은 파서를 쓴다.
  - `InvestorDayHistory`, `KiwoomThemeList`, `KiwoomThemeMembers`는 `browser-contract`로 옮겨 `direct-engine`이 정문과 같은 DTO JSON을 만든다.
- **사용자 키당 TR별 초당 5건 한도([ADR 0035](0035-kiwoom-queue-counts-each-tr-per-second.md))를 직결 엔진에서 지킨다.**
  - `direct-engine`의 `market_rest` 풀 스케줄러가 키별 `RateWindows`(1,000ms + 50ms 슬라이딩 창, 기본 5건, 화면 활성 10초 동안 `Order`·`Screen` 2칸 예약)와 5단계 우선순위 대기열을 적용한다.
  - 한 TR의 창이 차도 다른 TR 요청은 막지 않는다. 사용 가능한 키움 키가 여러 개면 즉시 보낼 수 있는 키로 라운드로빈 분산하고, 연속조회(`cont-yn`·`next-key`)는 첫 쪽을 보낸 키에 고정한다.
  - `429`(`Category::RateLimit`)를 받으면 그 TR 창을 붙잡고 `유량=N`이 있으면 한도를 조정해 최대 2회 다시 보낸 뒤 실패로 넘겨 정문 폴백이 동작하게 한다.
  - 봉 연속조회 커서는 엔진 메모리 캐시(최대 64시리즈, KST 07:45 초기화, 커서 유효 15분)가 SharedWorker 단위로 공유한다. 같은 시리즈의 동시 봉 조회는 시리즈별 대기열로 직렬화하고, KST 07:45 경계를 넘긴 진행 중 조회는 초기화 전 쪽을 새 날 캐시에 쓰지 않고 다시 시작한다.
  - 1분봉 실시간 씨앗(`web/src/feed/direct/pastBars.ts`의 `serverPastBars`, `MINUTE_SEED_DEFER_MS = 1000`)은 `fetchBarsPage`를 그대로 타므로 직결 시세 조회와 정문 폴백을 자동으로 함께 쓴다.

## 받아들인 위험

- 직결 엔진은 전체 종목 사전을 갖지 않는다. NXT에서 거래되지 않는 종목을 `venue=nxt`로 직접 물으면 키움이 빈 응답(봉·호가·현재가·체결)을 주고 엔진이 이를 `unknown_symbol`로 정문에 넘긴다. 정문은 호가·현재가·체결을 `combined`로 보정하고 봉은 정문 규칙대로 답하므로 그 경우에만 정문 1회 왕복이 추가된다.
- 직결 봉 캐시는 SharedWorker 메모리에만 있어 워커가 재시작되면 과거 분봉 연속조회 커서를 처음부터 다시 따라간다.
- 직결이 실패할 때 정문으로 한 번 더 묻기 때문에 장애 시점의 단일 요청 지연이 직결 실패 판정 시간만큼 늘어난다.

## 고려한 대안

- **직결 엔진은 원문 `CallRest`만 보내고 타입스크립트에서 키움 JSON을 파싱하기.** `broker-io`에 이미 검증된 10개 TR 파서와 분기 봉 집계·투자자 일자 처리 로직을 타입스크립트에 두 벌로 복제해야 하고, 페이지마다 원문 JSON이 `MessagePort`를 오가야 해서 기각했다.
- **각 화면 훅마다 직결 분기와 폴백을 넣기.** 호출처마다 경로 판정과 폴백 조건이 흩어져 빠뜨리기 쉽다. `http.ts` 한 이음매와 `directMarketRoute.ts` 경로표 하나로 모아 경로표 단위 시험으로 누락을 막는다.
- **1년 넘은 분봉도 직결에서 끝까지 따라가 본 뒤 정문으로 넘기기.** `before`가 이미 365일보다 오래된 요청까지 키움 연속조회를 돌리면 사용자 키 한도만 낭비한다. 경로표에서 365일 초과 `before`는 곧바로 정문으로 보내고, 365일 안쪽에서 키움이 먼저 끝난 경우만 `beyond_direct_range`로 정문에 넘긴다.

## 관련 결정

- [ADR 0035](0035-kiwoom-queue-counts-each-tr-per-second.md): 키움 TR별 초당 5건 슬라이딩 창, 2칸 예약, `유량=N` 처리 규칙.
- [ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md): 사용자 PC 직결 엔진과 키 주인 규칙.
- [ADR 0085](0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md): 게이트웨이 퇴역과 직결 전용 구조.
