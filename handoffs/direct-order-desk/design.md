# 직결 주문 데스크 재설계안 — 미해결 주문의 진실은 서버 주문 장부 하나

- 작업: direct-feed-policy-opus (PR #1532, 기준 HEAD 55ecb52b6a04), 사용자 결정 A안(2026-12-07)
- 상태: 제안(구현 전). 결정이 필요한 항목은 끝의 Q1~Q6.
- 범위: 브라우저 직결 주문 길(탭 · 금고 SharedWorker · api · WASM 엔진). 데스크톱 앱 주문 길은 서버 규칙만 함께 받고 코드는 건드리지 않는다.

## 0. 지금 구조가 틀리는 이유

미해결 주문을 쥔 곳이 넷이다.

| 곳 | 무엇을 쥐나 | 문제 |
| --- | --- | --- |
| 탭 `features/order/unresolved.ts` | 줄 + 모듈 변수 `settledKeys`·`manualKeys`·`outsideKeys` + 탭이 직접 읽은 `/v1/orders/unresolved` | 워커와 따로 읽고 따로 막는다(F70, F74) |
| 워커 `vault/engine/orders.ts` | `lines`(5단계 상태 기계) + IndexedDB 저널 `records`(5상태) + 서명 보관 | 저널·서버 목록·엔진 사건을 비동기로 맞춘다. "목록에 없음"을 해소로 읽는다(F51, F61~F63, F72~F78) |
| 서버 `order_intents` + 감사 사슬 | 열린 Place 행, 울타리(409 `unknown_pending`) | 실제 판정은 여기서만 한다. 그런데 목록은 감사 사슬을 따로 훑어 만든다(F41) |
| 엔진 `OrderBook` | InFlight/Done, 대조 보류(hold), 자체 울타리 | 워커가 되살리고 풀어 주는 순서에 따라 서버와 어긋난다(F51-3b, F70, F71) |

서버는 이미 멱등 키(`(계정, 멱등 키)` 기본 키)와 계좌 울타리를 한 트랜잭션으로 판정한다. 나머지 셋은 그 판정을 흉내 내는 사본인데 순서 없는 사본이라 경합마다 새 결함이 났다. 재설계는 사본을 없애거나 "버전 있는 서버 스냅샷의 캐시"로 낮춘다.

## 1. 진실의 위치와 흐름

### 1.1 규칙

- R1. 주문이 열려 있는지는 서버 주문 장부(`order_intents` 행의 `result IS NULL`)만 말한다.
- R2. 서버는 계정마다 장부 버전(`order_version`, 단조 증가)을 두고, 장부를 바꾸는 모든 트랜잭션에서 1 올린다. 장부를 읽거나 바꾼 응답은 `{version, open, claimed}` 스냅샷을 싣는다.
- R3. 탭과 워커는 스냅샷을 **통째로 갈아 끼운다**. 조건은 `받은 version >= 쥔 version` 하나다. 합치기·키별 기억·"확정한 키" 집합이 없다. 늦게 도착한 옛 응답은 버전이 낮아 버려진다.
- R4. 결과를 서버에 보내는 주체는 결과 종류마다 하나다. 엔진이 안 사실(접수·거절·결과 모름·조회 확정)은 워커가, 사용자의 확정(주문됨·주문 안 됨·확인했어요)은 탭이 `POST /v1/orders/result`로 보낸다. 사용자 확정은 워커와 엔진을 거치지 않는다.
- R5. 서로 다른 결과가 엇갈리면 서버가 정한다(§3.2). 탭·워커는 응답에 실린 "서버가 채택한 결과"만 화면에 쓴다.
- R6. 워커는 주문에 관해 디스크에 아무것도 쓰지 않는다(§1.4).

### 1.2 단계별 기록

| 단계 | 탭 | 워커(금고) | 서버 | 엔진 |
| --- | --- | --- | --- | --- |
| ① 의도 | `commandId`를 멱등 키로 `SignedOrder` 서명, 워커에 전달 | 같은 키 동시 요청만 메모리에서 합침. 주문 스위치 확인 | — | — |
| ② 의도 기록 | — | `POST /v1/orders/intent?ledger=1` 한 번(재시도 없음, 4초) | 계정 행 잠금 → 멱등·울타리 판정 → 행 삽입 + 감사 + 버전+1. 응답 `{state, ledger, result?}` | — |
| ③ 전송 | — | `recorded`일 때만: 스냅샷 적용(엔진 동기화) → `place_order`. 엔진이 `orderKey`를 실은 Place TR 호출을 내면 실행기는 `POST /v1/orders/send-started`가 204로 확정된 뒤에만 fetch한다(Q251) | 보냄 시작 표시: 계정 행 잠금 안의 조건부 UPDATE로 열린 행에 `send_started_at_ms`를 남김. 처음 표시만 버전+1, 닫힌·만료 행은 409 `order_intent_closed`, 없는 행은 404 | `OrderBook.begin` → (표시 확정 뒤) 증권사 전송. 표시가 거절되면 보내지 않은 주문으로 잊음 |
| ④ 답 | 요청의 답으로 결과를 받아 주문 내역(화면 기록)에 적음 | 엔진 `order_result`를 대기 탭에 즉시 답함(감사 대기 없음) | — | `OrderResult` 또는 결과 모름이면 `OrderUnresolved` + 대조 시작 |
| ⑤ 결과 보고 | — | 보고 대기열(메모리)이 `POST /v1/orders/result?ledger=1`. 같은 키·같은 결과는 값 비교로 한 번만. 실패는 5→60초 간격 재시도 | 행을 닫음 + 감사 + 버전+1. 응답 `{result(채택된 결과), ledger}` | — |
| ⑥ 반영 | 워커가 넘긴 스냅샷 또는 자기가 읽은 스냅샷으로 캐시 교체, `order_closed`의 결과로 확정 줄 | 스냅샷을 모든 탭 포트에 그대로 전달, 보고가 닫힌 키는 서버에 적힌 결과를 `order_closed{key, result}`로 알림, 엔진 보류 집합 동기화 | — | 닫힌 키의 대조 보류 해제 |

의도 응답별 처리(워커):

| 서버 응답 | 워커 동작 |
| --- | --- |
| `recorded` | 전송 |
| `duplicate` + 닫힌 행 | 서버에 적힌 결과를 중복 답으로 돌려줌. 보내지 않음 |
| `duplicate` + 열린 행 | "결과 확인 중"으로 답함. 보내지 않음(서버 스냅샷에 그 키가 열려 있으므로 줄·울타리는 캐시에서 나온다) |
| 409 `unknown_pending` | 거절로 답하고 응답에 실린 스냅샷을 적용. 따로 되살리기 조회를 하지 않음 |
| 409 `idempotency_conflict`, 서명 오류 | 거절로 답함 |
| 시간 초과·연결 실패 | 보내지 않았다고 답함. 대기열에 `Refused{not_connected}`를 넣어 뒤에서 보고(서버가 404면 버림, 기록됐으면 닫힘) |

### 1.3 서버 변경

스키마(마이그레이션 `0022_order_ledger_version.sql`):
- `accounts.order_version BIGINT NOT NULL DEFAULT 0`. `record_order_intent`·`record_order_result`·`record_gateway_audit`가 이미 잡는 계정 행 잠금 안에서 올린다. 추가 잠금 없음.
- `order_intents` 행 구조와 멱등 키는 그대로.

API(추가만, 기존 응답은 그대로라 데스크톱 앱과 호환):

| 경로 | 응답 |
| --- | --- |
| `GET /v1/orders/ledger?results=k1,k2`(키 32개까지, 넘으면 클라이언트가 나눠 묻는다) | `{version, open:[{origin, idempotencyKey, command, atMs, sendStarted}], claimed:[orderNo], results:[{idempotencyKey, result}]}`. `results`는 물은 키 가운데 닫힌 것의 결과다 |
| `POST /v1/orders/intent?ledger=1` | `200 {state, ledger:{version, open, claimed}, result?}`, 409 본문에도 `ledger` |
| `POST /v1/orders/result?ledger=1` | `200 {result, ledger:{version, open, claimed}}`(result는 서버가 채택한 결과), `409 result_conflict` 본문에도 `result`·`ledger` |
| `GET /v1/orders/unresolved` | 모양 그대로. 감사 사슬 훑기 대신 같은 표 조회로 만든다(서버 안의 두 번째 유도를 없앰, F41) |
| `POST /v1/key-owners/beat` | 응답에 `orderVersion` 추가(§6.3) |

- 주문 경로 응답(의도·결과·거절)의 스냅샷도 `{version, open, claimed}`다. 셋을 한 번의 읽기에서 함께 주므로 워커는 받아들인 스냅샷의 `claimed`를 그대로 엔진에 넘기고 따로 다시 읽지 않는다. 버전이 낮아 버린 스냅샷의 `claimed`는 쓰지 않는다. 버전만 보고 놓친 번호를 짐작하던 방식은 서버가 버전을 올리지 않는 같은 결과 재전송에서 틀려 버렸다(F100).
- 결과 키가 32개를 넘으면 클라이언트는 32개씩 나눠 묻고 결과를 합친다. 조용히 자르지 않는다(F103). 조각들의 버전이 모두 같을 때만 합치고, 어긋나면 전체를 다시 묻고, 세 번 다 어긋나면 그 판을 건너뛰어 다음 주기에 묻는다(F110).
- 정정·취소는 보냄 시작 표시 대상이 아니므로, 엔진에 넘긴 뒤 금고가 잠기면 결과 모름으로 답한다(보내지 않음으로 확정하지 않는다, F109).
- 24시간 창은 그대로다. 창을 넘긴 열린 행은 읽을 때 `open`에서 빠진다(쓰기가 아니라 버전은 그대로, 그래서 R3이 `>=`).

### 1.4 워커 저널: 없앤다 (Q1)

IndexedDB 주문 저널(`claimed/permitted/sent/settled/reported`)과 보관 서명을 지운다. 주문 스위치 저장만 남긴다. 저널 없이도 잃는 것이 없다는 근거:

| 워커가 죽는 시점 | 서버 상태 | 복구 |
| --- | --- | --- |
| 의도 기록 뒤, 보냄 시작 표시 전 | 행 열림, 표시 없음 | 다음 워커가 스냅샷으로 엔진에 되살리되 조회하지 않고 수동 확인으로 둠(Q251) |
| 표시 뒤, 전송 전 | 행 열림, 표시 있음 | 미체결·당일 체결 조회 → 없음 → `Resolved{주문번호 없음, by: probe}` |
| 전송 뒤, 답 전 | 행 열림, 표시 있음 | 같은 조회로 주문번호를 찾아 `Resolved{orderNo, by: probe}` 또는 수동 |
| 답 뒤, 결과 보고 전 | 행 열림 | 위와 같음. 감사에는 `by: probe`로 남는다 |
| 정정·취소 | 울타리에 들지 않음 | 행은 24시간 뒤 사라짐. 미체결은 화면이 다시 읽는다(지금과 같음) |

워커가 살아 있는 동안의 재시도는 메모리 대기열이 맡는다. 서버와 어긋날 때의 규칙은 하나다: 대기열 항목은 "보낼 POST"일 뿐 상태로 읽지 않고, 서버가 404·409를 주면 버리고 응답의 채택 결과를 따른다.

## 2. 울타리(holdsOrders)의 단일 판정

- **판정은 서버의 의도 기록 한 곳**이다(409 `unknown_pending`, 계정 행 잠금으로 직렬).
- 탭의 `holdsOrders(accountRef)`는 `캐시 스냅샷.open`에 그 계좌의 Place가 있는지 보는 순수 함수다. 단추 비활성·띠 문구에만 쓴다. 캐시가 낡아 열려 있지 않다고 보여도 주문은 서버에서 막히고, 그 409 응답이 캐시를 고친다. 탭이 막았는데 서버는 풀린 경우를 없애려고 캐시 갱신 계기를 고정한다: 자기 주문·확정의 응답, 워커가 넘긴 스냅샷, 엔진 ready, 탭이 다시 보일 때, 박동의 버전(§6.3), 열린 줄이 하나라도 있는 동안만 5초 간격 읽기.
- 엔진의 자체 울타리(`book.fence`)는 남기되 판정자가 아니다. 워커가 의도 응답의 스냅샷으로 엔진 보류 집합을 먼저 맞춘 뒤 같은 틱에 `place_order`를 넣으므로 엔진이 서버보다 엄격할 수 없다. 걸리면 결함 신호이고 결과는 거절(안전한 쪽)이다.

| 상황 | 동작 |
| --- | --- |
| 잠금 | 워커가 키를 내린다. 전송 전 주문은 보내지 않고 `Refused{not_connected}`를 보고(쿠키만 필요). 전송 뒤 주문은 탭에 결과 모름으로 답하고 서버 행은 열린 채. 탭 캐시는 금고와 무관해 그대로 |
| 해제 | 워커가 장부를 읽어 엔진을 맞춘다. ready는 이를 기다리지 않는다. 탭에 줄을 재생하지 않는다(탭은 서버 캐시를 이미 갖고 있다) |
| 워커 재기동 | 디스크 상태가 없다. 장부 읽기 → 엔진 동기화 |
| 여러 탭 | 탭마다 같은 서버 스냅샷의 캐시. 워커가 응답 스냅샷을 모든 포트에 넘겨 수 ms 안에 같아진다. 순서는 버전이 정한다 |
| 다른 기기 주문 | 서버 행이 열리면 버전이 오른다. 이 기기는 주문을 내려는 순간 409로 즉시 알고(판정), 줄 표시는 갱신 계기에 따라 늦어도 30초 안에 뜬다 |
| 다른 기기에서 해소 | 버전이 올라 캐시가 갈리고 워커가 엔진 보류를 푼다. 이 기기 엔진이 뒤늦게 낸 결과는 서버가 §3.2로 정리 |

화면 단계는 저장하지 않고 계산한다: `stage = f(서버 행, 엔진 보기)`.

| 서버 행 | 엔진 보기(워커 메모리, 표시 전용) | 화면 |
| --- | --- | --- |
| 열림 | `probing` 또는 `decided`(결과 보고 중) | 결과 확인 중 |
| 열림 | `manual` | 수동 확정 단추 |
| 열림, origin이 app·gateway | 없음 | "다른 기기에서 낸 주문입니다…" + [확인했어요] |
| 열림, origin이 web | 없음(엔진 없음·잠김) | 수동 확정 단추 |
| 닫힘(물어서 받은 결과) | — | 확정 줄 30초 |

엔진 보기는 `probing → manual → decided` 한 방향으로만 가고, 열림·닫힘을 바꾸지 못한다. 열린 지 1.5초가 안 된 행은 줄을 그리지 않아 정상 주문(수십 ms 열림)이 깜빡이지 않는다.

## 3. 엔진(WASM OrderBook)과의 관계

### 3.1 엔진의 자리

엔진은 실행기와 조회기다. `OrderBook`은 전송 중 중복 합치기와 대조 보류만 맡는다.

- 워커 → 엔진 명령: `place_order`, `set_order_switch`, 새 `sync_orders{orders, claimed, announce?}`(서버 스냅샷의 web 출처 열린 Place 집합으로 보류 집합을 맞춤: 없는 것은 되살리고, 목록에 없는 보류는 풀며, 전송 중인 키는 건드리지 않음). 장부를 새로 읽어 맞출 때는 `announce`로 이미 보류 중인 키의 단계를 다시 알리게 한다. 그 읽기의 스냅샷이 더 새 버전에 밀려 버려져도 `announce`는 다음 `sync_orders`에 싣는다(F102). 엔진이 보내기 전에 거절한 키는 보내지 않은 키로 기억해 되살리지 않고, `IdempotencyConflict`만 예외다(F106). 탭은 열린 행이 없어도 버전이 오르면 번호 없이 닫힌 최근 줄을 다시 묻는다(F101).
- 보냄 시작 표시(Q251): `orders`의 행마다 `sendStarted`가 있다. 표시가 없는 행은 되살릴 때 `OrderManual`로만 두고(울타리·수동 확정 단추는 남김) 미체결 조회·체결 통보·`claimed` 어느 것으로도 번호를 붙이지 않는다. 엔진이 보내기 전에 워커가 죽었거나 표시 왕복 중에 재기동된 행이 같은 종목·수량·가격의 다른 HTS 주문 번호를 가져가지 않게 하는 규칙이다. 같은 키가 뒤에 `sendStarted: true`로 오면 보통의 조회로 넘긴다. 표시는 Place 주문에만 남기고 정정·취소에는 남기지 않는다. 서버가 만드는 행(게이트웨이 감사 미러)은 만들 때 표시가 있다. 웹은 `resolve_order`·`revive_orders`를 더는 쓰지 않는다(데스크톱용으로 엔진에는 남김).
- 엔진 → 워커 사건: `order_result`, `order_refusal`, `order_unresolved`, `order_manual`, `order_resolved{by: probe|fill_notice}`. `order_outside_engine`은 발생 경로가 사라진다.

### 3.2 엇갈림 규칙 (F71)

서버 `record_order_result`:

1. 행이 열려 있으면 기록하고 닫는다(지금과 같음).
2. 닫힌 행에 같은 결과가 오면 그대로 받는다.
3. 닫힌 결과가 **주문번호 없는 확정**(`Resolved{orderNo 없음}`)이고 새 결과가 **증권사 근거의 주문번호 있는 결과**(`Accepted`, `Resolved{orderNo, by: probe|fill_notice}`)이면 새 결과로 바꾼다. 감사 사건을 하나 더 잇고 버전을 올린다.
4. 그 밖은 `409 result_conflict`이고 본문에 채택된 결과를 싣는다.

이 규칙으로 거짓 "주문되지 않음"이 최종 상태가 될 수 없다.
- 사용자 확정과 엔진 자동 확정이 엇갈리면 둘 다 서버로 간다. 엔진 것이 먼저면 사용자 확정은 409와 함께 "주문됨 0000222"를 받는다. 사용자 것이 먼저면 엔진 결과가 3번으로 덮는다.
- 워커에 "로컬에서 확정한 줄"이 없으므로 그 줄을 엔진 밖 주문으로 강등하는 전이 자체가 없다.
- [확인했어요]는 "주문되지 않음"으로 그리지 않는다. 다른 기기 출처 행은 "확인함"으로 보이고, 뒤에 그 기기가 접수 결과를 보고하면 3번으로 주문번호가 붙는다(Q2).

### 3.3 결과 보고는 한 곳에서 한 번 (F63)

- 엔진 사실: 워커 보고 대기열 한 곳. 키와 결과 JSON 문자열로 중복을 거른다(객체 참조 비교 없음, F77).
- 사용자 확정: 탭이 누른 순간 서명해 한 번 보낸다. 서명을 저장하지 않으므로 낡은 서명 재서명 경로가 없다. `stale_signature`면 탭이 그 자리에서 다시 서명해 한 번 더 보낸다. 기기 키 미결합(`device_key_required`)도 이 한 곳에서 처리한다(F30).
- 탭은 응답의 `ledger`로 캐시를 갈고 워커에 버전 숫자만 알린다. 워커는 서버에서 직접 읽어 엔진을 맞춘다(탭이 워커의 자료원이 되지 않음).

## 4. 타임아웃을 하나의 예산으로 (F69)

상수를 `web/src/vault/engine/orderBudget.ts` 한 파일에 두고 탭과 워커가 함께 가져다 쓴다. 부등식은 단위 시험이 지킨다.

| 상수 | 값 | 뜻 |
| --- | --- | --- |
| `ORDER_WAIT_MS` | 30,000 | 탭이 주문 답을 기다리는 전체 예산 |
| `INTENT_TIMEOUT_MS` | 4,000 | 의도 기록 한 번. 재시도 없음 |
| `SEND_DEADLINE_MS` | 5,000 | 워커 도착 뒤 이 시간이 지나면 엔진에 넣지 않음 |
| `MARK_TIMEOUT_MS` | 2,000 | 보냄 시작 표시 한 번. 전송 마감 + 다시 보냄 대기 상한이 지난 뒤에는 표시를 묻지 않고 보내지 않음 |
| `HTTP_TIMEOUT_MS` | 10,000 | 엔진의 증권사 호출(기존 값) |
| `RESOLVE_TIMEOUT_MS` | 8,000 | 탭의 사용자 확정 한 번 |
| `LEDGER_TIMEOUT_MS` | 8,000 | 장부 읽기(주문 경로 밖) |
| 보고 재시도 | 5,000 → 60,000 | 주문 경로 밖 |
| `ENGINE_READY_WAIT_MS` | 10,000 | 모듈·키 적재만. 감사 호출이 들어가지 않음 |

- 부등식: `SEND_DEADLINE + 속도 제한 재전송 대기 최대 + MARK_TIMEOUT + HTTP_TIMEOUT + 여유 2초 <= ORDER_WAIT`. 재전송 대기 최대는 구현 step에서 엔진 상수(`ORDER_RATE_LIMIT_RESENDS`=2, 창 길이)로 계산해 시험에 넣는다.
- ready는 감사와 무관하다. 워커에 "시작 중" 단계와 시작 대기열(`DESK_READY_WAIT_MS`)이 없다. 주문 스위치 값은 로컬에서 한 번 읽는 약속을 주문 경로가 기다릴 뿐이다.
- 주문 경로 안의 서버 호출은 의도 기록과 보냄 시작 표시 둘이다. 밀린 결과 보고를 주문 전에 비우는 일(F31)이 없다. 같은 계좌의 앞 주문 결과 보고가 진행 중이면 그 한 건만 끝나기를 기다린 뒤 의도를 보낸다(가짜 409 방지, 의도 예산 안).
- 탭이 30초 안에 답을 못 받으면 로컬에 줄을 만들지 않고 `GET /v1/orders/ledger?results=키`로 서버 상태를 읽는다.

## 5. 서버 감사가 일시 불가할 때 (Q4)

권장: **보내지 않는다.** 의도를 기록하지 못한 주문(새 주문·정정·취소 모두)은 증권사로 나가지 않는다. 지금 동작과 같고, 서버에 없는 주문이 생기지 않아 R1이 깨지지 않는다. 로컬 내구성으로 진행하는 길은 저널을 되살리는 것이라 택하지 않는다.

| 상황 | 동작 | 화면 문구(초안) |
| --- | --- | --- |
| 의도 기록 실패 | 전송하지 않음 | 주문을 보내지 않았습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요. |
| 접수됐는데 결과 보고가 밀림 | 접수는 그대로 보임. 서버 행이 열려 있어 그 계좌 새 주문만 막힘. 워커가 재시도 | 주문은 접수되었습니다. 기록을 마치는 중이라 새 주문은 잠시 뒤에 보낼 수 있습니다. |
| 사용자 확정 실패 | 줄과 울타리 그대로 | 확정을 기록하지 못했습니다. 잠시 뒤 다시 눌러 주세요. |
| 장부를 읽지 못함 | 마지막 캐시를 유지. 주문은 서버가 판정 | (따로 띠를 띄우지 않음) |
| 다른 기기 주문 | [확인했어요] | 다른 기기에서 낸 주문입니다. 증권사 앱에서 접수 여부를 확인한 뒤 눌러 주세요.(기존) |

문구에는 증권사 이름·"점검"·"장애"·"게이트웨이"가 없다. `web/src/lib/publicCopy.ts` 금지어 시험에 새 문구를 넣는다. 띠 문구는 캐시에서 계산하므로 울타리가 풀리면 같이 사라진다(F46).

## 6. 성능

### 6.1 주문 경로 지연 예산

기준선(docs/direct-trading.md, 2026-12-06, 200표본): 누름→엔진 전송 감사 제외 p50 1.8 / p99 8.5ms, 감사 왕복 p50 3.5 / p99 10.4ms, 감사 포함 p50 5.3 / p99 14.5ms.

| 변화 | 영향 |
| --- | --- |
| 전송 직전 `journal.put(sent)` 대기 제거(IndexedDB 쓰기 1회) | 감소 |
| `journal.put(claimed)` 제거(의도와 병렬이었음) | 대기 영향 없음, 디스크 쓰기 감소 |
| 의도 트랜잭션에 `UPDATE accounts SET order_version` 1문(이미 잠근 행) | 서버 수백 µs 이내 예상 |
| 의도 응답 본문 `{version, open, claimed}`(행 0~1개) | 수백 바이트 |
| 스냅샷 적용·엔진 동기화(동기, 보통 빈 집합) | µs |
| 보냄 시작 표시 왕복 1회(Q251, 서명 없음, 계정 행 잠금 안의 UPDATE 1문, 본문 없는 204) | 증가. `tMarkStart→tMarkEnd`로 따로 잰다 |

합격선: `direct-measure.spec.ts`(@measure, 단독 실행, 바닥 p99 ≤ 17ms 유효 회차)에서 감사 포함 누름→엔진 전송 p50 ≤ 5.3ms · p99 ≤ 14.5ms, 감사 제외 p99 ≤ 20ms. 넘으면 step 실패로 보고한다. Q251 뒤에는 감사 포함 구간이 의도 왕복과 보냄 시작 표시 왕복을 모두 담고, 감사 제외 구간은 둘을 모두 뺀다.

### 6.2 평상시 요청 수

`Place` 한 건의 서버 호출은 3번(의도·보냄 시작 표시·결과), 정정·취소는 2번(의도·결과)이다. 미해결이 없을 때 주기적 읽기는 0이다.

### 6.3 폴링도 새 구독도 아닌 편승 (Q5)

다른 기기의 변화는 판정에는 지연이 없다(주문 순간 서버가 막고 응답이 캐시를 고친다). 지연이 있는 것은 줄 표시뿐이라 새 연결을 열지 않는다.

- 권장: 키 주인 박동(`/v1/key-owners/beat`, 30초, 이미 있음)의 응답에 `orderVersion`을 싣는다. 캐시보다 높으면 장부를 한 번 읽는다. 추가 요청 0, 다른 기기 줄 표시는 늦어도 30초.
- 대안: SSE 구독 신설. 1초 안에 뜨지만 웹에는 지금 SSE 소비자가 없어 탭당 상시 연결이 하나 늘고 서버에 알림 통로(`NOTIFY`)를 더해야 한다. 드문 교차 기기 표시를 위해 상시 비용을 내는 셈이라 권장하지 않는다.

## 7. 기존 지적·재현이 불가능해지는 이유

| 지적·재현 | 지금 원인 | 새 설계에서 |
| --- | --- | --- |
| F51-1·F51-7·F61 보고 끝난 주문이 재기동 뒤 다시 뜸 | 저널 `reported` 기록을 줄로 재발행 | 저널·재생이 없다. 탭 줄은 서버 `open` 그대로라 닫힌 행은 뜰 수 없다 |
| F51-2 낡은 서명 재서명 중 수동 줄 끊김 | 서명을 저널에 보관 | 서명을 보관하지 않는다. 누를 때 서명해 탭이 직접 보냄 |
| F51-3 잠금 전 보고의 늦은 실패가 새 확정을 깸 | 워커 안 확정 대기자·세대 | 사용자 확정이 워커에 없다. 탭의 요청·응답 한 쌍 |
| F51-4·F51-4b·F63 결과 중복 전송, 엔진에 되살림 | 탭과 워커가 각각 보냄, `resolve_order`가 줄을 되살림 | 사용자 확정은 탭 한 곳. 웹은 `resolve_order`를 쓰지 않음. 엔진 보류는 서버 스냅샷으로만 생김 |
| F51-5·F50·F62 잠금 사이 풀린 주문이 해제 뒤 재생, 풀림 미통지 | 워커 `openLines` 재생과 탭 장부의 이중 관리 | 워커가 탭에 줄을 재생하지 않음. 탭 캐시는 금고 잠금과 무관한 서버 스냅샷 |
| F69 ready가 감사 15초를 기다려 10초에 포기, 시작 대기열 10초 탈락 | ready ← 데스크 start ← 감사 | ready와 감사가 분리. 시작 대기열 없음. 예산 한 파일 |
| F70 탭이 먼저 막아 409 되살리기가 안 일어나고 확정이 거절돼 교착 | 탭 울타리가 판정, 확정이 데스크 줄에 의존 | 판정은 서버. 확정은 서버 행만 있으면 됨(데스크 줄 불필요) |
| F71 엇갈림으로 거짓 "주문되지 않음" | 로컬 확정 줄의 강등 + 주문번호 없는 보고 | 로컬 확정 줄 없음 + 서버 규칙 3(증권사 근거가 덮음) |
| F72 `reported`를 `settled`로 덮어 재방송 | 저널 기록 덮어쓰기 | 덮어쓸 기록이 없음. 닫힘은 서버 행 |
| F73 `flushSettled`/되살리기 순서로 유령 줄·영구 울타리 | 시작 때 두 비동기의 경합 | 시작 때 비울 것도 되살릴 순서도 없음. 버전 스냅샷 하나를 적용 |
| F74 조회 중 새 주문을 "없음"으로 오판해 `order_cleared` | 순서 없는 목록에서 부재 추측, `settledKeys` 영구 등록 | 새 주문의 의도 응답 버전이 더 높아 옛 조회는 버려짐. `order_cleared`·`settledKeys` 삭제 |
| F75 세대 검사 누락 3건 | await마다 세대 확인이 필요한 구조 | 주문 경로의 서버 await는 의도 기록과 보냄 시작 표시 둘이고, 각각 뒤에 `aborted`를 확인. 보고 대기열의 사실은 세대와 무관하게 참 |
| F77 참조 비교로 중복 POST | 역직렬화된 기록 비교 | 값(문자열) 비교, 역직렬화 없음 |
| F78 닫힘 기록 없어 되살림 | 닫힘을 로컬 기록에서 유도 | 닫힘은 서버만 말함 |
| F79 1,066줄 혼재 | 한 파일 | 감사 경계·장부 캐시·보고 대기열·데스크·예산으로 분리(각 300줄 안팎 목표) |
| F81 24시간 정리가 활성 줄 기록 삭제 | 로컬 저널 정리 | 저널 없음. 창은 서버가 적용 |
| F26 보고 성공 전 울타리 해제 | 방송이 먼저 | 울타리는 서버 스냅샷으로만 풀림 |
| F31 주문 경로에서 밀린 보고 직렬 대기 | `flushSettled`가 경로 안 | 경로 안 서버 호출은 의도 하나 |
| F40 시작 중 스위치·주문 순서 | 시작 대기열 | 대기열 없음 |
| F46 재시도 문구 잔존 | 문구를 글자로 판별 | 띠는 캐시에서 계산 |
| F41 서버 표와 감사 사슬의 두 유도 | 목록을 사슬에서 따로 만듦 | 목록·울타리 모두 같은 표, 같은 트랜잭션 |

기존 Vitest(F51-1~F51-7, F50, F61~F68)는 대상 코드가 사라지므로 지우고, 같은 시나리오를 새 불변식 시험으로 옮긴다: (a) 캐시 = 마지막 최고 버전 스냅샷, (b) 사용자 확정 1클릭 = 결과 POST 1회, (c) 엇갈림 양방향에서 최종 결과가 주문번호 있는 쪽, (d) 잠금·해제·재기동 뒤 탭 줄 = 서버 `open`, (e) ready가 감사 응답 없이 뜸, (f) 낮은 버전 응답 무시.

## 8. 구현 단계

구현 위치: **#1532 브랜치 위**(Q6). 사용자 주문 감사 경로(`crates/api/src/orders_user.rs`, `order_intents`)가 main에 없고 #1532에만 있어 따로 떼어 낼 수 없다.

| 트랙 | PR → step 순서 | 앞 step 의존 | touch-set(파일·glob) | 순차/병렬 |
| --- | --- | --- | --- | --- |
| ledger | #1532 → s1 서버 장부(버전·스냅샷·규칙 3·박동 버전·`unresolved` 표 조회) + ADR 0083·GLOSSARY·`docs/order-audit.md` | — | `crates/api/migrations/0022_*.sql`, `crates/api/src/orders_user.rs`, `crates/api/src/key_owner.rs`, `crates/api/src/error.rs`, `crates/api/src/store/**`, `crates/api/tests/orders_*.rs`, `crates/contract/src/{orders_user,audit,key_owner}.rs`, `web/src/api/generated/contract/**`, `docs/order-audit.md`, `docs/adr/0083-*.md`, `GLOSSARY.md` | 순차 |
| ledger | s2 엔진 `sync_orders` | s1(스냅샷 모양) | `crates/direct-engine/**` | 순차 |
| ledger | s3 새 순수 모듈 + 시험(런타임 미연결): 감사 경계·장부 캐시·보고 대기열·예산·단계 계산 | s1 | `web/src/vault/engine/{orderAudit,orderLedger,orderReporter,orderBudget}*.ts`, `web/src/features/order/orderStage*.ts` | 순차 |
| ledger | s4 교체: 워커 데스크·포트 규약·탭 캐시·확정 경로·문구, 옛 `orders.ts`·주문 저널 삭제, 단위·e2e | s2, s3 | `web/src/vault/engine/**`, `web/src/vault/{store,protocol,main}.ts`, `web/src/feed/{enginePort,start}*.ts`, `web/src/feed/direct/keyOwner*.ts`, `web/src/gateway/{orders,transport,unresolvedWatch,start}*.ts`, `web/src/features/order/{unresolved*,Unresolved*,useOrderWrites}.ts*`, `web/src/lib/publicCopy*.ts`, `web/e2e/{direct-orders,direct-unknown,direct-full,vault-engine-orders}.spec.ts` | 순차 |
| ledger | s5 지연 재측정(@measure) + `docs/direct-trading.md` 갱신 | s4 | `docs/direct-trading.md`, `web/e2e/direct-measure.spec.ts` | 순차 |
| caddy | #1532 → s1 설치 스크립트(F64·F76·F80·F82): 반영 순서, 실패 시 Caddy까지 되돌림, 실제 파일 비교, 소켓 생존 확인 | — | `deploy/multiuser-install`, `deploy/multiuser/Caddyfile`, `scripts/test-multiuser-install.py`, `docs/direct-rollout.md` | ledger와 병렬 |

- 두 트랙의 touch-set은 겹치지 않는다. 공용(hot) 파일은 `GLOSSARY.md` 하나이고 ledger 트랙만 건드린다. `OrderWindow.tsx`는 건드리지 않는다.
- 검사: s1 `cargo test -p api -p contract`·clippy, s2 `cargo test -p direct-engine`, s3 web 검사, s4 web 검사 + e2e(direct-orders, direct-unknown, direct-full, vault-engine-orders), s5 @measure 단독 실행. 실제 키움 호출 없음(합성 transport), `cargo fmt` 없음.
- 승인 뒤 선언:

```
python3 /home/dev/.gemini/antigravity-cli/skills/bolt/bolt.py plan --task direct-feed-policy-opus \
  --track ledger:5 --track-touch 'ledger=crates/api/migrations/0022_*.sql,crates/api/src/orders_user.rs,crates/api/src/key_owner.rs,crates/api/src/error.rs,crates/api/src/store/**,crates/api/tests/orders_*.rs,crates/contract/src/orders_user.rs,crates/contract/src/audit.rs,crates/contract/src/key_owner.rs,web/src/api/generated/contract/**,crates/direct-engine/**,web/src/vault/engine/**,web/src/vault/store.ts,web/src/vault/protocol.ts,web/src/vault/main.ts,web/src/feed/enginePort*.ts,web/src/feed/start.ts,web/src/feed/direct/keyOwner*.ts,web/src/gateway/orders*.ts,web/src/gateway/transport*.ts,web/src/gateway/unresolvedWatch*.ts,web/src/gateway/start.ts,web/src/features/order/unresolved*,web/src/features/order/Unresolved*,web/src/features/order/orderStage*,web/src/features/order/useOrderWrites.ts,web/src/lib/publicCopy*.ts,web/e2e/direct-orders.spec.ts,web/e2e/direct-unknown.spec.ts,web/e2e/direct-full.spec.ts,web/e2e/direct-measure.spec.ts,web/e2e/vault-engine-orders.spec.ts,docs/order-audit.md,docs/direct-trading.md,docs/adr/0083-*.md,GLOSSARY.md' \
  --track caddy:1 --track-touch 'caddy=deploy/multiuser-install,deploy/multiuser/Caddyfile,scripts/test-multiuser-install.py,docs/direct-rollout.md'
```

## 9. 결정이 필요한 항목

- Q1. 워커 주문 저널(IndexedDB)을 **A 완전히 없앤다(권장)** / B 결과 보고 대기열만 디스크에 남긴다. A의 대가: 워커가 죽으면 그 주문은 접수 답 대신 조회 확정(`by: probe`)으로 닫힌다.
- Q2. [확인했어요]의 기록: **A 계약은 그대로(`Resolved{주문번호 없음, by: user}`) 두고 화면만 출처에 따라 "확인함"으로 그리며 규칙 3으로 뒤늦은 접수 결과가 덮게 한다(권장)** / B 계약에 "확인만 함" 결과를 새로 넣는다(서명 입력·데스크톱 앱까지 바뀜).
- Q3. 서버 규칙 3(증권사 근거의 주문번호 있는 결과가 주문번호 없는 확정을 덮음)을 **A 넣는다(권장)** / B 먼저 온 결과로 고정한다(엇갈림에서 거짓 "주문되지 않음"이 남을 수 있음).
- Q4. 감사 불가 때 **A 새 주문·정정·취소 모두 보내지 않는다(권장, 지금과 같음)** / B 취소만은 통과시킨다(감사 공백이 생길 수 있고 뒤늦은 기록에 재서명이 필요).
- Q5. 다른 기기 변화 반영: **A 박동 응답에 버전 편승, 표시 지연 최대 30초(권장)** / B SSE 구독 신설(1초 안, 탭당 상시 연결 1개).
- Q6. 구현을 **A #1532 브랜치 위 step으로(권장)** / B 다른 방식. #1532의 리뷰 회차는 상한(4/4)에 닿아 있어 step별 리뷰 회차를 어떻게 셀지는 오케스트레이터가 정한다.
