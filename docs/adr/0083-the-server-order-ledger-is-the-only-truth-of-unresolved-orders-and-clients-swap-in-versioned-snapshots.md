# 미해결 주문의 진실은 서버 주문 장부 하나이고, 탭과 워커는 버전 있는 장부 스냅샷을 통째로 갈아 끼운다

[ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md)는 웹 주문을 금고 출처 엔진 워커로 옮기고, `api`가 의도를 먼저 기록하며 같은 계좌에 열린 `Place`가 있으면 새 `Place`를 `409 unknown_pending`으로 막게 했다. 그 뒤 미해결 주문을 쥔 곳이 넷이 됐다. 탭의 줄·키 집합, 워커의 5단계 상태 기계와 IndexedDB 주문 저널, 서버 `order_intents` 표와 감사 사슬, 엔진 `OrderBook`의 대조 보류다. 서버만 판정하는데 나머지 셋이 순서 없이 그 판정을 흉내 내 경합마다 새 결함이 났다(PR #1532 리뷰 F51·F61~F82). 사용자가 2026-12-07 재설계 A안과 질문 Q1~Q6의 권장안을 모두 승인했다(설계: `handoffs/direct-order-desk/design.md`).

## 정한 것

### 진실은 서버 장부 하나

- 주문이 열려 있는지는 서버 **주문 장부**(`order_intents` 행의 `result IS NULL`)만 말한다.
- 계정마다 **장부 버전**(`accounts.order_version`, 마이그레이션 `0022_order_ledger_version.sql`)을 둔다. 행을 열거나 닫거나 결과를 바꾸는 트랜잭션은 이미 잡은 계정 행 잠금 안에서 1 올린다. 결과 모름(`Unknown`)·`Duplicate`처럼 행이 그대로인 기록, 중복 의도, 울타리 거절은 올리지 않는다. 24시간 창을 넘긴 행은 읽을 때 빠질 뿐이라 버전을 올리지 않는다.
- 장부를 읽거나 바꾼 응답은 **장부 스냅샷** `{version, open}`을 싣는다. `open`은 창 안의 열린 `Place`(출처 web·app·gateway)다. 대조용 `claimed`(하루 치 주문번호)는 `GET /v1/orders/ledger`에만 싣는다.
- 탭과 워커는 스냅샷을 `받은 version >= 쥔 version`일 때만 통째로 갈아 끼운다. 합치기·키별 기억·"확정한 키" 집합을 두지 않는다. 늦게 온 옛 응답은 버전이 낮아 버려진다.
- `GET /v1/orders/unresolved`도 같은 표로 만든다. 감사 사슬을 따로 훑는 두 번째 유도를 없앤다.

### 결과는 종류마다 한 곳에서 보내고, 엇갈리면 서버가 정한다

- 엔진이 안 사실(접수·거절·결과 모름·조회 확정)은 워커가, 사용자 확정(주문됨·주문 안 됨·확인했어요)은 탭이 `POST /v1/orders/result?ledger=1`로 보낸다.
- 닫힌 행에 같은 결과는 그대로 받는다. 닫힌 결과가 주문번호 없는 확정(`Resolved{orderNo 없음}`)이고 새 결과가 증권사 근거의 주문번호 있는 결과(`Accepted`, `Resolved{orderNo, by: probe|fill_notice}`)면 새 결과로 바꾸고 감사 사건을 하나 더 잇는다(규칙 3). 그 밖은 `409 result_conflict`이고 본문에 서버가 지킨 결과를 싣는다. 게이트웨이 감사 거울도 같은 규칙을 쓴다.
- [확인했어요]의 기록은 계약 그대로 `Resolved{orderNo 없음, by: user}`다. 화면만 출처에 따라 "확인함"으로 그리고, 그 기기가 뒤에 접수 결과를 보고하면 규칙 3이 주문번호를 붙인다.

### 워커 주문 저널을 없앤다

- 워커는 주문에 관해 디스크에 아무것도 쓰지 않는다. 주문 스위치 저장만 남는다. 워커가 죽은 주문은 서버 행이 열린 채 남고, 다음 워커가 스냅샷으로 엔진에 되살려 조회로 닫는다(`by: probe`).
- 의도를 기록하지 못한 주문(새 주문·정정·취소 모두)은 증권사로 보내지 않는다.

### 다른 기기의 변화는 박동에 편승한다

- `POST /v1/key-owners/beat`가 `204` 대신 `200 {orderVersion}`을 낸다. 탭은 캐시보다 높으면 장부를 한 번 읽는다. 추가 요청이 없고 다른 기기 줄 표시는 늦어도 박동 한 번(30초)이다. 판정은 지연이 없다(주문 순간 서버가 막고 응답이 캐시를 고친다).

### 경로

| 경로 | 응답 |
|---|---|
| `GET /v1/orders/ledger?results=k1,k2`(키 32개까지) | `{version, open, claimed, results:[{idempotencyKey, result}]}` |
| `POST /v1/orders/intent?ledger=1` | `200 {state, ledger, result?}`, 409 본문 `{code, message, ledger}` |
| `POST /v1/orders/result?ledger=1` | `200 {result, ledger}`, `409 result_conflict` 본문 `{code, message, ledger, result}` |

`ledger=1`이 없으면 응답은 그대로라 데스크톱 앱과 호환된다.

## 받아들인 위험

- 의도·결과 응답의 스냅샷은 쓰기 트랜잭션이 끝난 뒤 한 문장으로 읽는다. 그 사이 다른 기기의 쓰기가 끼면 더 새 스냅샷이 실린다. 버전 규칙(`>=`)상 언제나 받아들여도 되는 서버 상태라 그대로 둔다.
- 워커가 죽은 주문은 접수 답 대신 조회 확정으로 닫힌다. 감사에는 `by: probe`로 남는다.
- 다른 기기에서 연 줄은 이 기기에 최대 30초 늦게 뜬다.

## 고려한 대안

- **보고 대기열만 디스크에 남기기(Q1 B).** 저널을 되살리는 길이고 서버와 맞추는 비동기 경합이 돌아와 기각했다.
- **"확인만 함" 결과를 계약에 새로 넣기(Q2 B).** 서명 입력과 데스크톱 앱까지 바뀌어 기각했다.
- **먼저 온 결과로 고정(Q3 B).** 엇갈림에서 거짓 "주문되지 않음"이 남아 기각했다.
- **감사 불가 때 취소만 통과(Q4 B).** 감사 공백과 뒤늦은 재서명이 생겨 기각했다.
- **SSE 구독(Q5 B).** 탭당 상시 연결과 서버 알림 통로가 드문 교차 기기 표시를 위해 늘어 기각했다.

## 이 ADR이 고치는 것

- [ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md): "엔진: 멱등 장부"는 전송 중 합치기와 대조 보류만 뜻한다. 열림·닫힘과 울타리 판정은 `api` 주문 장부 하나다. 키 주인 박동 응답에 장부 버전이 실린다.
