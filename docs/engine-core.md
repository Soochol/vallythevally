# 직결 엔진 코어

`crates/direct-engine`은 증권사 직결 규칙을 한 벌로 둔 sans-IO 엔진이다. 웹은 `crates/engine-wasm`으로 금고 엔진 워커에서, 앱은 `server`의 엔진 호스트에서 같은 코어를 돌린다. 설계 이유는 [ADR 0080](adr/)과 직결 계획을 따른다.

## 규칙

- 엔진은 `tokio`·`reqwest`·`Instant`·트레이트 객체를 쓰지 않는다. 시각은 입력(`now_ms`)으로만 받는다. 시험 `crates/direct-engine/tests/sources.rs`가 소스에서 이 낱말을 검사한다.
- 엔진은 I/O를 하지 않는다. 입력을 받아 보낼 것(HTTP 호출, WebSocket 열기·보내기·닫기)과 사건을 돌려주면 호스트가 실제로 보낸다.
- 토큰과 앱키·시크릿은 엔진 상태 안에만 둔다. 밖으로 나가는 사건(`EngineEvent`)에는 시크릿 칸이 없고, 시험이 `event.rs`에 `SecretText`·`token`·`app_secret` 낱말이 없음을 검사한다.
- 증권사로 가는 호출(`HttpCall`, `Output::WsSend`)은 증권사가 받아야 할 값(앱키·토큰)을 담는다. 이 값은 호스트가 보내는 즉시 쓰고 로그나 저장소에 남기지 않는다. `HttpCall`의 `Debug`는 본문과 토큰을 가린다.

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
| `AddKey { id, key }` | 키를 풀에 넣고 토큰을 받는다. `id`는 `BrokerKeyFingerprint`이고 호스트가 계산해 넘긴다(엔진은 서명 기능 없이 빌드된다). 키움이 아닌 키는 `Unsupported`로 알리고 풀에 넣지 않는다 |
| `RemoveKey { id }` | 소켓을 닫고 키를 뺀다 |
| `SetKeyDisabled { id, disabled }` | 이 기기에서 "이 키 쓰지 않기". 켜면 세션을 닫고 몫을 넘긴다 |
| `KeyInUseElsewhere { id }` | 키 주인이 다른 기기다. 그 키를 막고 몫을 넘긴다 |
| `RetryKey { id }` | 막힌 키를 풀고 토큰을 다시 받는다. 8005 자동 재발급 금지 규칙이라 사용자 입력이나 새 입력일 때만 부른다 |
| `WantSymbols { symbols }` | 실시간으로 받고 싶은 종목(우선순위 순서). 자리 풀이 키별로 나눈다 |
| `Reconnect` | 8050 정지 뒤 사용자가 누르는 "다시 연결" |
| `SetOrderSwitch { enabled, signed_at_ms }` | 주문 스위치. 더 새 서명만 받는다. 기본은 꺼짐 |
| `PlaceOrder { key, command }` | 주문. 지금은 키움 `Place`만 보낸다(아래 참고) |

## 출력 `Output`

| 출력 | 호스트가 할 일 |
|---|---|
| `Http(HttpCall)` | `path`로 증권사 주소에 POST. 헤더 `api-id`=`api_id`, `content-type: application/json;charset=UTF-8`, `token`이 있으면 `authorization: Bearer`. 결과를 `Input::Http { id }`로 돌려준다 |
| `WsOpen { key }` | 그 키의 계좌 WebSocket을 연다. 열리면 `WsOpened` |
| `WsSend { key, text }` | 소켓으로 글을 보낸다 |
| `WsClose { key }` | 소켓을 닫는다 |
| `Event(EngineEvent)` | 화면·저장소·감사에 알린다. 시크릿이 없다 |

### 사건 `EngineEvent`

| 사건 | 뜻 |
|---|---|
| `Key { key, view }` | 키 상태 `issuing`·`ready`·`waiting`·`disabled`·`unsupported`·`blocked { reason, since_ms }`. 바뀔 때만 나온다 |
| `Seats { subscribe, release, overflow, pool }` | 자리 변화. `subscribe`·`release`는 (종목, 키) 목록이고 `overflow`는 자리 밖 종목이다. `pool`은 `running` 또는 `ip_registration_needed { since_ms }` |
| `Session { key, state }` | 계좌 소켓 상태(`connected`·`reconnecting`·`auth_blocked`·`key_in_use_elsewhere`) |
| `Account { target, update }` | 계좌 실시간 알림. 자기 키의 계좌와 맞는 것만 나온다 |
| `OrderSwitch { enabled }` | 스위치 현재 값 |
| `OrderResult { key, outcome }` | 주문 결과. 같은 멱등 키의 되풀이는 `duplicate: true`로 한 번 더 나온다 |
| `OrderUnresolved { key }` | 보냈는데 결과를 모른다. 대조가 필요하다 |

## 키와 토큰

1. `AddKey` → `au10001` 호출. 응답이 성공이면 토큰을 상태에 두고 `WsOpen`.
2. 8005 같은 토큰 거절은 그 키를 `TokenRejected`로 막고, 시각이 지나도 다시 받지 않는다. `RetryKey`만 푼다.
3. 8050(지정단말기 인증 실패)은 PC 단위다. 풀 전체를 멈추고(`Seats`에 `ip_registration_needed`, 모든 소켓 닫기, 토큰 버리기) 몫을 다른 키로 옮기지 않는다. `Reconnect`만 재개한다. 정지 중에는 토큰을 받지 않고 새 주문은 `auth_blocked`로 거절한다.
4. 그 밖의 실패(시간 초과, 5xx, 유량)는 5초 뒤 `Tick`에서 다시 받는다. 만료 5분 전에도 `Tick`에서 갱신한다.

## 계좌 소켓

`WsOpened` → `LOGIN` → 성공이면 계좌 `REG`(`00`·`04`) → 성공이면 `connected`. `PING`은 그대로 돌려 보낸다. 닫히면 5초 뒤 `Tick`에서 다시 열도록 `WsOpen`을 낸다. 시크릿 없는 프레임 해석은 `kiwoom-core/src/ws.rs`의 `parse_ws_frame`이다. 계좌 번호는 프레임 안에 두고 `Debug`에 찍지 않는다.

## 주문

`PlaceOrder`는 다음 순서로 거른다.

1. 증권사가 키움이 아니거나 `Place`가 아니면 `unsupported`(한투는 웹에서 직결하지 않고, 정정·취소는 아직 엔진에 없다).
2. 프로필 기능 집합 밖이면 `unsupported`.
3. 장부의 같은 멱등 키: 다른 내용이면 `idempotency_conflict`, 진행 중이면 기다렸다가 `duplicate: true`로 같은 결과, 끝났으면 `duplicate: true`로 같은 결과.
4. 스위치가 꺼져 있으면 `order_switch_off`.
5. 같은 계좌에 결과를 모르는 주문이 있으면 `unknown_pending`(울타리).
6. 수량 0은 `business_rejected`, 멈춘 풀은 `auth_blocked`, 계좌에 맞는 키가 없으면 `unknown_broker_account`, 키는 있는데 쓸 수 없으면 `not_connected`.
7. (키, TR) 한도 창에 자리가 없으면 대기열에 두고 `next_wake_ms`를 그 시각으로 낸다.
8. `Http(HttpCall)`로 보낸다. 유량 초과 응답은 창이 비면 2번까지 다시 보낸다.

보낸 뒤의 결과: 연결도 못 한 실패는 장부에서 지우고 `broker_unavailable`(같은 키로 다시 보낼 수 있다). 응답을 못 읽었거나 응답 단계 실패는 `Unknown`(수동 확인 필요)으로 남기고 `OrderUnresolved`를 낸다.

의도 먼저 감사(`POST /v1/orders/intent`)와 기기 서명 검증은 호스트가 `PlaceOrder`를 넣기 전에 한다. 불확정 주문의 조회 대조와 되살리기는 `broker-core`의 `judge`·장부를 쓰며 엔진 호스트 단계(vault-2·desk-2)에서 붙인다. 시세 WebSocket 등록 글(`REG`)과 종목별 실시간 해석도 그 단계에서 `Seats` 사건을 받아 붙인다.

## JSON 모양

`engine-wasm`의 `EngineHandle`은 `step(now_ms, input_json) -> output_json`이다. `Input`·`Output`은 `{"type": "...", "value": {...}}` 모양이고, 값 안의 `Command`·`EngineEvent`는 `type` 태그에 필드가 붙는다. 필드 이름은 camelCase, 종류 이름은 snake_case다. 입력을 읽지 못하면 `{"error":"..."}`를 돌려준다. `nextWakeMs()`가 다음 `Tick` 시각이다.

```json
{"type":"command","value":{"type":"want_symbols","symbols":["005930"]}}
```

## 빌드

`python3 scripts/web.py wasm`이 `engine-wasm`을 `web/src/wasm/engine/`에 만든다(지표·전략 서비스와 같이). 코어 크레이트는 `cargo build -p direct-engine --target wasm32-unknown-unknown --locked`로도 확인한다.
