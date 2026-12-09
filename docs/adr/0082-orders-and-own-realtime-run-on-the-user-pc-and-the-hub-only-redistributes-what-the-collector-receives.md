# 주문·계좌·내 종목 실시간은 사용자 PC의 직결 엔진이 하고, 서버는 사용자 키를 받지 않으며, 공용 실시간은 수집기가 받은 것만 허브가 나눠 준다

- (2026-12-07 개정) "앱은 개인 엔진(네이티브)이 맡는다"는 "앱도 금고 출처의 엔진 워커(WASM)가 맡는다"로 바뀐다. 코어 층의 `server/src/engine_host.rs`는 앱의 호스트가 아니다. "로그인하지 않은 앱은 PC에만 기록한다"는 없어진다. 한투는 앱에서 한투 다리를 지나 직결하고, 앱의 한투 키는 시세에 쓰지 않는다. [ADR 0086](0086-desktop-app-opens-the-web-ui-and-wasm-engine-while-the-shell-only-bridges-login-kis-and-updates.md).
- (2026-12-08 개정) 엔진의 주문 안전장치에서 "주문 스위치"를 뺀다. [ADR 0088](0088-registered-accounts-are-always-orderable-and-the-order-switch-is-removed.md).

[ADR 0060](0060-multi-user-service-splits-three-planes-with-gateway-cells-and-a-separate-vault-origin.md)은 사용자 키로 하는 일(토큰, 계좌, 주문)을 서버의 게이트웨이 셀에 두고, 공용 실시간은 운영자 키 풀로 `feed-ingest`가 받아 허브가 나누게 했다. 사용자가 2026-12-05 직결 계획(`direct-feed-policy-opus`, 3판)을 승인하면서 두 가지를 정했다. 주문·계좌·내 종목 실시간은 사용자 PC에서 증권사로 직접 가고 서버는 사용자 키를 받지 않는다. 서버의 운영자 키는 모두 수집기로 보내고, 허브는 수집기가 이미 받은 실시간만 나눠 준다. 사용자는 설계에서 성능을 가장 중요하게 본다. 게이트웨이 홉을 없애 주문 경로를 줄이고, 수집기 쓰기 경로는 허브 때문에 느려지지 않게 하는 것이 두 결정의 공통 조건이다.

[ADR 0080](0080-brokers-are-added-as-a-closed-enum-with-adapter-modules-accounts-announce-capabilities-and-unknown-orders-are-reconciled-by-the-gateway.md)의 닫힌 열거형·프로필·기능 집합은 그대로 쓴다. 이 ADR은 그 코드가 도는 자리를 게이트웨이에서 사용자 PC의 엔진으로 옮긴다.

## 정한 것

### 직결

- 키 사용자의 주문·계좌·내 종목 실시간은 사용자 PC에서 증권사로 직접 간다.
- 웹은 `vault.` 출처의 엔진 워커(SharedWorker 안의 WASM)가, 앱은 개인 엔진(네이티브)이 맡는다. 둘은 같은 Rust 코어를 쓴다.
- 코어 층은 `broker-core` → `kiwoom-core`·`kis-core` → `direct-engine`(sans-IO) → `engine-wasm`·`server/src/engine_host.rs`다. 토스·DB·LS 코어는 계좌가 생길 때까지 홀딩이다.
- 코어는 `tokio`·`reqwest`·`Instant`를 쓰지 않고 시각을 입력으로 받는다. 시크릿과 토큰은 엔진 메모리에만 있고 엔진 밖 메시지 타입에는 그 칸이 없다.
- ADR 0080의 닫힌 열거형·`match` 한 번 디스패치는 그대로다. 트레이트 객체는 쓰지 않는다.

### 증권사 배치

- `BrokerProfile.placement`에 웹과 앱이 어떻게 붙는지 적는다(`web: Direct | None`, `app: Direct`).
- 키움은 웹·앱 모두 직결이다.
- 한투는 웹에서 주문하지 않고 앱에서만 직결한다. 웹의 한투 키는 시세를 허브로 받는다. 웹의 한투 계좌는 "앱 전용 계좌"로, 호가·시세는 보이고 주문 단추만 막힌다.

### 주문 안전장치 분담

- 엔진: 주문 스위치, 멱등 장부, 한도 창과 재전송, 기능 집합 사전 거절, 불확정 대조.
- `api`: 기기 서명, 의도 기록 먼저, 멱등 충돌(`idempotency_conflict`), 기기 사이 계좌 울타리 `unknown_pending`, 주문 출처 `origin`(web·app·gateway). 결과 모름으로 열려 있을 수 있는 것은 새 주문(`Place`)뿐이며, 같은 계좌에 열린 `Place`가 있을 때만 새 `Place`를 `409 unknown_pending`으로 거절한다. 정정·취소(`Amend`·`Cancel`)는 새 주문을 막지 않으며 결과 모름(`Unknown`)이 기록되면 즉시 닫힌다.
- 로그인한 앱은 서버 기록을 먼저 남기고, 서버가 멈추면 주문도 멈춘다. 로그인하지 않은 앱은 PC에만 기록한다.
- 주문 경로의 `api` 왕복 수는 지금과 같고 게이트웨이 홉이 빠진다.

### 키 주인

- 한 키를 동시에 쓰는 기기는 하나다. 세 겹으로 지킨다.
  1. 같은 브라우저 안은 Web Lock.
  2. `api`의 키 주인 표. 키 지문, claim, 30초 beat, 90초 지나면 낡음, release, 자리(`place`: web·app·gateway).
  3. 인증 실패(8005) 뒤 자동 재발급 금지.

### 키 = 계좌(키움)

- 키움은 계좌 하나에 앱키 하나다. 직결 자리(키당 198)를 늘린다는 것은 계좌를 늘린다는 뜻이다.
- 쓸 수 있는 키는 모두 자동으로 쓰고, 기기마다 "이 키 쓰지 않기"만 둔다. 시세 키 고르기는 없다. 쓰지 않는 키는 그 기기에서 토큰을 받지 않으므로 다른 기기가 주인이 될 수 있다.
- IP 등록은 사용자의 모든 키에 한 번에 적용된다. 그래서 8050(지정단말기 인증 실패)은 PC 단위로 처리한다. 그 PC의 직결을 모두 멈추고 키 몫을 다른 키로 옮기지 않으며, IP 등록을 안내한다. 여러 PC를 쓰면 PC마다 IP를 같은 목록에 더한다.
- 공인 IP 확인은 기존 `api.ipify.org`(IPv4)를 쓴다. 새 DNS를 두지 않는다.
- 앱에서 키움 키와 한투 키가 함께 있으면 키움 키 풀을 시세에 쓰고 한투 키는 키움 키가 없을 때만 시세에 쓴다. 두 증권사를 섞지 않는다.

### 공용 실시간 = 수집 탭

- 서버의 운영자 키는 모두 수집기로 간다.
- 수집 자식이 이미 받는 원문 프레임을 탭 갈래 하나로 같은 PC의 Unix 소켓에 넘긴다. 수집기는 해석하지 않는다. 허브가 없거나 소켓이 막히면 버리고 센다. 원문 쓰기가 먼저이고 탭은 원문 쓰기를 늦추지 않는다.
- 허브는 키움에 직접 붙지 않는다. 허브 쪽 `feed-ingest`는 소켓에서 받은 프레임 가운데 구독된 종목만 해석한다.
- `feed-ingest`의 키움 키 풀과 수요 배치는 운영 전환과 같은 흐름에서 지운다. 되돌리기는 git revert뿐이다.
- 시장 단위 수집 타입에 VI `1h`를 더한다.

### 키 없는 사용자

- 실시간 범위: 수집 종목(거래대금 상위 보통주·우선주, 키당 190 × 수집 키 수) 안에서 계정당 서로 다른 주식 100. 0.1초 묶음이고 통합 10호가다.
- 실시간이 아닌 것: 예상체결, 시간외, 거래소별 호가, ETF·ETN.
- 수집 종목 밖은 허브가 `not_collected`로 거절하고, 화면은 "실시간 아님"과 주기 조회를 보인다.
- 안내 문구: "증권사 키를 등록하면 모든 종목을 실시간으로 볼 수 있습니다".

### 키 사용자 넘침

- 직결 자리를 넘은 종목이 수집 종목 안이면 허브로 최대 100을 보충한다.
- 수집 종목 밖이면 계좌·키를 더하라고 안내한다.
- 지수·VI·고래는 늘 허브다.

### 장애

- 수집기나 키움이 멈추면 허브도 멈춘다. 화면은 저장 자료와 중립 문구를 보인다. 직결 사용자는 자기 키가 살아 있는 한 영향이 없다.
- 한투 보조 시세는 홀딩이다. 재개하면 탭이 끊긴 키의 종목만 받는 대체 원천으로 다시 짠다.

### 게이트웨이 퇴역

- 단계는 G0 동결 → G1 공존 → G2 키움 웹을 엔진으로 → G3 한투 웹 계좌·주문 끔 → G4 정지 → G5 삭제(별도 작업)다.
- G2·G3은 직결 활성화 PR(web-6) 머지 즉시, 예고 없이 한다.
- 되돌리기 설정은 남긴다. `TIKK_GW_KIWOOM`·`TIKK_GW_KIS`(on·drain·off), `TIKK_API_GATEWAY`, `tikk-direct` meta다. G5에서 코드와 함께 사라진다.
- 넘겨받는 상태: 키 봉투는 게이트웨이 메모리뿐이라 옮길 것이 없다. 멱등 키는 전송이 바뀔 때 새로 만든다. 불확정 주문은 `api` 기록이 원본이다. 감사 기록은 남긴다. 웹 다일 임대는 `revoked`로 끝낸다.

### 웹 모으기

- 공개 모드에서 모으기 페이지를 숨기고 `api` 예약 실행을 끈다. 앱 모으기는 남기고, 실행 전에 키 주인을 확인한다.

## 받아들인 위험

- 키 없는 사용자는 상위 종목만, 수집 시간에만, 통합 호가만 실시간으로 받는다. 화면이 이 제약을 분명히 알린다.
- 키움 장애는 곧 허브 정지다. 대체 원천은 한투 보조 시세를 재개할 때까지 없다.
- 웹에서는 한투 주문이 없다. 앱에서만 한다.
- 브라우저 확장 프로그램 위험이 있다. 키와 토큰은 금고 출처의 엔진 워커 안에만 둔다.
- G2·G3을 예고 없이 바로 바꾸므로 시험 기간이 없다. 첫날 체크리스트(주문 1건 왕복, 감사 기록, 불확정 0)와 설정 한 줄 되돌리기로 막는다.
- 옛 운영자 키 원천 코드를 바로 지우므로 되돌리기는 git revert와 배포 한 번이다. 합성 탭 시험과 운영 첫 30분 확인(허브 프레임 수, 버린 수, 원천 상태)으로 줄인다.

## 고려한 대안

- **운영자 키 풀로 허브가 직접 받기 유지.** 키를 수집기와 허브가 나누면 수집 종목이 줄어서 기각했다.
- **파일 꼬리 읽기 탭.** 250ms 지연과 디스크 쓰기가 더해져 기각했다.
- **수집기가 해석해 넘김.** 수집기 CPU를 쓰고 쓰기 경로를 해칠 수 있어 기각했다. 원문을 그대로 넘기고 허브가 구독된 종목만 해석한다.
- **게이트웨이 유지.** 서버가 사용자 키를 받지 않는다는 결정과 맞지 않아 기각했다.

## 이 ADR이 고치는 것

- [ADR 0026](0026-collector-supervisor-collects-common-and-preferred-stocks.md): 수집기가 공용 실시간의 원천이다. 운영자 키는 모두 수집기로 가고, 시장 단위 타입에 VI `1h`를 더한다.
- [ADR 0038](0038-user-kiwoom-keys-stay-in-the-browser-and-collection-runs-on-one-server.md): 키움 브라우저 직접 호출을 금고 출처 엔진 워커로 되살린다.
- [ADR 0041](0041-browser-keys-are-locked-by-default-and-the-kiwoom-engine-runs-in-the-browser-as-wasm.md): 엔진은 WASM으로 브라우저(금고 출처)에서 돈다. 잠금 기본값은 그대로다.
- [ADR 0043(시세 공급원)](0043-market-source-is-one-key-of-either-broker-and-switching-drops-the-cache.md): 시세 키 하나를 고르는 규칙을 "쓸 수 있는 키 모두 자동 + 기기마다 쓰지 않기"로 바꾼다.
- [ADR 0045](0045-desktop-app-runs-a-personal-engine-and-the-server-keeps-login-and-shared-data.md): 개인 엔진이 직결 자리이고, 로그인한 앱은 주문 의도를 `api`에 먼저 기록한다.
- [ADR 0052](0052-stock-accumulation-runs-in-the-server-scheduler.md): 앱 모으기는 실행 전 키 주인을 확인한다. 웹 예약 실행은 끈다.
- [ADR 0060](0060-multi-user-service-splits-three-planes-with-gateway-cells-and-a-separate-vault-origin.md): 계좌·주문 평면(게이트웨이)을 퇴역한다. 공용 시세 평면의 원천은 수집 탭이다. 사용자 키는 서버로 가지 않는다.
- [ADR 0065](0065-multi-day-lease-keeps-a-sealed-broker-key-that-only-gateway-cells-open-for-signed-accumulate-rules.md): 웹 다일 임대를 끝낸다(`revoked`).
- [ADR 0080](0080-brokers-are-added-as-a-closed-enum-with-adapter-modules-accounts-announce-capabilities-and-unknown-orders-are-reconciled-by-the-gateway.md): 불확정 대조는 엔진이 하고, 프로필에 `placement`를 더한다. 어댑터는 공통 코어로 옮긴다.
