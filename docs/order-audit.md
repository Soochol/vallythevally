# 주문 감사 사용자 경로

웹 엔진 워커와 로그인한 앱 개인 엔진이 주문을 보내기 전에 `api`에 의도를 먼저 기록하고, 결과를 뒤따라 남기고, 결과를 모르는 주문을 되살린다. 게이트웨이 경로는 그대로 두고 같은 감사 사슬에 사건을 더한다. 증권사를 부르는 일은 이 경로에 없다.

## 경로

모든 POST는 세션과 JSON 본문을 요구하며, 앱 출처와 설정된 금고 출처(`TIKK_API_VAULT_ORIGIN`)를 허용한다. 금고 출처의 사전 요청(`OPTIONS`, `content-type`·자격 증명 허용)과 본 요청 응답에는 CORS 자격 증명 헤더를 붙인다. 금고 출처가 설정에 없으면 앱 출처만 받는다. JSON 칸 이름은 camelCase다. 로그인한 앱은 계정 서버 토큰을 세션으로 바꿔 부른다(아래 「앱 세션 교환」).

| 경로 | 본문 → 응답 |
|---|---|
| `POST /v1/orders/intent` | `{order: SignedOrder, origin: web\|app}` → `200 {state: recorded\|duplicate}` |
| `POST /v1/orders/intent?ledger=1` | 같은 본문 → `200 {state, ledger: {version, open, claimed}, result?}`. 409 본문은 `{code, message, ledger}` |
| `POST /v1/orders/result` | `{idempotencyKey, result: OrderAuditResult, resolution?}` → `204` |
| `POST /v1/orders/result?ledger=1` | 같은 본문 → `200 {result, ledger}`(`result`는 서버가 지킨 결과). `409 result_conflict` 본문은 `{code, message, ledger, result}` |
| `POST /v1/orders/intents?ledger=1` | `intent` 본문의 배열(1~20건) → `200 {items, ledger}`. 항목은 `{idempotencyKey, state, result?}` 또는 `{idempotencyKey, code}`(아래 「묶음 경로」) |
| `POST /v1/orders/results?ledger=1` | `result` 본문의 배열(1~20건) → `200 {items, ledger}`. 항목은 `{idempotencyKey, result}` 또는 `{idempotencyKey, code, result?}` |
| `POST /v1/orders/send-started` | `{idempotencyKey}` → `204`. `409 order_intent_closed`, `404 order_intent_not_found`(아래 「보냄 시작 표시」) |
| `POST /v1/orders/diagnostic` | `{idempotencyKey, diagnostic}` → `204`. `404 order_intent_not_found`(아래 「결과 모름 진단」) |
| `POST /v1/orders/switch` | `SignedOrderSwitch` → `204` |
| `GET /v1/orders/ledger?results=k1,k2` | `{version, open: [{origin, idempotencyKey, command, atMs, sendStarted, unknownReported, answerLeftMs}], claimed: [orderNo], results: [{idempotencyKey, result}]}` |
| `GET /v1/orders/unresolved` | `{orders: [{origin, idempotencyKey, command, atMs, sendStarted, unknownReported, answerLeftMs}], claimed: [orderNo]}` |

`ledger=1`이 없는 응답은 예전 모양 그대로라 데스크톱 앱이 그대로 쓴다. 웹 주문 데스크는 늘 `ledger=1`로 부른다.

## 묶음 경로

- 같은 순간에 모인 의도·결과를 한 번에 보낸다. 서버는 계정 행 잠금 한 번, 트랜잭션 한 번으로 건마다 한 건 경로와 같은 판정을 하고, `items`는 보낸 순서다. 장부 스냅샷은 하나다.
- 서명·출처·자리 판정에서 걸린 건은 그 건만 `code`로 답하고 나머지는 기록한다. 기기 키가 없는 세션, 모양이 틀린 본문, 0건이나 20건 초과는 호출 전체를 거절하고 아무것도 기록하지 않는다.
- 사용자 확정(`Resolved{by: user}` 또는 `resolution`)은 묶음에서 받지 않는다. 그 건은 `invalid_request`다.
- 쓰기 제한은 호출 1번을 1건으로 센다. 묶음 경로는 늘 장부 스냅샷을 싣는다.

## 기기 서명

- 서명 입력은 `SignedOrder`·`SignedOrderSwitch`·`SignedOrderResolution`이 게이트웨이와 같이 쓰는 그대로다.
- 본문의 `deviceKey`는 세션에 묶인 기기 키와 같아야 하고, `signedAtMs`는 30초 창 안이어야 한다. 기기 키가 없으면 `device_key_required`, 키가 다르거나 서명이 틀리면 `bad_signature`, 창 밖이면 `stale_signature`다.
- 재전송은 새로 서명한다. 결과 경로는 사용자가 직접 확정하는 `Resolved{by: user}`에만 서명을 요구하고(`resolution`), 그 밖의 결과에 서명을 붙이면 400이다. 엔진이 조회로 맞춘 `probe`·`fill_notice` 확정은 서명이 없다.
- `POST /v1/orders/switch`는 열려 있는 옛 탭을 위해 남긴다. 지금 화면과 워커는 부르지 않는다([ADR 0088](adr/0088-registered-accounts-are-always-orderable-and-the-order-switch-is-removed.md)). 받으면 켜고 끈 감사만 남기며 서버가 주문을 막지는 않는다. 같은 서명의 재전송은 막지 않는다.

## 멱등과 계좌 울타리

주문 의도는 `order_intents` 표(마이그레이션 `0017_order_intents_open_index.sql`, `0020_order_intents_kind.sql`)에도 담긴다. 기본 키는 `(계정, 멱등 키)`이고, 명령 JSON의 `type`에서 생성한 `kind` 열(`place`·`amend`·`cancel`)을 둔다. 열린 `Place`만 색인한다(`order_intents_open_place`: `(계정, 증권사, 증권사 계좌) WHERE result IS NULL AND kind = 'place'`). 의도 기록과 감사 사건은 한 트랜잭션이다.

- 같은 키로 같은 명령을 다시 보내면 `duplicate`(감사는 늘리지 않는다), 다른 명령이면 `409 idempotency_conflict`다.
- 같은 계정·증권사 계좌에 **진짜 결과 모름**인 `Place`가 하나라도 있으면 새 `Place`를 `409 unknown_pending`으로 거절한다. 진짜 결과 모름은 결과 없는 `Place` 가운데 서버가 `Unknown`·`Duplicate` 보고를 받은 행(`order_intents.unknown_reported`, 마이그레이션 `0029_order_unknown_reported.sql`·SQLite `0005`)과 연 시각(`at_ms`)부터 응답 마감(`ORDER_ANSWER_LATEST_MS`, 22.15초)이 지난 행이다. 마감 전의 진행 중 주문은 막지 않는다. 새 정정·취소는 늘 허용하며, 정정·취소 행은 새 `Place`를 막지 않는다. 게이트웨이가 남긴 의도도 같은 표로 거울처럼 담아 같은 울타리에 든다(`/internal/v1/audit`가 먼저 표에 담고 감사를 남긴다).
- `Accepted`·`Refused`·`Resolved`는 모든 명령 종류의 의도를 닫고, `Duplicate`는 닫지 않는다. `Unknown`은 `Place`에서는 의도를 열어 두고 `Amend`·`Cancel`에서는 즉시 닫는다. 닫힌 의도에 같은 결과를 다시 보내면 그대로 받고, 모르는 키면 `404 order_intent_not_found`다.
- 닫힌 결과가 주문번호 없는 확정(`Resolved{orderNo 없음}`)이고 새 결과가 증권사 근거의 주문번호 있는 결과(`Accepted`, `Resolved{orderNo, by: probe|fill_notice}`)면 새 결과로 바꾸고 감사 사건을 하나 더 잇는다. 사용자 확정과 엔진 결과가 엇갈려도 거짓 "주문되지 않음"이 최종이 되지 않는다. 그 밖의 다른 결과는 `409 result_conflict`다. 게이트웨이가 보낸 결과도 같은 규칙으로 표에 담는다.

| 명령 종류 | 결과 모름(`Unknown`) 처리 | 새 `Place` 차단 | 열린 목록(`/v1/orders/unresolved`) |
|---|---|---|---|
| `Place` | 의도가 열린 채 남고 `unknownReported`가 붙음 | 같은 계좌의 새 `Place`를 `409 unknown_pending`으로 거절 | 포함 |
| `Amend`·`Cancel` | 보고 즉시 의도를 닫음 | 막지 않음 | 제외 |

- 의도는 24시간 창(`ORDER_LEDGER_WINDOW_MS`)만 지킨다. 열린 행은 연 시각(`at_ms`)이 창을 벗어나면 열린 목록과 울타리에서 빠지고, 닫힌 행은 확정 시각(`settled_at_ms`)이 창을 벗어날 때까지 주문번호(`claimed`)와 `?results` 답을 위해 남는다. 지우기는 다음 의도 기록 때 `COALESCE(settled_at_ms, at_ms)` 기준으로 한다.
- 응답 마감은 워커가 주문을 받은 때부터 엔진 답이 올 수 있는 가장 늦은 시간(`orderBudget.ts`의 `ENGINE_ANSWER_LATEST_MS`)이고, 서버와 웹이 같은 값을 쓰는지 시험이 확인한다. 결과 보고가 서버에 닿지 못한 주문은 마감 뒤에 막기 시작한다. 마감이 지나는 것만으로는 장부 버전이 오르지 않으며, 클라이언트가 스스로 계산한다. 열린 행의 `answerLeftMs`는 서버가 읽은 순간 마감까지 남은 시간(지났으면 0)이다. 클라이언트는 응답을 받은 자기 시각에 이 값을 더해 마감으로 삼아, PC 시계가 서버와 달라도 서버 울타리와 같은 답을 낸다. 이 값이 없는 응답은 `atMs`에 마감 시간을 더해 잰다.
- 동시에 온 두 `Place`는 둘 다 진행 중이면 둘 다 기록한다.

## 보냄 시작 표시

의도를 기록했다고 주문이 증권사로 나간 것은 아니다. 나가지 않은 행을 조회하면 같은 종목·수량·가격으로 따로 낸 HTS 주문의 번호가 붙을 수 있어, 서버는 행마다 "증권사로 보내기 시작했다"를 따로 남긴다(`order_intents.send_started_at_ms`, 마이그레이션 `0024_order_send_started.sql`).

- 웹 주문 엔진은 `Place`의 실제 주문 TR을 보내기 직전에만 `POST /v1/orders/send-started`를 부르고, `204`를 받기 전에는 보내지 않는다. 표시에 실패하면(`409`·`404`·연결 실패·시간 초과) 보내지 않은 주문으로 처리한다. 속도 제한 뒤 다시 보낼 때는 같은 키를 다시 표시한다. 정정·취소는 되살려 조회하지 않으므로 부르지 않는다.
- 세션·출처·CORS 규칙은 `/v1/orders/result`와 같고 기기 서명은 없다. 본문에 다른 칸이 있으면 400이다.
- 서버는 계정 행 잠금 트랜잭션에서 만료를 먼저 반영한 뒤, 결과가 없고 24시간 창 안인 행에만 표시한다. 처음 표시할 때만 장부 버전이 1 오르고, 다시 부르면 `204`에 아무것도 바뀌지 않는다. 결과가 있거나 만료된 행은 `409 order_intent_closed`, 내 계정에 없는 키는 `404 order_intent_not_found`다.
- 열린 행의 `sendStarted`가 `false`면 되살린 쪽은 주문번호 조회·체결 통보 대조 같은 자동 매칭을 하지 않고 수동 확인으로 둔다. 응답 마감이 지나면 울타리에 들고 자동으로 닫지 않는다. 뒤에 `true`로 다시 오면 보통의 조회로 넘어간다.
- 게이트웨이 감사 거울이 만드는 행은 서버가 직접 보내는 길이라 만들 때 표시를 채운다. 데스크톱 앱(`origin: app`)은 표시를 남기지 않는다. 앱은 PC의 저널로 대조하고 웹은 다른 기기의 앱 행을 조회하지 않는다.
- 마이그레이션 전에 열려 있던 행은 표시가 없어 수동 확인이 된다.

## 장부 버전과 스냅샷

[ADR 0083](adr/0083-the-server-order-ledger-is-the-only-truth-of-unresolved-orders-and-clients-swap-in-versioned-snapshots.md)을 따른다.

- `accounts.order_version`(마이그레이션 `0022_order_ledger_version.sql`)은 계정의 장부 버전이다. 의도 행이 생기거나(사용자 경로·게이트웨이 거울), 행에 처음 보냄 시작 표시가 붙거나, 열린 `Place`가 처음 결과 모름 보고를 받거나, 행이 닫히거나, 위 규칙으로 결과가 바뀌는 트랜잭션에서 계정 행 잠금 안에 1 오른다. 중복 의도, 울타리·멱등 거절, 두 번째부터의 결과 모름 보고, 같은 결과 재전송은 올리지 않는다. 열린 `Place`가 24시간 창을 벗어나면, 그 계정의 장부를 읽거나 바꾸는 트랜잭션(장부·목록 읽기, 의도·결과 기록, 보냄 시작 표시, 게이트웨이 감사 거울, 키 주인 박동)이 계정 행 잠금 안에서 그 행에 만료 표시(`order_intents.lapsed`, 마이그레이션 `0023_order_ledger_lapsed.sql`)를 하고 버전을 1 올린다. 만료 표시는 한 번뿐이라 같은 행이 버전을 두 번 올리지 않고, 표시된 행은 시계가 뒤로 가도 다시 열린 목록에 들지 않는다. 그래서 만료 전 스냅샷과 만료 뒤 스냅샷은 버전이 다르다.
- 스냅샷 `{version, open, claimed}`의 `open`은 창 안의 열린 `Place`를 `atMs`·키 순으로 담는다. 의도·결과 응답(거절 포함)의 `ledger`도 같은 모양이라, 받는 쪽은 받아들인 스냅샷의 `claimed`를 그대로 쓰고 따로 다시 읽지 않는다. `version`·`open`·`claimed`·`results`는 한 SQL 문(만료를 반영할 때는 계정 행을 잠근 한 트랜잭션)으로 읽어 서로 어긋나지 않는다. 의도·결과 응답의 스냅샷은 쓰기 뒤 한 SQL 문으로 읽으므로 그 사이 다른 쓰기가 끼면 더 새 상태가 실린다. 받는 쪽은 `받은 version >= 쥔 version`일 때만 통째로 갈아 끼운다.
- `GET /v1/orders/ledger`는 스냅샷의 세 칸에 `results`를 더해 낸다. `results`는 물은 키(쉼표로, 겹친 키는 한 번으로 세어 32개까지, 넘거나 모양이 틀리면 400) 가운데 닫힌 행의 결과다. 열린 키와 모르는 키는 빠진다. 스냅샷의 `claimed`는 24시간 안에 확정된 행(연 지 24시간이 넘었어도)의 주문번호(`Accepted`, 주문번호 있는 `Resolved`)를 닫힌 순서로 겹치지 않게 담는다.
- `POST /v1/key-owners/beat`(사용자 자리)는 `200 {orderVersion}`을 낸다. 게이트웨이 내부 박동은 `204` 그대로다.

## 감사 사건

- `UserOrderIntent { origin, idempotencyKey, command }`: 웹·앱 의도. 게이트웨이 의도는 기존 `OrderIntent`이고 `origin`은 `gateway`로 본다.
- 결과는 기존 `OrderResult`, 옛 탭의 스위치 호출은 기존 `OrderSwitch`를 쓴다. 기기 키 지문이 사건에 함께 남는다.
- `GET /v1/orders/unresolved`는 `GET /v1/orders/ledger`와 같은 표 조회로 열린 `Place`와 `claimed`를 낸다. 게이트웨이용 `/internal/v1/orders/unresolved`는 `OrderIntent` 중 열린 `Place`만 보고 사용자 경로 의도를 섞지 않는다.

## 결과 모름 진단

주문이 왜 결과 모름이 되었는지는 `OrderDiagnostic { idempotencyKey, diagnostic: {cause, elapsedMs} }` 감사 사건으로 남긴다. 장부 버전·울타리는 바꾸지 않는다. `elapsedMs`는 처음 보낸 때부터 판정까지다. 의도가 있으면 `Place`·정정·취소 모두, 결과 보고보다 먼저 닿아도 받는다. 같은 키의 같은 진단을 다시 보내면 `204`로 답하되 다시 남기지 않는다(`order_intents.diagnostics`, 마이그레이션 `0030_order_diagnostics.sql`·SQLite `0006`).

| `cause.type` | 언제 | 함께 남는 값 |
|---|---|---|
| `no_response` | 주문 요청의 연결이 끊기거나 시간이 넘었다 | `stage`(`await_response`·`read_body`), `timedOut`, `resends` |
| `unreadable_ack` | 정상 응답에서 주문번호를 읽지 못했다 | `status`, `resends` |
| `broker_fault` | 증권사가 원천 장애·일시 오류·형식 오류·미분류로 답했다 | `fault`, `status`, `resends` |
| `many_candidates` | 확인 조회에 닮은 주문이 둘 이상이라 수동으로 넘겼다 | — |
| `lookup_failed` | 확인 조회가 거듭 실패해 수동으로 넘겼다 | `code`(마지막 실패 부류), `failures` |

본문은 정해진 낱말과 숫자뿐이다. 증권사 응답 원문·문구·계좌번호·토큰은 담을 칸이 없고, 모르는 칸이 있으면 400이다. 세션 계정의 장부에 그 키의 열린 행이나 닫힌 결과가 없으면 404다. 워커는 결과 보고와 따로 보내고, 닿지 않으면 3번까지만 시도한 뒤 버린다. 이 경로는 주문 쓰기 한도를 함께 쓴다.

## 게이트웨이 입장권 스위치

`TIKK_API_GATEWAY`는 `on`과 `off`(기본, 줄이 없을 때도) 둘뿐이다(그 밖의 값은 시작 때 거절). `off`면 `POST /v1/tickets`가 `aud=gw` 요청을 `503 gateway_off`("지금은 이 연결을 열 수 없습니다")로 거절한다. 거절은 서명 시각 표시를 올리지 않고 셀도 배정하지 않는다. `aud=rt` 입장권과 이미 발급된 입장권의 수명은 그대로다. 다시 `on`으로 돌리면 데이터를 건드리지 않고 바로 발급이 돌아온다. 게이트웨이 정지(G4) 단계에서만 쓰며, 켜는 조건은 게이트웨이 감사 사건 10거래일 0과 `origin=gateway` 결과 없는 의도 0이다.

## 앱 세션 교환

`api`는 계정 서버의 Bearer 토큰(커넥터 토큰)을 받지 않는다. 로그인한 앱은 먼저 `POST /v1/session/connector`로 그 토큰을 `api` 세션으로 바꾼다.

- 요청: `Authorization: Bearer <앱의 계정 서버 토큰>`, 본문 없음. 같은 출처 검사를 거치지 않는다(앱은 브라우저가 아니다).
- `api`는 그 토큰으로 계정 서버의 `/v1/me`를 불러 `provider`와 `subject`를 얻고, 로그인 콜백과 같은 `account_for_identity`로 계정을 찾거나 만든다. 같은 `provider:subject`는 웹 로그인과 같은 계정이다.
- 응답: `200 {sessionToken, cookieName, deviceKeyBound:false}`. 앱은 `cookieName=sessionToken`을 쿠키로 보내고, 이어서 `POST /v1/device-key`로 기기 키를 묶는다.
- 감사에는 `Login{provider}`가 남는다.
- 실패: 토큰이 없거나 계정 서버가 거절(401·403)하면 `401`, 계정 서버에 닿지 못하면 `503 connector_unavailable`, 가입 상한이면 `403 account_limit`. 계정 서버 주소(`TIKK_API_ACCOUNT_SERVER_URL`)를 주지 않으면 이 경로는 `404`다.

## 앱 쪽 순서

`VALLY_API_URL`(https 또는 루프백 http의 출처)을 주고 계정 서버에 로그인한 앱만 이 경로를 쓴다. 로그인하지 않았거나 주소가 없으면 서버를 부르지 않고 PC의 저널(`order_commands`)만 쓴다.

1. 저널에 명령을 시작하고(`prepared`), 점검을 마친 뒤, **`POST /v1/orders/intent`에 기기 키로 서명한 의도(`origin: app`)를 기록한다.** 기록하지 못하면 증권사를 부르지 않고 `not_sent`로 거절한다. 서버가 `409 unknown_pending`이면 `unknown_pending`으로 거절한다. `duplicate`는 기록된 것으로 본다.
2. 증권사로 보내고 저널에 결과를 쓴 뒤 `POST /v1/orders/result`로 `Accepted`·`Refused`·`Unknown`을 남긴다. 이 보고는 주문 응답을 기다리게 하지 않고, 실패하면 다음 되살리기가 다시 보낸다.
3. 멱등 키는 `command_id`가 16자 이상이면 그대로, 짧으면 `app-order-`를 앞에 붙인 것이다.
4. 되살리기(앱을 켤 때, 로그인 상태가 바뀔 때, 대조(`reconcile`) 뒤): `GET /v1/orders/unresolved`의 `origin: app` 의도마다 이 PC의 저널을 찾는다. 확정(`accepted`·`rejected`)이면 그 결과를 보낸다. 결과 불명이 대조로 풀렸으면 `Resolved{by: probe}`(서명 없음)를 보낸다. 아직 결과 불명이거나 전송 중이면 그대로 둔다. 이 PC의 저널에 없는 의도는 다른 PC의 것일 수 있어 건드리지 않는다.
