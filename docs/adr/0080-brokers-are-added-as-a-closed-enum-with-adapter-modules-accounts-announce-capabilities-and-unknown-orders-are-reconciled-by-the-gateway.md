# 증권사는 닫힌 열거형과 어댑터 모듈로 더하고, 계좌는 기능 집합을 알리며, 불확정 주문은 엔진이 조회로 맞춘다

주문 계약은 증권사 중립이다. 계좌는 `(증권사, 계좌번호)`이고 주문 명령·응답·오류 코드에 증권사 이름이 없다. 증권사 중립 상태 기계 `BrokerHealth`는 [ADR 0078](0078-kiwoom-upstream-down-is-a-gate-that-heals-itself.md)의 뼈대를 쓴다.

[ADR 0043](0043-market-source-is-one-key-of-either-broker-and-switching-drops-the-cache.md)의 "공급원은 기능을 알리고 화면은 그 집합으로 그린다"를 주문 축으로 옮긴다. 증권사 코드는 사용자 PC의 직결 엔진(`kiwoom-core`·`kis-core`·`direct-engine`)에서 돈다([ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md)). 서버에는 증권사별 어댑터가 없다([ADR 0085](0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md)).

## 정한 것

### 증권사는 닫힌 열거형이고 프로필 상수 하나로 들어온다

- `Broker` 열거형(지금 `Kiwoom`·`Kis`)에 가지를 더하고, 증권사마다 `BrokerProfile` 상수 하나(`crates/contract/src/broker_profile.rs`)와 코어 크레이트의 어댑터 모듈 하나를 둔다. 디스패치는 `match` 한 번이라 힙 할당과 가상 호출이 없다. `Broker::profile()`이 가지마다 프로필을 돌려주므로 가지를 더하고 프로필을 빠뜨리면 컴파일이 깨진다.
- 프로필은 사실만 담는다. 입력 칸(`KeyField`), 토큰 정책(`TokenPolicy`: 수명, 새 토큰이 옛 토큰을 버리는지, 재발급 최소 간격), 시크릿 보관 등급(`SecretRetention`), 허용 IP 규칙(`EgressRule`), 클라이언트 주문 ID 지원(`ClientOrderId`), 모의 구분 방식(`MockRule`), 주문 기능 집합(`TradingCapabilities`), 웹·앱 배치(`Placement`). 이름·안내 문구·로고는 프로필에 넣지 않는다. 웹이 증권사별로 따로 적고, 없으면 "안내 준비 중"과 공식 포털 링크만 보인다.
- `BROKER_PROFILES`는 ts-rs 생성 파일 `web/src/api/generated/brokerProfiles.ts`에 데이터로 내보낸다. 웹의 증권사 표와 금고의 입력 칸 검사가 이 파일만 읽는다. 증권사를 더하는 PR은 웹 파일을 건드리지 않는다.
- `KeyBundle` 검사는 프로필 `key_fields`에 있는 칸만 받는다.
- 시크릿 보관 등급이 증권사 속성이다. 키움은 `TokenOnly`, 한투는 호출마다 `appkey`·`appsecret` 헤더를 요구하므로 `PerCall`이다. `TokenOnly` 세션 타입에는 시크릿 칸이 아예 없다.

### 계좌는 기능 집합을 알린다

- `GatewayAccount.capabilities: TradingCapabilities`. 계좌 단위인 까닭은 같은 증권사라도 모의·실전, 신용 약정 여부가 계좌마다 다르기 때문이다.
- 집합은 가격 종류 `PriceKinds`, 거래소 `VenueSet`(둘 다 비트 집합이고 직렬화는 문자열 배열), 정정 규칙 `AmendRule`, 부분 취소, 신용, 체결 통보 방식 `FillNotice`다. 새 가격 종류는 어댑터가 실제로 보낼 때 함께 연다.
- 화면은 증권사 이름이 아니라 이 집합으로 주문 유형·거래소·정정 칸을 그린다. 집합 밖 명령은 엔진이 증권사에 보내기 전에 `unsupported`로 거절하고 감사에는 의도도 남기지 않는다.

### 불확정 주문은 다시 보내지 않고 엔진이 조회로 맞춘다

- 결과를 모르는 주문(`unknown`)은 같은 본문을 다시 보내지 않는다. 예외는 `ClientOrderId::Native`를 가진 증권사뿐이고, 같은 멱등 키는 늘 같은 클라이언트 주문 ID가 된다.
- 엔진(`crates/broker-core/src/reconcile.rs`)이 미체결·당일 체결을 조회해 후보가 정확히 하나면 그 주문번호로 확정하고, 두 번 연달아 없으면 `not_placed`로 확정한다. 후보가 둘 이상이거나 조회가 계속 실패하면 사람이 맞춘다. 같은 계좌의 체결 통보가 먼저 오면 그것으로 확정한다. 조회는 주문 우선순위 아래 단계라 주문을 밀어내지 않는다.
- 확정되지 않은 주문이 있는 계좌의 새 주문은 `api`가 `unknown_pending`으로 거절하고, 취소는 허용한다(위험을 줄이는 쪽). 열림·닫힘의 진실은 서버 주문 장부가 쥔다([ADR 0083](0083-the-server-order-ledger-is-the-only-truth-of-unresolved-orders-and-clients-swap-in-versioned-snapshots.md)).
- 감사 로그의 `OrderAuditResult`에 `Resolved { orderNo?, by }`가 있다. `by`는 `probe`·`fill_notice`·`user`다. 주문번호가 있으면 접수, 없으면 보내지 않은 것으로 확정된 경우다.

## 받아들인 위험

- 열거형이 닫혀 있어 증권사를 더할 때마다 `contract`와 코어 크레이트가 다시 빌드된다. 증권사는 해마다 한둘 느는 정도이고, 컴파일러가 빠뜨린 가지를 잡아 주는 쪽을 택했다.
- 프로필 값(토큰 재발급 간격, 허용 IP 요건 등) 가운데 공식 문서가 아니라 2차 자료에 기댄 것이 있다. 값을 틀리게 적어도 행동은 어댑터 코드가 정하므로 프로필은 안내와 화면용이다. 확인되지 않은 값은 `Unconfirmed` 같은 닫힌 값으로 적는다.
- 조회 대조는 후보가 둘 이상일 때 사람에게 넘긴다. 같은 종목·방향·수량·가격 주문을 연달아 낸 경우다. 이때도 같은 계좌의 새 주문은 막혀 있다.

## 고려한 대안

- **트레이트 객체 어댑터(`dyn BrokerAdapter`).** 증권사를 런타임에 꽂을 수 있으나 힙 할당과 가상 호출이 주문 경로에 들어오고, 증권사가 닫힌 집합이라 얻는 것이 없다. 성능을 설계의 첫 축으로 보는 이 저장소에서 기각했다.
- **증권사 추가를 설정 파일로 하기.** 요청 본문·응답 파서·체결 통보 해독이 증권사마다 코드라서 선언만으로 담기지 않는다.
- **불확정 주문을 다시 보내기.** 중복 주문이 나갈 수 있다. 클라이언트 주문 ID가 없는 증권사에서는 안전하지 않다.
