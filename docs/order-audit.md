# 주문 감사 사용자 경로

웹 엔진 워커와 로그인한 앱 개인 엔진이 주문을 보내기 전에 `api`에 의도를 먼저 기록하고, 결과를 뒤따라 남기고, 결과를 모르는 주문을 되살린다. 게이트웨이 경로는 그대로 두고 같은 감사 사슬에 사건을 더한다. 증권사를 부르는 일은 이 경로에 없다.

## 경로

모든 POST는 세션과 같은 출처 JSON을 요구한다. JSON 칸 이름은 camelCase다. 로그인한 앱이 어떤 인증으로 부를지는 [키 주인 표](key-owner.md)와 같은 미확인(I2)이다.

| 경로 | 본문 → 응답 |
|---|---|
| `POST /v1/orders/intent` | `{order: SignedOrder, origin: web\|app}` → `200 {state: recorded\|duplicate}` |
| `POST /v1/orders/result` | `{idempotencyKey, result: OrderAuditResult, resolution?}` → `204` |
| `POST /v1/orders/switch` | `SignedOrderSwitch` → `204` |
| `GET /v1/orders/unresolved` | `{orders: [{origin, idempotencyKey, command, atMs}], claimed: [orderNo]}` |

## 기기 서명

- 서명 입력은 `SignedOrder`·`SignedOrderSwitch`·`SignedOrderResolution`이 게이트웨이와 같이 쓰는 그대로다.
- 본문의 `deviceKey`는 세션에 묶인 기기 키와 같아야 하고, `signedAtMs`는 30초 창 안이어야 한다. 기기 키가 없으면 `device_key_required`, 키가 다르거나 서명이 틀리면 `bad_signature`, 창 밖이면 `stale_signature`다.
- 재전송은 새로 서명한다. 결과 경로는 사용자가 직접 확정하는 `Resolved{by: user}`에만 서명을 요구하고(`resolution`), 그 밖의 결과에 서명을 붙이면 400이다. 엔진이 조회로 맞춘 `probe`·`fill_notice` 확정은 서명이 없다.
- 스위치는 켜고 끈 감사만 남기며 서버가 주문을 막지는 않는다. 같은 서명의 재전송은 막지 않는다.

## 멱등과 계좌 울타리

주문 의도는 `order_intents` 표(마이그레이션 `0017_order_intents_open_index.sql`)에도 담긴다. 기본 키는 `(계정, 멱등 키)`이고, 결과가 없는 의도만 색인한다(`(계정, 증권사, 증권사 계좌) WHERE result IS NULL`). 의도 기록과 감사 사건은 한 트랜잭션이다.

- 같은 키로 같은 명령을 다시 보내면 `duplicate`(감사는 늘리지 않는다), 다른 명령이면 `409 idempotency_conflict`다.
- 같은 계정·증권사 계좌에 결과 없는 의도가 하나라도 있으면 새 `Place`를 `409 unknown_pending`으로 거절한다. 정정·취소는 허용한다. 게이트웨이가 남긴 의도도 같은 표로 거울처럼 담아 같은 울타리에 든다(`/internal/v1/audit`가 먼저 표에 담고 감사를 남긴다).
- 결과는 `Accepted`·`Refused`·`Resolved`가 의도를 닫는다. `Unknown`·`Duplicate`는 감사에만 남고 의도는 열려 있다. 닫힌 의도에 같은 결과를 다시 보내면 그대로 받고, 다른 결과면 `409 result_conflict`, 모르는 키면 `404 order_intent_not_found`다.
- 의도는 24시간 창(`ORDER_LEDGER_WINDOW_MS`)만 지킨다. 그보다 오래된 행은 다음 의도 기록 때 지우고 울타리에서도 뺀다.
- 두 요청이 동시에 와도 계정 행 잠금으로 순서를 세워 `Place` 하나만 통과한다.

## 감사 사건

- `UserOrderIntent { origin, idempotencyKey, command }`: 웹·앱 의도. 게이트웨이 의도는 기존 `OrderIntent`이고 `origin`은 `gateway`로 본다.
- 결과는 기존 `OrderResult`, 스위치는 기존 `OrderSwitch`를 쓴다. 기기 키 지문이 사건에 함께 남는다.
- `GET /v1/orders/unresolved`는 감사 사슬을 최근 24시간까지 훑어 만든다. 게이트웨이용 `/internal/v1/orders/unresolved`는 `OrderIntent`만 보고 사용자 경로 의도를 섞지 않는다.

## 게이트웨이 입장권 스위치

`TIKK_API_GATEWAY`는 `on`(기본)과 `off` 둘뿐이다(그 밖의 값은 시작 때 거절). `off`면 `POST /v1/tickets`가 `aud=gw` 요청을 `503 gateway_off`("지금은 이 연결을 열 수 없습니다")로 거절한다. 거절은 서명 시각 표시를 올리지 않고 셀도 배정하지 않는다. `aud=rt` 입장권과 이미 발급된 입장권의 수명은 그대로다. 다시 `on`으로 돌리면 데이터를 건드리지 않고 바로 발급이 돌아온다. 게이트웨이 정지(G4) 단계에서만 쓰며, 켜는 조건은 게이트웨이 감사 사건 10거래일 0과 `origin=gateway` 결과 없는 의도 0이다.
