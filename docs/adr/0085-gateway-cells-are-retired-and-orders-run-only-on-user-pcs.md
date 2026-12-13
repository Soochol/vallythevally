# 게이트웨이 셀은 없고 주문은 사용자 PC에서만 나간다

[ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md)가 주문·계좌 조회·내 종목 실시간을 사용자 PC의 직결 엔진으로 옮겼고, [ADR 0083](0083-the-server-order-ledger-is-the-only-truth-of-unresolved-orders-and-clients-swap-in-versioned-snapshots.md)의 서버 주문 장부가 불확정 주문의 진실을 쥔다. 그래서 서버에는 게이트웨이 셀이 없다.

## 정한 것

### 서버에 게이트웨이 셀이 없다

- 저장소에 `broker-gw` 크레이트, `tikk-gw@.service` 유닛, 게이트웨이 배포 스크립트 단계가 없다. `deploy/multiuser/api.env.example`은 `TIKK_API_GATEWAY=off`로 `gw` 입장권을 발급하지 않는다. `TIKK_API_INTERNAL_TOKEN`은 운영 내부 경로·`tikk-watch`용으로만 쓴다.
- 환경 변수로 서버 게이트웨이 주문을 되살리는 길은 없다.
- 웹 모으기 다일 임대(`LeaseToGateway` 봉투, `AccumulateScheduler` → 게이트웨이 실행)는 쓰지 않는다. 모으기는 엔진 워커가 실행한다([ADR 0086](0086-desktop-app-opens-the-web-ui-and-wasm-engine-while-the-shell-only-bridges-login-kis-and-updates.md)).

### 주문과 불확정 대조는 사용자 PC에서만 실행한다

- 주문, 계좌 조회, 계좌 실시간, 불확정 대조는 사용자 PC의 직결 엔진(웹 금고 출처의 `engine-wasm`)만 수행한다.
- 불확정 주문의 열림·닫힘과 계좌 울타리(`409 unknown_pending`)의 진실은 `api`의 서버 주문 장부(`order_intents`, ADR 0083)가 쥔다.
- 서버는 공용 시세 평면(`feed-hub`, `rt.tikk.trading`), 공용 조회 평면(`collector`, `shared-reads`), 계정·문서·주문 장부 평면(`tikk-api`, `tikk.trading`)과 별도 출처 정적 금고(`vault.tikk.trading`)로만 나뉜다.

### 저장된 이름은 남긴다

- 계정의 셀 배정 열, `accumulate_leases` 표, 감사·주문 기록에 저장된 이름(`origin = gateway`, `place = gateway`, `broker_connected` 등)은 과거 감사 기록 해석과 스키마 호환을 위해 남긴다.

## 받아들인 위험

- **설정 되돌리기 없음**: 환경 변수만으로 게이트웨이 주문을 되살릴 수 없다. 되돌리려면 git revert와 배포가 필요하다.

## 고려한 대안

- **게이트웨이 셀을 `drain` 상태로 유지**: 쓰지 않는 크레이트, 유닛, 인증서 갱신 절차, 공격 표면만 남아 기각했다.
- **DB 저장 이름과 열을 함께 삭제**: 옛 감사 기록 해석이 깨져 기각했다.

## 대체한 것

- 서버 게이트웨이 계좌·주문 평면(`gw.tikk.trading`, `gw` 입장권, 키 봉투, 게이트웨이 키 임대, 출구 IP)을 대체한다. 공용 시세 평면, 계정·문서 평면, 금고 출처의 별도 출처 키 보관·동기화는 남는다.
- [ADR 0080](0080-brokers-are-added-as-a-closed-enum-with-adapter-modules-accounts-announce-capabilities-and-unknown-orders-are-reconciled-by-the-gateway.md)의 게이트웨이 어댑터·셀 재기동 복구를 대체한다. 닫힌 `Broker` 열거형, `BrokerProfile`, `TradingCapabilities`, 조회 대조 원칙은 사용자 PC 직결 엔진과 `api` 주문 장부([ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md), ADR 0083)가 이어받는다.
