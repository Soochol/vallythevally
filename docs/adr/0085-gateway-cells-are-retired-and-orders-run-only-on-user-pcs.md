# 게이트웨이 셀은 퇴역했고 주문은 사용자 PC에서만 나간다

[ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md)가 주문·계좌 조회·내 종목 실시간을 사용자 PC의 직결 엔진으로 옮기면서, 서버 게이트웨이(`broker-gw`)는 G0~G5 단계를 거쳐 내리기로 정했다. 직결 전환과 [ADR 0083](0083-the-server-order-ledger-is-the-only-truth-of-unresolved-orders-and-clients-swap-in-versioned-snapshots.md)의 서버 주문 장부가 자리 잡으면서 서버 게이트웨이 셀과 설정 기반 되돌리기를 끝내고 코드를 지운다.

## 정한 것

### 게이트웨이 셀과 배포·유닛을 제거한다

- `crates/broker-gw`, `tikk-gw@.service`, `gw.env.example`, `deploy/multiuser-build`의 `-p broker-gw`, `deploy/multiuser-install`의 `tikk-gw` 서비스·메타 태그(`tikk-gw`)·`TIKK_WEB_GW`·`TIKK_DIRECT=off`·`vault-csp-gateway`, `deploy/multiuser/api.env.example`의 `TIKK_API_GATEWAY_INTERNAL_URL`·`TIKK_GW_INTERNAL_TOKEN` 참조를 제거하고 `TIKK_API_GATEWAY=off`를 명시한다(`TIKK_API_INTERNAL_TOKEN`은 운영 내부 경로·`tikk-watch`용으로만 유지). `deploy/multiuser-install`은 잔존 `tikk-gw` 사용자 유닛을 중지·비활성화하고, `deploy/systemd/tikk-watch` 감시 목록에서도 `tikk-gw.service`를 뺀다.
- 서버 게이트웨이를 다시 켜는 설정 되돌리기(`TIKK_DIRECT=off` + 셀 재기동)는 없앤다. 직결 주문을 되돌리려면 git revert PR과 배포가 필요하다.
- [ADR 0065](0065-multi-day-lease-keeps-a-sealed-broker-key-that-only-gateway-cells-open-for-signed-accumulate-rules.md)의 웹 모으기 다일 임대(`LeaseToGateway` 봉투, `AccumulateScheduler` → 게이트웨이 실행)는 쓰지 않는다.

### 주문과 불확정 대조는 사용자 PC에서만 실행한다

- 주문, 계좌 조회, 계좌 실시간, 불확정 대조는 사용자 PC의 직결 엔진(웹 금고 출처의 `engine-wasm`과 데스크톱 앱의 개인 엔진)만 수행한다.
- 불확정 주문의 열림·닫힘과 계좌 울타리(`409 unknown_pending`)의 진실은 `api`의 서버 주문 장부(`order_intents`, [ADR 0083](0083-the-server-order-ledger-is-the-only-truth-of-unresolved-orders-and-clients-swap-in-versioned-snapshots.md))가 쥔다.
- 서버는 공용 시세 평면(`feed-hub`, `rt.tikk.trading`), 공용 조회 평면(`collector`, `shared-reads`), 계정·문서·주문 장부 평면(`tikk-api`, `tikk.trading`)과 별도 출처 정적 금고(`vault.tikk.trading`)로만 나뉜다.

### 두 차례로 나눠 지우고 저장된 이름은 남긴다

- **1차(`gw-retire`)**: `broker-gw` 크레이트, systemd 유닛, 배포 스크립트, 게이트웨이 운영 문서를 제거한다.
- **2차(`gw-retire-b`)**: 웹(`web/src/gateway/`의 죽은 소켓·워커 경로), 금고 게이트웨이 모드, `Caddyfile`의 `gw.` 호스트, `api`·`contract`의 게이트웨이 전용 경로와 타입, `deploy/gw-stop`을 제거한다. 1차와 2차 사이에는 직결 모드에서 `runtimeKindOf`가 `closed`로 고정되고, `api`는 `TIKK_API_GATEWAY=off`(및 `TIKK_API_GATEWAY_INTERNAL_URL` 제거)로 `gw` 입장권을 발급하지 않으며 내부 `HttpGateway` 클라이언트를 만들지 않으므로 죽은 코드가 실행되지 않는다.
- **DB와 저장된 이름**: `accumulate_leases` 표, 계정의 셀 배정 열, 감사·주문 기록에 저장된 이름(`origin = gateway`, `place = gateway`, `broker_connected` 등)은 과거 감사 기록 해석과 스키마 호환을 위해 남긴다.

## 받아들인 위험

- **설정 되돌리기 상실**: 1차 머지 뒤에는 환경 변수만으로 게이트웨이 주문을 되살릴 수 없다. 장중 확인을 통과한 뒤 머지하고, 이상이 있으면 revert PR로 되돌린다.
- **중간 상태**: 1차와 2차 사이에 웹·`api`·`contract`에 죽은 게이트웨이 코드와 일부 문서 링크가 잠시 남는다.

## 고려한 대안

- **게이트웨이 셀을 `drain` 상태로 유지**: 쓰지 않는 크레이트, 유닛, 인증서 갱신 절차, 공격 표면만 남아 기각했다.
- **DB 저장 이름과 열을 1차에서 함께 삭제**: SQLite 전환 작업과 스키마가 겹치고 옛 감사 기록 해석이 깨져 기각했다.

## 대체하는 것

- [ADR 0060](0060-multi-user-service-splits-three-planes-with-gateway-cells-and-a-separate-vault-origin.md): 계좌·주문 평면(`broker-gw` 셀, `gw.tikk.trading`, `gw` 입장권, 키 봉투, 게이트웨이 키 임대, 출구 IP)과 데스크톱 껍데기의 `gw.` 연결 결정을 대체·퇴역한다. 공용 시세 평면, 계정·문서 평면, 금고 출처의 별도 출처 키 보관·동기화는 남는다.
- [ADR 0080](0080-brokers-are-added-as-a-closed-enum-with-adapter-modules-accounts-announce-capabilities-and-unknown-orders-are-reconciled-by-the-gateway.md): "불확정 주문은 다시 보내지 않고 게이트웨이가 조회로 맞춘다"와 게이트웨이 어댑터·셀 재기동 복구 결정을 대체한다. 닫힌 `Broker` 열거형, `BrokerProfile`, `TradingCapabilities`, 조회 대조 원칙은 사용자 PC 직결 엔진과 `api` 주문 장부([ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md), [ADR 0083](0083-the-server-order-ledger-is-the-only-truth-of-unresolved-orders-and-clients-swap-in-versioned-snapshots.md))가 이어받는다.
