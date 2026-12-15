# 직결 엔진 코어

`crates/direct-engine`은 증권사 직결 규칙을 한 벌로 둔 sans-IO 엔진이다. 웹은 `crates/engine-wasm`으로 금고 엔진 워커에서, 앱은 `server`의 엔진 호스트에서 같은 코어를 돌린다. 설계 이유는 [ADR 0080](adr/0080-brokers-are-added-as-a-closed-enum-with-adapter-modules-accounts-announce-capabilities-and-unknown-orders-are-reconciled-by-the-gateway.md)을 따른다.

## 규칙

- 엔진은 `tokio`·`reqwest`·`Instant`·트레이트 객체를 쓰지 않는다. 시각은 입력(`now_ms`)으로만 받는다. 시험 `crates/direct-engine/tests/sources.rs`가 소스에서 이 낱말을 검사한다.
- 엔진은 I/O를 하지 않는다. 입력을 받아 보낼 것(HTTP 호출, WebSocket 열기·보내기·닫기)과 사건을 돌려주면 호스트가 실제로 보낸다.
- 토큰과 앱키·시크릿은 엔진 상태 안에만 둔다. 밖으로 나가는 사건(`EngineEvent`)에는 시크릿 칸이 없고, 시험이 `event.rs`에 `SecretText`·`token`·`app_secret` 낱말이 없음을 검사한다.
- 증권사로 가는 호출(`HttpCall`, `Output::WsSend`)은 증권사가 받아야 할 값(앱키·시크릿·토큰)을 담는다. 이 값은 호스트가 보내는 즉시 쓰고 로그나 저장소에 남기지 않는다. `HttpCall`의 `Debug`는 헤더·본문·토큰과 경로의 쿼리 문자열을 가린다.

## 한 걸음

```rust
let mut engine = Engine::new(now_ms);
let outputs: Vec<Output> = engine.step(now_ms, input);
let wake: Option<i64> = engine.next_wake_ms();
```

호스트는 `step`이 돌려준 `Output`을 차례로 실행하고, 결과를 다음 `Input`으로 되먹인다. `next_wake_ms`가 `Some`이면 그 시각(또는 그 뒤)에 `Input::Tick`을 넣는다. 재시도, 토큰 갱신, 한도 창 대기 주문, 소켓 재연결이 `Tick`에서 일어난다.

## 입력 `Input`

| 입력 | 뜻 |
|---|---|
| `Command(Command)` | 사용자·앱의 명령 |
| `Http { id, result }` | `HttpCall`의 결과. `Answered { status, body }` 또는 `Failed { stage, timed_out }`(`connect`·`await_response`·`read_body`) |
| `WsOpened { key }` | 호스트가 `WsOpen`으로 연 계좌 소켓이 열렸다 |
| `WsFrame { key, text }` | 소켓에서 받은 글 |
| `WsClosed { key }` | 소켓이 닫혔다 |
| `Tick` | 시각만 흐른다 |

### 명령 `Command`

| 명령 | 효과 |
|---|---|
| `SetHostCapabilities { kis }` | 호스트가 한투 다리를 갖췄는지(`HostCapabilities { kis: bool }`) 바꾼다. 기본값은 `false`이며 `false`일 때 한투 키는 `Unsupported`에 머문다. `true`로 바뀌면 보류된 한투 키의 토큰 발급을 시작하고, `false`로 내리면 한투 소켓을 닫고 대기 주문·조회를 끝맺은 뒤 `Unsupported`로 돌린다 |
| `AddKey { id, key }` | 키를 풀에 넣고 토큰을 받는다. `id`는 `BrokerKeyFingerprint`이고 호스트가 계산해 넘긴다(엔진은 서명 기능 없이 빌드된다). 한투 키는 `HostCapabilities.kis`가 참일 때만 발급·연결하며 시세 자리 풀(`SeatPool`)에는 들지 않는다 |
| `RemoveKey { id }` | 소켓을 닫고 키를 뺀다 |
| `SetKeyDisabled { id, disabled }` | 이 기기에서 "이 키 쓰지 않기". 켜면 세션을 닫고 몫을 넘긴다 |
| `KeyInUseElsewhere { id }` | 키 주인이 다른 기기다. 그 키를 막고 몫을 넘긴다 |
| `RetryKey { id }` | 막힌 키를 풀고 토큰을 다시 받는다. 8005 자동 재발급 금지 규칙이라 사용자 입력이나 새 입력일 때만 부른다 |
| `WantSymbols { symbols }` | 실시간으로 받고 싶은 종목(우선순위 순서). 입구 한 곳에서 `domain` 파서로 주식 6자리 코드와 지수 표준 이름(`IDX:001`, 3자리 `001` 포함)을 해석해 자리 풀에 넘긴다. 해석하지 못한 이름은 자리를 차지하지 않고 `InvalidSymbols` 사건으로 알린다 |
| `WantVi { wanted }` | VI(`1h`) 알림을 받을지. 받으면 소켓이 `connected`인 키 가운데 하나(키 id가 가장 앞선 키)에만 한 번 등록하고, 그 키가 멈추면 다른 키로 옮긴다 |
| `TokenRejected { id }` | 호스트가 빌려 준 토큰이 REST에서 8005로 거절됐다고 알린다. 그 키를 `TokenRejected`로 막고 `RetryKey`만 푼다. 모르는 키는 무시한다 |
| `IpRejected { id }` | 호스트가 빌려 준 토큰이 8050을 맞았다고 알린다. 엔진 스스로 8050을 본 것과 같게 풀 전체를 멈춘다 |
| `CallRest { request, key, api_id, body, continue_key }` | 그 키의 토큰으로 시세 REST를 부른다(`api_id`는 `ka10081` 같은 시세 api, 발급 api는 거절). 한도 창은 거치지 않는다 |
| `Reconnect` | 8050 정지 뒤 사용자가 누르는 "다시 연결" |
| `PlaceOrder { key, command }` | 주문·정정·취소(`Place`·`Amend`·`Cancel`, 아래 참고) |
| `ResolveOrder { key, order_no }` | 결과를 모르는 주문을 사용자가 확정한다. `order_no`가 없으면 "내지 않았다"이다 |
| `ReviveOrders { orders, claimed }` | 서버 감사에 남은 결과 없는 의도를 되살린다. `claimed`는 이미 다른 의도가 가진 주문번호다 |
| `QueryAccount { request, target, query }` | 계좌 조회. `query`는 `balance`·`holdings`·`open_orders`·`fills`·`fills_range { from, to }`·`buying_power { symbol, price }`·`credit_buying_power { symbol, price }`·`funds`다. `fills_range`(YYYYMMDD, 오늘 이하)는 키움에서는 하루(`from` = `to`)만, 한투에서는 오늘에서 89일 앞까지의 기간을 받고 `Recovery`보다 뒤에 오도록 한도 창의 두 칸을 남기고 보낸다. 키움(`kt00018`·`ka10075`·`kt00007`·`kt00011`·`kt00012`·`kt20017`·`kt00001`)과 한투(`TTTC8434R`·`TTTC0084R`·`TTTC0081R`·`TTTC8908R`·`TTTC8909R`) 모두 지원한다 |

## 출력 `Output`

| 출력 | 호스트가 할 일 |
|---|---|
| `Http(HttpCall)` | `broker`(`kiwoom` \| `kis`)와 `method`(`GET` \| `POST`)에 맞춰 `path`로 보낸다. 키움은 `api-id`=`api_id`, `content-type: application/json;charset=UTF-8`, `token`이 있으면 `authorization: Bearer`, `continue_key`가 있으면 `cont-yn: Y`와 `next-key`를 단다. 한투는 `headers`(`appkey`·`appsecret`·`authorization`·`tr_id`·`custtype`·`tr_cont`)를 그대로 싣고 `GET` 조회의 쿼리 파라미터는 `path`에 포함된다. 결과를 `Input::Http { id }`로 돌려준다. 키움은 응답 헤더 `cont-yn: Y`일 때 `next-key`를, 한투는 응답 헤더 `tr_cont`(`F`·`M`)를 `Answered`의 `next_key`에 담는다 |
| `WsOpen { key, broker }` | 그 키의 계좌 WebSocket을 `broker`(`kiwoom` \| `kis`) 경로로 연다. 열리면 `WsOpened` |
| `WsSend { key, text }` | 소켓으로 글을 보낸다 |
| `WsClose { key }` | 소켓을 닫는다 |
| `Event(EngineEvent)` | 화면·저장소·감사에 알린다. 시크릿이 없다 |

### 사건 `EngineEvent`

| 사건 | 뜻 |
|---|---|
| `Key { key, view }` | 키 상태 `issuing`·`ready`·`waiting`·`disabled`·`unsupported`·`blocked { reason, since_ms }`. 바뀔 때만 나온다 |
| `Seats { subscribe, release, overflow, pool }` | 자리 변화. `subscribe`·`release`는 (종목, 키) 목록이고 `overflow`는 자리 밖 종목이다. `pool`은 `running` 또는 `ip_registration_needed { since_ms }`. 시세 `REG`·`REMOVE`는 엔진이 이 변화를 보고 직접 보낸다 |
| `Session { key, state }` | 계좌 소켓 상태(`connected`·`reconnecting`·`auth_blocked`·`key_in_use_elsewhere`) |
| `Market { key, data }` | 그 키 소켓으로 받은 시세. `data`는 허브와 같은 `contract::ingest::MarketData`(통합 시장의 `trades`·`book`·`program`·`brokers`)다. 비밀이 없다 |
| `Account { target, update }` | 계좌 실시간 알림. 자기 키의 계좌와 맞는 것만 나온다 |
| `OrderResult { key, outcome }` | 주문 결과. 같은 멱등 키의 되풀이는 `duplicate: true`로 한 번 더 나온다 |
| `OrderUnresolved { key }` | 보냈는데 결과를 모른다. 엔진이 조회로 대조한다 |
| `RestResult { request, outcome }` | `CallRest`의 답이다. `answered { status, body, next_key }`는 응답을 그대로 돌려주고(응답이 토큰 거절이면 그 키를 막기도 한다: 8005 계열은 `TokenLost`, 8050은 풀 정지), `unreached { timed_out }`은 전송 실패, `refused { reason }`은 호출 없이 거절(`unknown_api`·`not_connected`)이다 |
| `AccountQueryResult { request, outcome, text? }` | `QueryAccount`의 답이다. `outcome`은 `GatewayOutcome`이고 `reply`는 `Balance`·`Holdings`·`OpenOrders`·`Fills`·`BuyingPower`·`CreditBuyingPower`·`Funds`다. 증권사가 거절한 조회는 선택 필드 `text`에 거절 사유를 싣는다 |
| `OrderResolved { key, order_no, by }` | 대조·확정이 끝났다. `by`는 `probe`·`fill_notice`·`user`이고 `order_no`가 없으면 내지 않은 것이다 |
| `OrderOutsideEngine { key }` | `ResolveOrder`가 이 엔진 장부에 보류 중이지 않은 키를 받았을 때 나온다(`{"type":"order_outside_engine","key":"..."}`). 장부를 바꾸지 않으며, 호스트(웹·앱)는 서버 직접 확정으로 넘긴다 |
| `OrderRefusal { key, text }` | 거절·부분 거절 결과 옆에 보여도 되는 사유 문구다. 주문 불가 종목, 신용 불가 사유, 신용 대출일 미확인·수량 부족, 분할 신용 매도의 일부 거절·미확인 수량 안내를 싣는다 |
| `InvalidSymbols { symbols }` | `WantSymbols`에서 해석하지 못한 종목 이름 목록. 이 이름들은 자리 풀에 들어가지 않는다 |

## 키 단계와 불변식

키 하나의 상태는 `KeyPhase` 열거형 하나로 관리하고, 단계 전이는 `enter` 한 곳에서만 수행한다. 재시도 시각과 진행 중인 호출 번호는 그 단계의 변형 안에만 두어, 단계를 떠나면 타입에서 함께 사라진다.

```text
Parked(Disabled | InUseElsewhere | TokenRejected | TokenLost | IpRegistrationNeeded | Idle)
  └▶ Issuing { call } ──성공──▶ Authed { token, refresh, socket, account }
        └─일시 실패─▶ Backoff { until } ──시각 도달──▶ Issuing { call }
  어느 단계에서든 ──끄기·남이 가져감·8005·8050·삭제──▶ Parked (진행 중 토큰·계좌 호출 취소, 소켓 닫기, 대기 주문·읽기 끝맺음)
```

`Authed` 안에서는 소켓(`Opening`·`LoggingIn`·`Registering`·`Live`·`Backoff { until }`), 토큰 갱신(`Scheduled { at_ms }`·`Refreshing { call }`·`None`), 계좌 확인(`Known`·`Asking { call }`·`Backoff { until }`)이 하위 단계로 움직인다.

엔진은 다음 네 불변식을 타입과 고정 씨앗 무작위 시험(`crates/direct-engine/tests/invariants.rs`)으로 지킨다.

- **I1 끝맺음**: 장부에 `begin`한 주문은 정확히 한 번 `OrderResult`를 낸다. 8050 정지(`halt`), 키 삭제, 키 비활성·차단으로 키가 빠질 때도 대기 줄(`queued`)을 비우지 않고 하나씩 안 보냄(`unsent`) 결과로 끝맺는다.
- **I2 쓸 수 있을 때만**: 토큰 요청(`au10001`), 소켓 열기(`WsOpen`), `LOGIN`은 그 순간 키가 쓸 수 있는 상태(`Issuing`·`Authed`)일 때만 나간다. 단계를 떠난 뒤 늦게 온 토큰 응답·소켓 열림은 호출 번호와 단계가 맞지 않아 버린다.
- **I3 깨움 시각**: `step(now, Input::Tick)`이 끝난 뒤 `next_wake_ms()`는 없거나 `now`보다 뒤다. 깨움 시각은 그것을 소비할 단계 안에만 있다.
- **I4 표준 이름**: 구독 종목은 `WantSymbols` 입구 한 곳에서 `domain` 파서로 해석한다(`IDX:001` 포함). 해석하지 못한 이름은 자리를 차지하지 않고 `InvalidSymbols` 사건으로 알린다.

## 키와 토큰

1. `AddKey` → `au10001` 호출. 응답이 성공이면 토큰을 상태에 두고 `WsOpen`.
2. 8005 같은 토큰 거절은 그 키를 `TokenRejected`로 막고, 시각이 지나도 다시 받지 않는다. `RetryKey`만 푼다.
3. 8050(지정단말기 인증 실패)은 PC 단위다. 풀 전체를 멈추고(`Seats`에 `ip_registration_needed`, 모든 소켓 닫기, 토큰 버리기) 몫을 다른 키로 옮기지 않는다. `Reconnect`만 재개한다. 정지 중에는 토큰을 받지 않고 새 주문은 `auth_blocked`로 거절한다.
4. 그 밖의 실패(시간 초과, 5xx, 유량)는 `Policy.retry_ms` 뒤 `Tick`에서 다시 받는다. 만료 5분 전에도 `Tick`에서 갱신한다.

호스트가 재시도 정책과 능력을 정한다. `Engine::with_policy(now_ms, Policy { retry_ms, retry_token, learn_account, capabilities })`이고 `Engine::new`는 기본값(`5000`, 켬, 켬, `HostCapabilities { kis: false }`)이다. `retry_ms`는 토큰·소켓·계좌번호 읽기의 재시도 간격이다. `retry_token: false`면 일시 실패한 토큰을 스스로 다시 받지 않고 `RetryKey`를 기다린다(발급 시점을 호스트가 쥘 때). `learn_account: false`면 계좌번호 없는 키움 키의 계좌번호를 엔진이 읽지 않는다. 웹 워커는 `new EngineHandle(now_ms, 5000)` 또는 `EngineHandle.withCapabilities(now_ms, 5000, kis)`로 열고, 실행 중에는 `SetHostCapabilities` 명령으로 바꾼다.

## 한투 키·체결 알림·한도

- **토큰·접속키**: `HostCapabilities.kis`가 참일 때 `POST /oauth2/tokenP`로 접근토큰을 받는다. `EGW00133`(발급 간격 제한)은 10분(`kis_core::auth::MIN_ISSUE_INTERVAL_MS`) 뒤 다시 시도한다. `4xx` 인증 거절·`EGW00121`·`EGW00123`은 그 한투 키만 막고(`TokenRejected`·`TokenLost`), 키움 8050 정지와는 서로 영향을 주지 않는다.
- **체결 알림 소켓**: `hts_id`가 있는 한투 키는 토큰 발급 뒤 `POST /oauth2/Approval`로 접속키를 받아 `WsOpen { broker: Kis }`를 열고 `H0STCNI0`을 등록한다. `PINGPONG`은 그대로 돌려보내고, 등록 응답의 `key`·`iv`로 `NoticeCipher`(AES-256-CBC/PKCS7)를 만들어 암호화된 `1|H0STCNI0|...` 체결 알림을 복호화한다. `OPSP8996`은 그 키를 `InUseElsewhere`로 막고, 소켓이 닫히면 `retry_ms` 뒤 새 접속키를 받아 다시 연다. `hts_id`가 없으면 소켓 없이 REST 주문·조회만 준비한다. 한투 키는 시세 구독(`SeatPool`)을 맡지 않는다.
- **주문·조회·대조**: 신규 현금(`TTTC0012U`/`TTTC0011U`)·신규 신용(`TTTC0052U`/`TTTC0051U`, `CRDT_TYPE` `"21"`/`"25"`), 정정·취소(`TTTC0013U`, 현금·신용 공용, `TTTC0084R`로 원주문 거래소·지점·잔량 조회), 계좌 6종 조회(`TTTC8434R`·`TTTC0084R`·`TTTC0081R`·`TTTC8908R`·`TTTC8909R`)와 결과 모름 `Place` 대조(`TTTC0084R` + `TTTC0081R`, `CTX_AREA_FK100`/`NK100` 연속조회)를 키움과 같은 장부·울타리·대조 정책(`broker-core`)으로 처리한다. 한투 `TTTC0084R`은 신용 구분을 주지 않으므로, 엔진이 접수한 한투 신용 주문번호(`kis_credit_orders`)를 기억해 미체결 응답의 `credit`에 채운다. 그 주문을 정정해 받은 새 번호와, 결과 모름에서 대조로 확정된 신용 주문번호도 함께 기억한다. 계좌번호의 하이픈 유무(`50012356-01`·`5001235601`)는 같은 계좌로 맞춘다.
- **요청 한도**: 키마다 독립 `RateWindows`를 둔다. 키움 키는 TR별 초당 5건(`ORDER_WRITE_TRS` 8종 `kt10000`~`kt10003`·`kt10006`~`kt10009`는 한 창 공유), 한투 키는 키당 전 TR 공용 `KIS_WINDOW` 초당 15건(`KIS_SENDS_PER_WINDOW`)이다. 주문(`Priority::Order`)은 조회·대조(`Priority::Recovery`)보다 2자리를 우선 확보하며, 대기열도 주문이 먼저 나간다. `EGW00201`은 창이 비면 2번까지 다시 보낸다.

## 계좌 소켓

`WsOpened` → `LOGIN` → 성공이면 계좌 `REG`(`00`·`04`) → 성공이면 `connected`이고, 그 뒤에 시세 `REG`를 보낸다. `PING`은 그대로 돌려 보낸다. 닫히면 5초 뒤 `Tick`에서 다시 열도록 `WsOpen`을 낸다. 시크릿 없는 프레임 해석은 `kiwoom-core/src/ws.rs`의 `parse_ws_frame`이다(`REAL` 글은 계좌 항목과 구독한 시세 항목을 한 번에 읽는다). 계좌 번호는 프레임 안에 두고 `Debug`에 찍지 않는다.

## 주문

`PlaceOrder`는 다음 순서로 거른다.

1. 한투인데 호스트 능력(`HostCapabilities.kis`)이 꺼져 있으면 `unsupported`.
2. 프로필 기능 집합 밖이면 `unsupported`(`OrderFunding::Credit`은 `TradingCapabilities.credit`이 참이어야 한다).
3. 장부의 같은 멱등 키: 다른 내용이면 `idempotency_conflict`, 진행 중이면 기다렸다가 `duplicate: true`로 같은 결과, 끝났으면 `duplicate: true`로 같은 결과.
4. 같은 계좌에 결과를 모르는 주문이 있으면 `unknown_pending`(울타리).
5. 수량 0은 `business_rejected`, 멈춘 풀은 `auth_blocked`, 계좌에 맞는 키가 없으면 `unknown_broker_account`, 키는 있는데 쓸 수 없으면 `not_connected`.
6. 사전 매수 한도·신용 가능 검사: 신규 지정가 현금 매수는 캐시된 `buying_powers`의 `BuyingPower::cash_limit_won()`을 넘으면 `over_cash_limit`으로 거절한다. 신규 신용 매수는 캐시된 `credit_buying_powers`가 `eligible: false`면 `OrderRefusal`과 함께 `business_rejected`로, 지정가 주문 금액이 `amount_won`을 넘으면 `over_cash_limit`으로 거절한다. 캐시는 `Place` 접수, 계좌 실시간 알림, 소켓 끊김에서 비운다.
7. (키, TR) 한도 창에 자리가 없으면 대기열에 두고 `next_wake_ms`를 그 시각으로 낸다.
8. `Http(HttpCall)`로 보낸다. 현금 신규는 키움 `kt10000`·`kt10001` 또는 한투 `TTTC0012U`·`TTTC0011U`, 신용 매수는 키움 `kt10006` 또는 한투 `TTTC0052U`(당일 `LOAN_DT`)다. 유량 초과 응답은 창이 비면 2번까지 다시 보낸다.

신용 매도(`Place { funding: Credit, side: Sell }`)는 `credit_sell` 상태 기계가 대출일을 자동으로 푼다([ADR 0093](adr/0093-order-window-supports-cash-and-credit-orders-with-automatic-margin.md)). 먼저 잔고(`kt00018` 또는 `TTTC8434R`)를 `Priority::Order`로 읽어 해당 종목의 신용 매도 가능 수량을 대출일 오름차순으로 모은다. 대출일이 비어 있거나 수량이 모자라면 증권사에 보내지 않고 `OrderRefusal`과 `business_rejected`로 끝낸다. 대출일이 하나면 단일 주문(`Single`: 키움 `kt10007` `crd_deal_tp: "33"`, 한투 `TTTC0051U` `CRDT_TYPE: "25"`) 1건을 보낸다. 대출일이 둘 이상이면 키움은 계좌 전체 신용 보유 행이 5건 이하일 때 융자합 1건(`KiwoomCombined`: `crd_deal_tp: "99"`, `crd_loan_dt: "99991231"`)을 먼저 보내고, 명확한 업무 거절(`BusinessRejected`·`InvalidRequest`·`Unsupported`·`SymbolMismatch`)을 받은 경우에만 오래된 대출일부터 `"33"` 분할(`Split`)로 바꾼다. 계좌 전체 신용 보유 행이 5건을 넘거나 한투 계좌면 곧바로 오래된 대출일부터 분할 주문한다. 분할 중 일부 구간만 접수되고 나머지가 거절·연결 실패·인증 거절로 멈추면 `OrderRefusal`에 접수·거절 수량을 싣고 첫 접수 주문번호로 마감한다. 응답 없음·시간 초과·읽을 수 없는 응답·일시·상위·프로토콜 오류처럼 결과를 알 수 없는 경우에는 다른 방식이나 남은 구간으로 재시도하지 않고 `OrderUnresolved`로 넘긴다.

보낸 뒤의 결과: 연결도 못 한 실패는 장부에서 지우고 `broker_unavailable`(같은 키로 다시 보낼 수 있다). `Place`에서 응답을 못 읽었거나 응답 단계 실패는 `Unknown`(수동 확인 필요)으로 남기고 `OrderUnresolved`를 낸 뒤 대조 보류에 넣는다. 정정·취소에서 응답이 끊기면 보류·대조·`OrderUnresolved` 없이 `Unknown` 결과를 한 번 내고 장부에서 끝낸 뒤, 그 계좌의 `Account`(`OrderChanged`) 사건을 내어 화면이 미체결 목록을 다시 읽게 한다.

정정과 취소는 같은 순서를 거치되 시장가 정정은 `unsupported`이고 울타리는 걸리지 않는다(취소는 막지 않는다). 보내기 전에 미결 목록(키움 `ka10075`, 한투 `TTTC0084R`)을 쪽 번호가 끝날 때까지 읽어 원주문의 거래소 경로·남은 수량·신용 여부(`OrderOrigin.credit`)를 찾는다. 키움은 `origin.credit`이 참이면 `kt10008`(신용 정정)·`kt10009`(신용 취소), 거짓이면 `kt10002`(현금 정정)·`kt10003`(현금 취소)을 보내며 거절 뒤 반대 API로 다시 보내지 않는다. 한투는 현금·신용 모두 `TTTC0013U`를 보낸다. 원주문이 목록에 없으면 `business_rejected`로 거절하고 아무것도 보내지 않으며 같은 멱등 키로 다시 보낼 수 있다. 쪽은 최대 20쪽이고 같은 `next_key`가 되풀이되면 `unknown`으로 멈춘다. 취소 수량이 없으면 남은 수량 전체다.

`Place`의 결과를 모르면 엔진이 `Tick`에서 대조한다. 대조 정책(`Place`만 보류, 날짜 변경 판정, 부재 재확인·실패 상한)은 `broker-core::reconcile`에 한 곳으로 둔다. 같은 계좌의 키로 미결 목록과 오늘 체결 목록(`kt00007`)을 읽고 `broker-core`의 `judge`로 가린다. 찾으면 `OrderResolved`(`probe`, 같은 계좌의 체결 알림이 먼저 알려 준 번호면 `fill_notice`)이고, 두 번 연달아 없으면 내지 않은 것으로 확정한다. 후보가 둘 이상이거나, 읽지 못한 답이 세 번 이어지거나, 보낸 날이 지났으면 `manual`로 두어 사용자가 `ResolveOrder`로 확정할 때까지 새 `Place`를 `unknown_pending`(`manual_action_required`)으로 막는다. 대조 읽기는 주문보다 낮은 순위(`Recovery`)로 한도 창에 든다. `ReviveOrders`는 `Place`만 되살리고 정정·취소가 섞여 오면 버리고 건수를 센다(`ignored_non_place_revivals`). `ResolveOrder`가 엔진에 보류 중이지 않은 키를 받으면 장부를 바꾸지 않고 `OrderOutsideEngine`을 낸다.

계좌 조회(`QueryAccount`)는 그 계좌번호를 가진 키 가운데 토큰이 있고 막히지 않은 키로 읽는다. 계좌번호를 가진 키가 없으면 `unknown_broker_account`, 있어도 토큰이 없으면 `not_connected`, 풀이 멈췄으면 `auth_blocked`로 호출 없이 답한다. 쪽은 주문 조회와 같은 규칙(최대 20쪽, 되풀이 `next_key`는 `unknown`)으로 읽고, 주문 가능(키움 `kt00011`, 한투 `TTTC8908R`), 신용 주문 가능(키움 `kt00012` 성공 뒤 `kt20017` 연쇄 조회, 한투 `TTTC8909R`), 계좌 자금(키움 `kt00001`, 한투는 잔고와 같은 `TTTC8434R`의 요약)은 첫 쪽만 읽는다. 읽을 수 없는 답은 `unknown`이다. 한도 창에서는 대조와 같은 `Recovery` 순위다.

의도 먼저 감사(`POST /v1/orders/intent`)와 기기 서명 검증, 확정 결과 기록은 호스트가 한다. 호스트는 `OrderResolved`와 `OrderResult`를 감사에 남기고, 시작할 때 `GET /v1/orders/unresolved`의 목록을 `ReviveOrders`로 넣는다.

## 시세 소켓

시세는 계좌와 같은 소켓으로 받는다. 등록과 종목별 해석을 엔진이 하고 호스트는 `Output`만 실행한다(Q88).

- **등록**: `Seats`의 `subscribe`·`release`가 키마다 원하는 종목(`desired`)을 바꾼다. 그 키 소켓이 `connected`일 때만 `REG`·`REMOVE`를 `WsSend`로 낸다. 주식 항목은 `<종목>_AL`, 타입은 `0B`·`0D`·`0w`·`0F`이고, 지수는 항목 `001` 같은 3자리 코드에 타입 `0J` 하나만 등록한다(`kiwoom-core`의 `MARKET_TYPES`와 `RealType::serves`). VI는 `WantVi`일 때 항목 `""`·타입 `1h`를 한 키에 한 번 등록한다.
- **한 번에 하나**: 응답에 요청 번호가 없어서 글 하나를 보내면 `REG`·`REMOVE` 응답을 받고서야 다음 글을 보낸다. `REG` 글 하나는 (타입, 종목) 쌍 50개까지(`REG_BATCH`, `server`의 시세 소켓과 같은 값)다. 해지가 먼저고, `REMOVE`는 타입 하나씩 보낸다(`0B`와 `0J`를 섞으면 거절된다).
- **응답 시간 제한**: 글을 보낸 뒤 10초 안에 응답이 없으면 소켓을 닫고 5초 뒤 `Tick`에서 다시 연다. `next_wake_ms`가 이 시각도 낸다.
- **다시 열림·정지**: 소켓이 닫히면 등록 기록을 지우고, 다시 `connected`가 되면 그 키의 `desired` 전체를 다시 등록한다. 8050으로 풀이 멈추면 `REMOVE` 없이 소켓만 닫고, `Reconnect` 뒤 다시 등록한다.
- **해석**: `REAL` 글은 받은 글마다 JSON을 한 번만 읽는다. 항목의 `type`과 `item`이 그 키가 원하는 것이 아니면 값을 읽지 않고 버린다. `1h` 글은 항목이 종목 코드(NXT는 `_NX`)라서, VI를 맡은 키에서만 항목과 상관없이 읽는다. 읽은 항목은 `kiwoom-core`의 `to_market_data`로 `MarketData`(`Trades`·`Book`·`Program`·`Brokers`·`Index`·`Vi`)가 되어 `Market` 사건으로 나간다. `Vi` 행의 `active`는 해제 시각이 없을 때 참이다. 받은 시각은 `step`의 `now_ms`다.
- **탐침**: `crates/direct-engine/tests/integration/market.rs`의 `probe_ten_thousand_real_frames_…`(`#[ignore]`)가 1만 글(반은 원하지 않는 종목)을 `step`에 넣는 시간을 잰다. `cargo test -p direct-engine --test integration -- market --ignored --nocapture`로 돌린다.

## JSON 모양

`engine-wasm`의 `EngineHandle`은 `step(now_ms, input_json) -> output_json`이다. `Input`·`Output`은 `{"type": "...", "value": {...}}` 모양이고, 값 안의 `Command`·`EngineEvent`는 `type` 태그에 필드가 붙는다. 필드 이름은 camelCase, 종류 이름은 snake_case다. 입력을 읽지 못하면 `{"error":"..."}`를 돌려준다. `nextWakeMs()`가 다음 `Tick` 시각이다.

```json
{"type":"command","value":{"type":"want_symbols","symbols":["005930"]}}
```

## 빌드

`python3 scripts/web.py wasm`이 `engine-wasm`을 `web/src/wasm/engine/`에 만든다(지표·전략 서비스와 같이). 코어 크레이트는 `cargo build -p direct-engine --target wasm32-unknown-unknown --locked`로도 확인한다.
