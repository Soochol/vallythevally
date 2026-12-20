# 등록해 연결한 계좌는 늘 주문할 수 있고 주문 스위치를 없앤다

> **후속 결정:** 로컬 서버(`crates/server`)의 주문 사용 스위치(`kiwoom-orders.json`)와 `trading/` 모듈도 제거되었다. 주문은 사용자 PC 직결 엔진([ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md), [ADR 0085](0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md))으로만 실행한다. 1억 원 이상 주문 확인은 주문 전 확인을 켰을 때만 묻는다([ADR 0117](0117-the-high-value-order-check-shows-only-when-order-confirmation-is-on.md)).

직결 주문에는 브라우저마다 하나인 주문 스위치가 있었다. 기본은 꺼짐이고, 켤 때 계좌번호 끝 2자리를 확인했다. 워커와 엔진이 두 겹으로 막았고 서버는 켬·끔을 감사에 남기기만 했다. "주문 켜기"는 없다. 증권사 키를 등록해 연결한 것이 곧 그 계좌로 주문하겠다는 뜻이다.

## 정한 것

- 직결(웹·데스크톱 앱)에서 연결된 계좌는 늘 주문할 수 있다. 주문 스위치, 켤 때의 끝 2자리 확인, 저장된 켬·끔 값은 없다.
- 엔진과 워커는 스위치를 보지 않는다. 모으기 실주문도 스위치를 읽지 않는다. 키 주인이 아니거나 계좌를 모르면 건너뛰는 규칙은 그대로다.
- 금고 IndexedDB에 남은 `engineOrderSwitch`는 금고를 열 때 지운다. 옮길 값은 없다.
- 그대로 두는 안전장치: 고액 주문 확인, 1회 한도, 결과를 모르는 주문이 있을 때의 이중 주문 잠금, 웹에서 주문할 수 없는 증권사 계좌의 잠금, 연결 끊김·IP 거절·키 주인 없음 거절.
- 서버의 `POST /v1/orders/switch`, 감사 사건 `OrderSwitch`, 계약 타입(`SignedOrderSwitch`, `order_switch_off` 등)은 남긴다. 감사 로그는 덧붙이기 전용이고, 열려 있는 옛 탭이 이 경로를 부를 수 있다.
- 로컬 서버(`crates/server`)의 주문 사용 스위치는 이 결정에서 바꾸지 않는다. 운영자 서버 은퇴 뒤 로컬 모드와 함께 지운다.

## 받아들인 위험

- 키를 등록한 브라우저를 다른 사람이 쓰면 추가 확인 없이 주문할 수 있다. 금고 잠금과 고액 주문 확인이 남는 막이다.
- 한 번에 모든 주문을 멈추는 화면 스위치가 없다. 멈추려면 키를 "쓰지 않기"로 두거나 지우고, 모으기는 전역 일시정지를 쓴다.
- 배포 전에 열린 옛 탭은 새로 고치기 전까지 스위치를 보일 수 있다.

## 고려한 대안

- **스위치를 두고 확인 절차만 줄이기.** 끝 2자리 확인이 실패의 원인이었고, 스위치가 있는 한 "켜져 있는지"를 두 겹의 코드와 저장값이 계속 맞춰야 해 기각했다.
- **로컬 서버의 스위치까지 함께 없애기.** 계좌 참조를 처음 저장하는 시점과 같은 계좌의 두 키를 막는 규칙이 켜기에 묶여 있어 다시 정해야 하고, 곧 지울 코드라 기각했다.

## 이 ADR이 고치는 것

- [ADR 0029](0029-order-window-sends-cash-limit-orders.md): "켜기" 절은 로컬 서버에만 남는다.
- [ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md): 엔진의 주문 안전장치에서 주문 스위치를 뺀다.
- [ADR 0083](0083-the-server-order-ledger-is-the-only-truth-of-unresolved-orders-and-clients-swap-in-versioned-snapshots.md): 워커의 주문 스위치 저장도 없어진다.
