# 게이트웨이 셀(broker-gw)

그린필드 멀티유저 구조([ADR 0060](adr/0060-multi-user-service-splits-three-planes-with-gateway-cells-and-a-separate-vault-origin.md))의 계좌·주문 평면이다. 코드는 `crates/broker-gw`, 계약 타입은 `crates/contract/src/gateway.rs`와 `envelope.rs`다. 셀, `TenantCtx`, **테넌트 Actor**의 수명, **키 임대**, TR별 한도 창, 키 봉투 입구가 들어 있다. 금고 쪽은 [금고 출처](vault.md)다. 웹 쪽 계좌 WSS와 기존 계좌·주문 창 연결은 PR 12 뒤 별도 PR이다.

## 입구(`server.rs`)

| 경로 | 출처 | 내용 |
|---|---|---|
| `GET /v1/gateway-key` | 누구나(응답에 금고 출처 CORS) | 오프라인 루트 키가 서명한 `GatewayKeyCertificate`(수신 키 번호, P-256 공개키, 만료) |
| `GET /v1/brokers` | 누구나(응답에 요청한 출처가 앱 출처면 앱 출처, 아니면 금고 출처 CORS) | 게이트웨이에 어댑터가 있는 증권사 목록 `GatewayBrokers`(`{ "brokers": ["kiwoom", "kis"] }`). 비밀값·프로필 내용은 싣지 않는다. 금고 고르기 카드가 "준비 중"을 가리는 데 쓴다 |
| `GET /v1/gateway-egress` | 누구나(응답에 앱 출처 CORS) | 셀의 출구 IP 목록 `GatewayEgress`(`TIKK_GW_EGRESS_IPS`, `assignment: "register_all"`). 설정이 비어 있으면 `404` |
| `OPTIONS`, `POST /v1/keys` | 금고 출처만 | `Authorization: Bearer <gw 입장권>`, `application/octet-stream` 봉투, 32KB 이하. 성공이면 `KeysAccepted`, 실패면 `ConnectRejected` |
| `GET /v1/gateway?ticket=` | 앱 출처만 | 계좌 WSS. 붙으면 `ConnectReply`, Actor가 없으면 `ConnectRejected{not_connected}` 뒤 `4404`로 닫는다. 그 뒤 `GatewayRequest` 텍스트를 받아 `GatewayServerMessage::Response`로 답한다. 형식이 틀리면 `1008`로 닫는다 |

`POST /v1/keys`의 상태 코드는 다음과 같다.

| 상태 | 코드 | 경우 |
|---|---|---|
| 401 | `bad_signature` | 입장권이 틀리거나 다른 셀 것 |
| 400 | `envelope_rejected` | 형식이 틀리거나, 만료됐거나, 다른 수신 키이거나, 열리지 않거나(다른 계정 AAD 포함), 재전송이다 |
| 400 | `invalid_keys` | 키 묶음 내용이 틀렸다 |
| 409 | `key_in_use` | 다른 Actor가 그 키를 쓰고 있다 |
| 409 | `not_connected` | 회수됐다 |
| 429 | `rate_limited` | 같은 계정의 연결이 진행 중이다 |
| 503 | `cell_full` | 셀이 다 찼다 |
| 502 | 증권사 코드 | 토큰 발급이 실패했다. 아래 표에 드는 거절은 `ConnectRejected.refusal`(`BrokerRefusal`)을 함께 싣고, 증권사 원 숫자 코드는 내보내지 않는다 |

`502` 응답의 `ConnectRejected.refusal` 범주는 다음과 같다.

| `refusal` | `code` | 경우 |
|---|---|---|
| `ip_not_registered` | `auth_blocked` | 키움 지정단말기·IP 미등록(8050) |
| `key_rejected` | `auth_blocked` | 키움 8001·8002·8010·8030 등 그 밖의 인증 차단(`AuthBlocked`), 한투 인증 차단(`AuthBlocked`) |
| `broker_down` | `broker_unavailable` | 키움 `Transient`·`Protocol`·5xx(점검 응답 포함), 한투 5xx, 전송 실패·토큰 응답 해석 실패 |

`gw` 입장권은 입구에서 한 번만 받는다(입장권 번호를 만료까지 기억). 계좌 WSS는 브라우저가 헤더를 실을 수 없어 입장권을 주소에 싣는데, 주소가 기록에 남아도 다시 쓸 수 없다. 봉투 일회용 값과 입장권 번호는 만료순 표에 두어, 들어올 때마다 만료된 것만 지운다. 봉투를 여는 동안에는 표를 잠그지 않는다.

키 봉투로 생긴 Actor는 계좌 WSS가 붙기 전까지 끊긴 것으로 치고 유예를 센다. `spawn_ticker`가 1초마다 유예가 끝난 Actor를 지운다.

## 테넌트

- `TenantCtx`는 `TenantCtx::from_ticket` 하나로만 만든다. 대상이 `gw`이고 이 셀 번호가 실린, 만료 전 입장권을 `api` 공개키로 검증한다. 필드는 밖에서 바꿀 수 없다.
- 셀의 Actor 조회(`actor`, `actor_mut`, `handle`, `detach`)는 `TenantCtx`만 받는다. 다른 셀의 `TenantCtx`로는 아무것도 찾지 못한다.
- 요청 타입(`GatewayRequest`와 그 안의 호출)에는 계정·셀 칸이 없다. 계정 칸을 몰래 실은 요청은 역직렬화에서 거절된다.
- 계정으로 직접 지우는 길은 `Cell::revoke` 하나다. 로그아웃, 키 삭제, 세션 폐기 때 `api`가 부르는 내부 경로이고, 사용자 요청으로는 닿지 않는다.
- 사용자의 `detach` 요청(금고의 "해제")은 자기 `TenantCtx`의 Actor를 유예 없이 끝낸다. 같은 계정의 다른 탭도 함께 끊긴다. 탭이 닫힌 것은 요청이 아니라 연결 끊김(`Cell::detach`)이고 유예를 센다.

## Actor 수명

- `connect(셀, 증권사, TenantCtx, KeyBundle, 지금)`이 Actor를 만든다. 순서는 다음과 같다.
  1. 키 묶음을 검사한다.
  2. 셀 안에서 자리를 잡고 키마다 임대를 잡는다.
  3. 키마다 토큰을 준비한다. 금고가 준 토큰이 60초 넘게 남았고 게이트웨이 증명이 맞으면 그것을 쓰고, 아니면 발급받는다.
  4. Actor를 설치한다.
- 예약과 Actor마다 번호를 붙이고, 임대 소유는 (계정, 번호)로 적는다. 한 예약이나 Actor는 자기 번호의 임대만 푼다. 그래서 회수된 예약이 늦게 끝나도 그 뒤에 생긴 Actor의 임대를 풀지 못한다.
- 발급이 실패하거나 `connect`가 도중에 버려지면 그 예약이 새로 잡은 자리와 임대만 되돌린다. 발급을 기다리는 동안 `revoke`가 오면 그 예약의 임대를 바로 풀고, 늦게 끝난 발급은 설치하지 않는다(`Revoked`).
- 같은 계정이 같은 키 묶음(앱키와 시크릿이 모두 같음)으로 다시 붙으면 발급하지 않고 연결 수만 늘린다. 같은지는 게이트웨이 비밀값으로 만든 HMAC 다이제스트로 보며, 시크릿 자체는 남기지 않는다.
- 키 묶음이 다르면 새 Actor를 준비하는 동안 옛 Actor가 그대로 돈다. 새 Actor가 설치될 때 겹치는 키의 임대를 넘겨받고, 빠진 키의 임대를 푼다. 새 묶음의 키가 다른 계정에 잡혀 있거나 발급이 실패하면 옛 Actor가 남는다.
- 연결이 모두 끊기면 그때부터 유예(기본 2분, D4)를 센다. 사용자가 임대를 `market_close`로 켰으면 그날 15:30 KST와 유예 끝 중 늦은 쪽까지 둔다. 휴장일은 아직 보지 않는다. `tick(지금)`이 끝난 Actor를 지운다.
- Actor가 지워지면 그 안의 토큰·키는 `SecretText`가 drop될 때 0으로 덮인다. 임대도 함께 푼다.
- 셀 크기는 기본 250명(D3)이다. 다 차면 새 Actor는 `CellFull`이고, 이미 있는 계정의 재연결은 받는다.

## 토큰만 보유

- 키움은 토큰 발급 뒤 앱키와 시크릿을 버리고 접근토큰과 만료 시각만 둔다.
- 한투는 REST가 호출마다 `appkey`·`appsecret` 헤더를 요구하므로(`crates/server/src/kis/auth.rs`) 앱키·시크릿·토큰·접속키를 메모리에 둔다.
- 새로 발급한 토큰은 `Connected::token_return`으로 돌려준다. PR 10이 금고 공개키로 봉해 브라우저에 되돌린다.
- 돌려주는 토큰에는 게이트웨이 증명(`BrokerToken.proof`)이 붙는다. `HMAC-SHA256(게이트웨이 비밀값, 계정 ‖ 증권사 ‖ 키 지문 ‖ 만료 ‖ 토큰 ‖ 접속키)`이다. 다시 붙을 때 증명이 틀리거나 다른 계정의 토큰이면 믿지 않고 발급받는다. 앱키만 아는 사람이 지어낸 토큰으로 남의 키 임대를 오래 잡지 못하게 하려는 것이다. 게이트웨이 비밀값은 모든 셀이 같은 값(`TIKK_GW_PROOF_SEED`)을 메모리에 둔다. 배포는 [`multiuser-deploy.md`](multiuser-deploy.md)를 따른다.

## 증권사 프로필

- 증권사마다 `contract::broker_profile::BrokerProfile` 상수 하나가 있고 `Broker::profile()`로 찾는다. 키 입력 칸, 토큰 정책, 시크릿 보관 등급, 허용 IP 규칙, 클라이언트 주문 ID 지원, 모의 구분, 주문 기능 집합을 싣는다. 결정은 [ADR 0080](adr/0080-brokers-are-added-as-a-closed-enum-with-adapter-modules-accounts-announce-capabilities-and-unknown-orders-are-reconciled-by-the-gateway.md)이다.
- 키 묶음 검사는 프로필의 `key_fields`에 있는 칸만 받는다. 키움 키에 HTS ID·계좌번호를 넣으면 거절된다.
- 계좌 목록(`Accounts`)의 각 계좌는 그 증권사 프로필의 주문 기능 집합(`capabilities`)을 싣는다. 값은 포트의 `AccountPort::trading_capabilities(broker)`가 돌려주고 기본은 프로필 값이다. 주문 쪽 문은 같은 값을 쓴다.
- 감사 결과에 `resolved`(근거 `probe`·`fill_notice`·`user`)와 오류 코드 `unknown_pending`이 생겼다. 게이트웨이가 내보내는 방식은 아래 "불확정 대조" 절이다.
- 프로필의 `wire`는 증권사를 가리키는 숫자 값이다. `Broker::wire()`가 이 값을 읽고 웹 표는 생성 파일에서 같은 값을 읽는다.
- 프로필 상수는 `web/src/api/generated/brokerProfiles.ts`(`BROKER_PROFILE`은 증권사로 찾는 표, `BROKER_PROFILES`는 목록)로 생성된다. `cargo test -p contract`가 파일을 다시 쓰고 커밋된 것과 견준다.

## 어댑터 경계(`adapter/`)

- 증권사별 코드는 `adapter/kiwoom.rs`와 `adapter/kis.rs`에만 있다. 셀·`desk.rs`·`order.rs`는 `BrokerAdapter`를 통해 부르며 `match broker`를 갖지 않는다. 디스패치는 `AnyAdapter::of(broker)`가 돌려주는 열거형 `match` 한 번이라 힙 할당과 가상 호출이 없다.
- 어댑터가 맡는 일은 키 슬롯 열기(`open`), 토큰 발급(`issue_token`), 계좌 확인(`route_check`·`account_of`), 조회(`read`), 계좌 실시간(`watch`), 주문 실행(`execute`), 봉(`bars`), 상류 관문 사용 여부(`guards_upstream`)다.
- 세션 타입(`Session`·`CallSession`)은 증권사마다 가지가 다르다. 키움 가지에는 시크릿 칸이 없어 "토큰만 보유"를 타입이 지킨다.
- 통신 이음매는 그대로 `AccountPort`·`BrokerPort`다. 시험은 이 이음매에 합성 전송을 꽂는다.
- 사용자에게 가는 오류 문구에는 증권사 이름과 점검·장애 표현을 넣지 않고 증권사 응답 원문도 싣지 않는다. 어댑터는 `GatewayErrorCode`와 `BrokerRefusal`만 돌려준다.
- 셀의 키움 관문(`outage.rs`)을 `BrokerHealth`로 합치는 일은 이 경계 뒤 단계다.

## 키 임대

- 임대 키는 `SHA-256("tikk-key-lease-v1\0" ‖ 키 지문)`이다. 셀 사이에 공유하는 임대 표(`LeaseTable`)는 이 값과 셀 번호만 안다.
- 같은 셀 안의 다른 계정은 셀이 가진 소유 표로 가른다.
- 같은 키 지문을 다른 Actor가 잡으면 `KeyInUse`다(PR 10의 입구가 `409 key_in_use`로 돌려준다). 일부 키만 잡혔다가 실패하면 잡은 임대를 모두 돌려준다.
- 지금 구현은 프로세스 안의 `MemoryLeases`다. 셀은 DB 자격증명이 없으므로 셀 사이 공유 저장소는 따로 정한다.

## G0 동결과 운전 모드

direct 거래 전환 동안 게이트웨이를 단계로 줄인다. 단계마다 쓰는 손잡이는 아래 설정 한 줄이다.

| 단계 | 게이트웨이 상태 |
|---|---|
| G0 | 동결. 새 기능과 새 증권사를 더하지 않고 고장 수정만 한다 |
| G1 | 공존. 키 주인 표에 참여한다. 웹 엔진·앱과 같은 키를 동시에 쓰지 못한다(기본 `on`) |
| G2 | 봉 대체를 끈다(`TIKK_GW_BARS=off`) |
| G3 | 새 주문을 받지 않는다(`TIKK_GW_KIWOOM=drain`, `TIKK_GW_KIS=drain`) |
| G4 | 증권사별로 끈다(`off`). 입장권은 `api`의 `TIKK_API_GATEWAY=off`가 막는다 |

증권사별 운전 모드는 `TIKK_GW_KIWOOM`, `TIKK_GW_KIS`다. 값은 `on`, `drain`, `off`이고 비우면 `on`이다. 그 밖의 값(`ON`, `pause` 따위)은 시작 때 설정 오류다. 시작 로그에 모드가 한 줄로 남는다. `/internal/v1/health` 응답에는 싣지 않는다.

| 호출 | `on` | `drain` | `off` |
|---|---|---|---|
| 키 연결(키 봉투, 모으기 임대) | 그 증권사 키를 연결한다 | 연결한다 | 그 증권사 키는 claim·발급·설치하지 않는다. 남는 키가 없으면 `unsupported` |
| 신규 주문(`Place`), 정정(`Amend`) | 받는다 | `unsupported`. 감사·의도 기록 전에 거절한다 | `unsupported` |
| 취소(`Cancel`), 사람이 맞추기(`ResolveOrder`) | 받는다 | 받는다 | 취소는 `unsupported`. 맞추기는 그 증권사 연결이 없어 대상이 없다 |
| 조회(`Balance`·`Holdings`·`OpenOrders`·`BuyingPower`·`Fills`·`FillsRange`), 계좌 알림 구독 | 받는다 | 받는다 | 그 증권사 계좌면 `unsupported` |
| 불확정 대조 | 돈다 | 돈다 | 연결이 없어 대상이 없다 |
| 모으기 실행(`/internal/v1/accumulate/run`) | 한다 | `refused(unsupported)` | `refused(unsupported)` |

모드는 시작할 때 한 번 읽는다. 바꾸려면 env를 고치고 셀을 다시 띄운다. 다시 띄우면 Actor가 사라지므로 사용자는 금고에서 키를 다시 연결한다. `TIKK_GW_BARS`는 `on`(기본)이나 `off`다. `off`면 `GatewayCall::Bars`에 `unsupported`로 답한다.

되돌리는 법은 값을 `on`으로 돌려 셀을 다시 띄우는 것 하나다. 코드나 계약은 바뀌지 않는다.

## G2·G3·G4 절차와 되돌리기

단계마다 서버 PC에서 쓰는 설정과 되돌리는 법이다. 통합 배포의 전체 순서와 시간 제약은 [직결 통합 배포 절차서](direct-rollout.md)가 맡는다. 설정 파일은 서버 PC 안에서만 고치고 값은 저장소·보고에 적지 않는다.

### G2·G3: 직결을 켜고 게이트웨이를 비운다

- **켜는 법**: 웹을 `TIKK_DIRECT=on`으로 설치하고(`deploy/multiuser-install`), 셀 env(`/etc/tikk/gw/<셀>.env`)에서 `TIKK_GW_KIWOOM=drain`, `TIKK_GW_KIS=drain`으로 바꾼 뒤 셀을 다시 띄운다. `TIKK_GW_BARS`는 G2에서 `off`로 둔다. `drain`은 새 주문을 받지 않고 조회·취소·불확정 대조는 계속한다.
- **첫날 확인**: [직결 시세](direct-trading.md)의 "켠 첫날 점검표"를 따른다.
- **되돌리기**: 웹을 `TIKK_DIRECT=off`로 다시 설치하고, 셀 env를 `TIKK_GW_KIWOOM=on`, `TIKK_GW_KIS=on`, `TIKK_GW_BARS=on`으로 돌려 셀을 다시 띄운다. 코드·계약은 바뀌지 않는다. 셀을 다시 띄우면 사용자는 금고에서 키를 다시 연결한다.

### G4: 게이트웨이를 멈춘다

- **조건**: `deploy/gw-stop check --days 10`이 종료 0이다. 서버 PC에서 `api` env(`/etc/tikk/api.env`, root 600)를 읽을 수 있는 계정으로 돌린다. 읽기만 하며 서비스·설정은 바꾸지 않는다.
  - 최근 10거래일 동안 게이트웨이만 남기는 감사 사건(`broker_connected`·`broker_disconnected`·`order_intent`)이 0이고 `origin=gateway`인 결과 없는 의도(24시간 창)가 0이면 0, 하나라도 있으면 1, `api`를 부르지 못하거나 설정을 읽지 못하면 2다. 직결 웹·앱도 같은 사건 이름을 쓰는 `order_result`·`order_switch`는 세지 않는다.
  - 거래일은 `collector`의 `calendar/holidays-<연도>.json`·`overrides.json` 캐시로 센다(`crates/server/src/calendar.rs`와 같은 규칙, 캐시가 없는 날은 평일). `--calendar-dir`로 폴더를 주고, 달력을 못 믿으면 `--since <YYYY-MM-DD>`로 시작일을 직접 준다. 시작일은 오늘 직전 거래일부터 거꾸로 10번째 거래일 00:00 KST다.
  - `api` 쪽은 `GET /internal/v1/gateway/drain-status?since_ms=`(내부 토큰, 루프백)다.
- **순서**
  1. `api` env의 `TIKK_API_GATEWAY=off`로 바꾸고 `api`를 다시 띄운다. `aud=gw` 입장권이 `503 gateway_off`로 막힌다([주문 감사](order-audit.md)).
  2. `TIKK_WEB_GW=off`로 웹을 다시 설치한다. `index.html`에 `tikk-gw` meta가 빠진다(`tikk-vault`·`tikk-rt-feed`·`tikk-direct`는 그대로). 설치는 기본 목록의 서비스를 모두 다시 띄우므로 셀을 멈춘 뒤에는 목록에서 빼야 한다: `TIKK_SERVICES="tikk-api.service tikk-feed.service"`를 함께 준다. G4 뒤 설치에는 늘 준다.
  3. `tikk-gw@<셀>.service`를 정지하고 자동 시작을 끈다(`systemctl stop`, `systemctl disable`). 유닛 파일과 바이너리는 지우지 않는다.
- **남은 불확정**: 게이트웨이가 쥐던 결과 모름 주문은 없다(G4 조건이 0이다). 엔진 길 주문의 결과 모름은 엔진이 `api` 기록(`GET /v1/orders/unresolved`)으로 이어받는다([결과 모름 주문](direct-trading.md#결과-모름-주문)).
- **되돌리기(역순)**: 셀을 켜고(`systemctl enable --now tikk-gw@<셀>.service`) → `TIKK_WEB_GW=on`으로 웹을 다시 설치하고(`TIKK_SERVICES`를 줬으면 같이 되돌린다) → `TIKK_API_GATEWAY=on`으로 바꿔 `api`를 다시 띄운다. 셀을 먼저 켜야 입장권이 다시 열릴 때 닿을 곳이 있다.

### G5

`broker-gw`·봉투·금고 `lease`·`connect`·`gateway/bars.ts`·배포 파일 삭제는 별도 작업이다. G4를 한 뒤 충분히 지켜본 다음 삭제 목록만 따로 낸다.

## 키 주인 참여(`cell/owner.rs`)

키움은 키 하나가 계좌 하나다. 게이트웨이도 `api`의 키 주인 표([키 주인](key-owner.md))에 `place=gateway`로 참여해, 웹 엔진 워커·앱이 쥔 키는 쓰지 않는다. 같은 계좌를 게이트웨이와 엔진이 동시에 주문하는 일도 이 표 하나로 막힌다. 키 주인 API를 꽂지 않은 셀(시험, 설정 없는 구성)은 참여하지 않고 예전처럼 돈다. 배포 바이너리는 `TIKK_GW_API_URL`과 내부 토큰으로 `HttpKeyOwners`를 꽂는다.

- **claim 시점**: `connect_keys`가 키마다 토큰 재사용·발급 **전에** `POST {api}/internal/v1/key-owners/claim`(`takeover: false`)을 한다. 모든 키의 claim이 `owned`일 때만 토큰 단계로 간다.
  - `409 key_in_use`: 연결을 `key_in_use`로 끝낸다. 앞서 claim한 키는 release한다. 발급은 0회다.
  - 닿지 못함(시간 초과, 5xx, 없는 계정 `404` 따위): 닫힌 쪽으로 처리해 `broker_unavailable`로 끝내고 앞서 claim한 키를 release 시도한다. 키당 토큰 하나 규칙을 지키려고 토큰을 받지 않는다.
  - 같은 키 묶음으로 다시 붙는 재부착은 이미 쥔 claim을 그대로 쓴다. 키 묶음이 바뀌어 Actor를 갈아 끼울 때도 겹치는 키는 다시 claim하지 않고, 빠지는 키만 release한다.
  - 모으기 임대 실행도 `connect_keys`를 타므로 같은 규칙이다. claim이 `key_in_use`면 `refused(key_in_use)`다.
- **holder**: 연결마다 키별로 `SystemRandom` 16바이트를 소문자 hex 32자로 만든다.
- **beat**: `spawn_ticker`가 살아 있는 Actor의 키를 `beatEveryMs`(30초)마다 `POST …/beat`한다. 닿지 못하면 10초 뒤 다시 시도한다. 셀 잠금을 쥔 채 HTTP를 부르지 않는다(대상을 복사해 잠금을 놓고 부른다).
  - `409 taken_over`·`409 not_owner`: 그 계정 Actor를 지운다(토큰 0으로 덮기 포함). 다시 발급하지 않는다. 8005 자동 재발급 금지와 같은 정신이다.
  - 마지막 성공 beat가 **85초**를 넘으면 그 Actor를 스스로 지운다. 서버가 90초에 낡음으로 보기 전에 놓는 것이다.
- **release**: Actor가 사라지는 모든 길(`Detach`, `revoke`, 유예 만료, 위 `Lost`·85초, 연결 실패)에서 그 키들을 `POST …/release`한다. 사라질 때 쌓아 두었다가 1초 주기와 `Detach`·`revoke`·`connect` 직후에 보낸다. 실패하면 로그만 남긴다. 낡음(90초)이 정리한다.
- **지문 규칙**: 키 주인 표의 `keyFingerprint`는 봉투 지문 `BrokerKeyFingerprint::of(broker, appKey)`의 32바이트(SHA-256(`"tikk-broker-key-v1\0"` ‖ broker wire 1바이트 ‖ 앱키))를 **소문자 hex 64자**로 쓴 것이다. 게이트웨이는 `owner_fingerprint`로 만든다. 웹 금고의 `keyFingerprint`(`web/src/vault/store.ts`)도 같은 지문이다. 웹 엔진과 앱도 이 규칙을 따라야 같은 키가 같은 행이 된다.
- 게이트웨이의 `OrderIntent`는 `/internal/v1/audit`가 `order_intents`에 거울로 담아 사용자 경로의 `unknown_pending` 울타리가 본다. 반대로 게이트웨이가 엔진 의도를 보지는 못한다. 그 빈틈은 위 키 주인 표가 막는다.

## 한도 창

`crates/server/src/kiwoom/rest.rs`의 창 계수(ADR 0035)를 옮겼다. 창은 (앱키, TR)마다이므로 Actor의 키마다 `RateWindows`를 하나씩 둔다. 테넌트끼리도, 한 테넌트의 두 키끼리도 창을 나누지 않는다. 키 전체 합계 창(`TOTAL_PER_SECOND_LIMIT`)은 서버에서도 꺼져 있어 옮기지 않았다.

- TR마다 최근 1초 + 여유 50ms의 전송 수를 센다. 한도는 실전 5다.
- 주문 쓰기 `kt10000`~`kt10003`은 한 창으로 센다.
- 화면·주문 단계가 최근 10초 안에 그 창을 썼으면 뒤쪽 단계(화면 뒤쪽·복구·배경)에는 2칸을 비워 둔다.
- 제한 응답을 받으면 그 TR만 창의 가장 오래된 전송이 빠질 때까지 붙잡는다. `유량=N`은 `set_limit`으로 반영한다.

## 계좌 조회(`desk.rs`, `account.rs`, `live.rs`)

계좌 WSS의 `balance`·`holdings`·`open_orders` 요청을 증권사 REST로 바꾼다.

- **전송**: 증권사 호출은 서버 크레이트의 `kiwoom::transport::Transport`·`kis::transport::Transport`를 그대로 쓴다. 운영은 `Transports::live()`(각 `ReqwestTransport`), 시험은 합성 transport다. 응답 판정은 서버의 `kiwoom::error::judge`·`kis::error::judge_market`·`judge_issue`(ADR 0009 범주)를 쓴다.
- **토큰 발급**도 같은 전송으로 한다. 키움은 `au10001`, 한투는 `/oauth2/tokenP`다.
- **어느 키로 보낼지**:
  - 키움은 키마다 `ka00001`로 그 토큰의 계좌번호를 한 번 묻고 기억한다. 요청한 계좌와 다르면 그 키로 보내지 않는다.
  - 한투는 그 계좌로 처음 성공한 키를 기억한다. 금고에서 키에 넣은 계좌번호(`BrokerKey.accountNo`, 선택 칸)는 사용자가 밝힌 값일 뿐이다. 계좌 목록에만 쓰고, 어느 키로 보낼지는 바꾸지 않는다.
  - 맞는 키가 없으면 `unknown_broker_account`다. 계좌번호는 `-`를 뺀 숫자로 비교한다.
  - 아직 확인하지 않은 키가 오류로 답하면 다음 키로 넘어간다. 주문 경로에서 맞는 키를 못 찾았고 그 사이 조회가 실패한 키가 있었으면 `unknown_broker_account`로 뭉개지 않고 처음 실패한 오류(`broker_unavailable`·`rate_limited`·`token_invalid` 등)를 돌려준다.
  - 신용·대출 보유 행이 읽히지 않으면 그 행만 건너뛴다(서버와 같음). 현금 보유 행이 읽히지 않으면 조회 전체가 실패한다.
- **TR**:
  - 키움: 잔고·보유 `kt00018`(`qry_tp=2`, `dmst_stex_tp=KRX`), 미체결 `ka10075`.
  - 한투: 잔고·보유 `TTTC8434R`, 미체결 `TTTC0084R`.
  - 연속조회는 키움 `cont-yn`/`next-key`, 한투 `tr_cont`와 `CTX_AREA_*`로 20쪽까지 잇는다.
  - 응답 필드와 숫자 읽기는 `crates/server/src/trading`의 것을 옮겼다.
- **한도 창**: 보낼 때마다 그 Actor·키의 창을 지난다.
  - 키움은 (키, TR)마다 1초 5회다. 한투는 키 하나에 1초 15회(`KIS_PER_SECOND_LIMIT`)를 한 창으로 센다.
  - 창이 차면 비는 시각까지 기다린다. 3초(`MAX_WINDOW_WAIT_MS`)를 넘게 기다려야 하면 기다리지 않고 `rate_limited`와 `retryAtMs`로 답한다.
  - 증권사가 한도 초과로 답하면 그 TR을 붙잡고 다시 보낸다. `유량=N`은 한도로 반영하고, 세 번째도 한도 초과면 `rate_limited`다.
- **오류**: `token_invalid`·`auth_blocked`는 `manualActionRequired: true`다. 금고에서 다시 연결해 새 토큰을 받아야 한다.
- **키움 점검(상류 장애)**: 키움이 점검 중일 때 쓰는 규칙이다. 셀이 키움 관문 하나를 갖는다(`outage.rs`, 프로세스 전체 `BrokerHealth`와 따로 셀이 스스로 센다).
  - 점검 응답은 HTTP 502·503·504, 빈 본문, 첫 글자가 `<`인 본문이다. 서버 판정(`judge`)이 `Transient`·`Protocol`·`Unknown`으로 본 것 가운데서만 가른다. 상세 코드가 있는 응답은 기존 범주가 이긴다. 서버가 `UpstreamDown` 범주를 들이면 이 판별을 그 범주로 바꾼다.
  - 점검 응답이 한 번 오면 관문이 닫힌다. 닫힌 동안 키움 조회(계좌·봉)는 키움으로 보내지 않고 바로 `broker_unavailable`과 `retryAtMs`(관문이 열리는 시각)로 답한다. 한투는 이 관문과 무관하다.
  - 관문 대기는 30초 → 60초 → 120초 → 300초(상한)로 늘고, 성공하면 처음으로 돌아간다. 대기가 끝난 뒤 처음 들어온 조회 한 건만 확인 요청으로 나가고, 그 사이 다른 조회는 다음 창까지 막힌다. 이미 닫힌 뒤에 늦게 도착한 실패는 대기를 더 늘리지 않는다.
  - 닫힌 동안 새 주문은 서명·주문 스위치·멱등 장부를 지난 뒤 감사 의도를 남기기 전에 `broker_unavailable`과 `retryAtMs`로 거절한다. 보내지 않은 것이 확정이라 `manualActionRequired`는 없고 멱등 키는 다시 쓸 수 있다. 관문 시각이 지나면 주문은 확인 요청 없이 그대로 나간다.
  - 주문을 보낸 뒤 받은 점검 응답은 결과를 알 수 없으므로 이전처럼 `unknown`과 `manualActionRequired: true`이고 다시 보내지 않는다. 다만 관문을 닫아 뒤따르는 주문을 막는다.
  - 토큰 발급(`au10001`)이 점검 응답으로 실패하면 그 키는 10분(`ISSUE_RETRY_MS`) 동안 다시 발급하지 않고 같은 `broker_down`으로 답한다. 다른 키의 발급은 막지 않는다. 키 임대·Actor 예약은 실패한 연결과 함께 되돌린다.
- **계약**:
  - `AccountBalance`는 매입·평가·손익 합계다. 예수금·주문가능 금액은 지금 서버도 만들지 않아 칸을 두지 않았다.
  - `Holding.evaluationWon`은 현재가 × 보유수량이고, `credit`은 신용·대출 보유다.

- **계좌 목록**(`accounts`): Actor의 키마다 계좌를 답하고 주문 스위치 상태를 함께 준다. 앱 화면이 계좌를 고르는 근거다.
  - 키움 키는 `ka00001`로 계좌번호를 묻는다(한 번 묻고 기억한다). 한 키가 실패하면 그 키만 빼고 답한다. 모든 키가 실패해 목록이 비면 그 오류를 돌려준다.
  - 한투 키는 확인됐거나 금고에서 넣은 계좌번호만 내놓는다. 한투는 토큰으로 계좌번호를 알려 주는 TR이 없어서, 계좌번호를 넣지 않은 한투 키는 목록에 나오지 않는다.
  - 키 이름(`label`)은 금고에서 넣은 이름이다. 이름도 키 요약값에 들어가서, 이름만 바꿔 다시 연결해도 새 Actor가 서고 목록에 새 이름이 나온다.

- `fills_range { target, from, to }`(YYYYMMDD)는 최대 31일, 오늘까지다. 웹은 더 긴 범위를 오늘까지로 자르고 31일씩 나눠 묻는다. 키움은 평일마다 `kt00007`을 하루씩 부르고(그날을 증권사가 업무 거절하면 휴장일 등으로 보고 그날만 건너뛴다), 한투는 `inquire-daily-ccld`를 기간으로 한 번 불러 `ord_dt`로 나눈다(체결 수량 0 행은 날짜를 읽기 전에 버리고, 하루 조회에서 `ord_dt`가 비면 그날로 본다). 답은 체결이 있는 날만 `FillDay`로 준다. 범위가 틀리면 `unsupported`다.

- `bars { symbol, venue, period, cursor }`는 운영자 키 봉 조회가 막혔을 때만 웹이 부르는 폴백이다. 연결된 키움 키로 `ka10080`·`ka10081`·`ka10082`·`ka10083`·`ka10094`를 한 쪽만 `Background` 우선순위로 부르고(시세 `ApiId`로 보내 ADR 0029의 trading 허용 목록은 그대로 둔다), 서버와 같은 `parse_chart`로 읽어 확정 봉은 오름차순 `bars`로, 아직 확정되지 않은 진행 봉은 첫 쪽에서만 `current`로 준다. 연속조회 키는 `next`다. 웹은 운영자 키가 닿지 않을 때(503, `rate_limited` 제외)만 이 경로로 가고, 1쪽을 운영자 키로 받은 뒤의 과거 스크롤은 처음부터 연속조회를 따라가 `before`보다 이전 봉을 찾는다. 한 번에 5쪽까지 넘기고, 그래도 못 찾았는데 더 이전 쪽이 있으면 빈 쪽과 같은 `before`를 돌려줘 다음 스크롤이 그 연속 키부터 이어 찾는다. 게이트웨이 `rate_limited`는 재시도 시각을 실어 알린다. 분기봉·한투 키만 있는 계좌는 `unsupported`다.

- 주문 `order { order, cashOnly }`: 미수를 막은 계좌(`cashOnly`)의 지정가 매수는 보내기 전에 주문 가능 금액을 묻고 현금 주문 가능 수량을 넘으면 `over_cash_limit`으로 거절한다. 시장가 매수는 확인할 가격이 없어 같은 코드로 거절한다. 매수 정정은 증권사 미체결에서 원주문을 다시 읽어, 새 가격×수량이 원주문이 묶어 둔 금액(가격×남은 수량)보다 커지는 만큼을 현금 주문 가능 금액과 비교한다. 이 확인은 서명·주문 스위치·멱등 장부를 지난 새 주문에만 하므로, 같은 멱등 키의 재시도는 확인 없이 앞 결과를 돌려준다.
- 가격 `best_limit`(최유리 지정가)은 키움 `trde_tp 6`, 한투 `ORD_DVSN 03`으로 보낸다. 모으기 임대 실행의 주문 허용은 실행마다 임대 봉투의 `order_allowed`를 따르고, 남아 있는 Actor의 스위치와 상관없다.

## 계좌 실시간(`watch.rs`)

- `watch_account`는 키움 계좌 웹소켓에 붙는다. 순서는 `LOGIN`(토큰), `REG`(`00` 주문체결, `04` 잔고), `REAL`이다. 그 계좌(`9201`)의 이벤트만 `GatewayEvent::Account`로 그 계정의 모든 계좌 WSS 연결에 보낸다.
  - `00`은 `OrderChanged{orderNo, filledQuantity}`다.
  - `04`는 `BalanceChanged`다. 화면은 이것을 받고 조회를 다시 한다.
  - 메시지 만들기와 읽기는 서버의 `kiwoom::wire`(`login_message`, `account_reg_message`, `parse_ws_frame`)를 쓴다.
- 세션 상태는 `GatewayEvent::Session`(`connected`, `reconnecting`, `auth_blocked`)으로 알린다. 끊기면 1·2·5·10초로 물러섰다가 다시 붙고, 로그인이 인증 문제로 거절되면 멈춘다. `PING`은 받은 글자 그대로 돌려준다.
- 감시는 Actor에 묶인다. `unwatch_account`, Actor 교체·만료·회수 때 작업을 끝낸다. 같은 계좌를 두 번 감시해도 연결은 하나다. 로그인이 막혀 끝난 감시는 다음 `watch_account`가 새로 시작한다. 감시를 시작하기 직전에 그 키가 아직 Actor에 있는지 다시 본다.
- 연결 10초(`CONNECT_TIMEOUT`), 무응답 90초(`IDLE_TIMEOUT`)가 지나면 끊고 다시 붙는다.
- 계좌 WSS 연결마다 요청은 별도 작업에서 차례로 처리하므로, 느린 조회가 그 연결의 이벤트 전달을 막지 않는다. Actor가 끝나면(다른 탭의 `detach`, 회수, 만료) 남은 연결은 `ConnectRejected{not_connected}` 뒤 `4404`로 닫힌다.
- 한투는 체결통보 `H0STCNI0`을 그 키의 HTS ID(`BrokerKey.htsId`, 금고에서 넣는 선택 칸)로 구독한다. 순서는 다음과 같다.
  1. 접속키(`/oauth2/Approval`)를 발급받는다.
  2. 한투 웹소켓에 구독 요청을 보낸다.
  3. 응답의 `key`·`iv`로 AES-256-CBC 복호기를 만든다.
  4. `1|H0STCNI0|건수|암호문` 프레임을 풀어 그 계좌의 통보만 `OrderChanged`로 보낸다.

  통보의 계좌 칸이 8자리면 계좌번호 앞 8자리(CANO)와 견준다. 그래서 같은 CANO의 다른 상품 계좌 통보가 섞일 수 있다(같은 테넌트 안). 통보의 계좌 칸 형식은 실측하지 않았다. 복호와 통보 읽기는 서버의 `kis::notice`(`NoticeCipher`, `read_notices`)를 쓴다. HTS ID가 없으면 `invalid_keys`, 등록이 인증 문제로 거절되면(`OPSP8996` 포함) 멈춘다.

## 주문(`order.rs`)

계좌 WSS의 `order`와 `order_switch` 요청이다.

- **기기 서명**:
  - 서명 주문과 스위치 요청에는 기기 공개키(`deviceKey`)가 실린다. 게이트웨이는 그 키의 SHA-256 지문이 입장권에 실린 기기 키 지문과 같은지 먼저 본다. 게이트웨이는 지문만 알고 공개키는 모르기 때문이다.
  - 그다음 서명 시각이 30초 안인지 보고(`stale_signature`), 서명을 검증한다(`bad_signature`).
  - 여기서 걸리면 증권사로 한 번도 나가지 않고 감사 기록도 남지 않는다.
- **주문 스위치**:
  - Actor마다 기본은 꺼짐이다. 키 묶음이 바뀌어 Actor가 바뀌어도 꺼진 채로 시작한다.
  - 스위치 서명 시각은 직전 것보다 늦어야 한다. 같은 서명을 다시 보내면 `stale_signature`다.
  - 켜기는 감사 기록이 남아야 켜지고, 끄기는 감사 기록이 실패해도 끈다. 꺼져 있으면 새 주문은 `order_switch_off`이고 증권사로 0회 나간다.
- **기능 집합 문**: 서명 검증 다음, 장부에 올리기 전에 `capability_gate`가 명령을 계좌의 기능 집합과 견준다(`TradingCapabilities::allows`). 지정가·시장가·최유리와 거래소가 집합에 있어야 하고, 정정은 정정 규칙이 `none`이 아니고 가격 종류가 집합에 있어야 하며, 수량을 준 취소는 부분 취소가 켜져 있어야 한다. 밖이면 `unsupported`이고 증권사로 나가지 않으며 감사 기록도 장부 기록도 남지 않아 같은 멱등 키를 다른 명령에 다시 쓸 수 있다. 모으기 임대 실행도 같은 문을 지난다.
- **멱등 키**: 셀이 계정마다 주문 장부를 둔다. 장부에는 멱등 키 → 주문 내용과 결과(최근 10,000개), 마지막 스위치 서명 시각이 있다.
  - 장부는 Actor와 따로 살아서, Actor가 바뀌거나 사라져도 남는다. 계정에 Actor가 없고 24시간 쓰이지 않은 장부만 지운다. 그래서 다시 연결한 뒤에도 같은 키는 다시 나가지 않고, 옛 스위치 서명도 다시 통하지 않는다.
  - 같은 키에 같은 주문이면 증권사로 다시 보내지 않고 처음 결과를 `duplicate: true`로 돌려준다.
  - 같은 키로 진행 중이면 그 결과를 기다린다. 같은 키에 다른 주문이면 `idempotency_conflict`다.
- **감사**:
  - 보내기 전에 `OrderIntent`를 `api`의 감사 로그에 남긴다. 남기지 못하면 보내지 않고(`broker_unavailable`) 그 키를 다시 쓸 수 있게 둔다.
  - 보낸 뒤 `OrderResult`(`accepted`, `refused`, `unknown`, 중복이면 `duplicate`)를 남긴다.
  - 기록은 `AuditSink`로 보낸다. 운영은 `HttpAudit`(`POST {api}/internal/v1/audit`, `TIKK_API_INTERNAL_TOKEN` Bearer)다. `api`는 게이트웨이가 남기는 사건(증권사 연결·해제, 주문 스위치, 주문 의도·결과)만 받는다.
- **보내기**: 주문 우선순위로 한도 창을 지난다. 키움 주문 쓰기 네 TR은 한 창이고, 한투는 키 창 하나다.
  - 키움: 매수 `kt10000`, 매도 `kt10001`, 정정 `kt10002`, 취소 `kt10003`.
  - 한투: 현금 매수 `TTTC0012U`, 현금 매도 `TTTC0011U`, 정정·취소 `TTTC0013U`.
  - 정정·취소는 미체결 조회(`ka10075`, `TTTC0084R`)로 원주문을 찾아 키움은 원주문의 거래소, 한투는 지점번호(`KRX_FWDG_ORD_ORGNO`)와 거래소를 싣는다. 취소 수량이 없으면 남은 수량 전부다. 원주문이 없으면 `business_rejected`, 시장가 정정은 `unsupported`이고, 둘 다 증권사로 보내지 않는다.
- **다시 보내기**(ADR 0029의 "한 번만 보낸다"와 ADR 0035의 예외):
  - 한도 초과 응답이면 창이 빌 때 같은 본문을 최대 두 번 더 보낸다(`ORDER_RATE_LIMIT_RESENDS`).
  - 전송 실패나 시간 초과처럼 결과를 모르면 다시 보내지 않고 `unknown`과 `manualActionRequired: true`로 답한다. 증권사 응답이 5xx이거나 읽을 수 없는 것(키움 `Transient`·`Protocol`·`Unknown`, 한투 `Unknown`)도 같다. 같은 키로 다시 와도 다시 보내지 않는다.
  - 계좌 WSS가 끊겨 요청 작업이 중간에 멈추면 결과를 가린다. 보내기 전이면 장부에서 지워 그 키를 다시 쓸 수 있게 하고, 보내기 시작한 뒤면 `unknown`으로 닫는다.
- **한투 키 고르기**: 키가 여럿이면 그 계좌로 조회에 성공해 확인된 키에만 주문과 체결통보 구독을 보낸다. 한투 키가 하나면 그 키로 보낸다.
- **운영 연결**: `Gateway`의 기본 감사 저장소는 `NoAudit`(늘 실패)이다. 실행 파일(`src/main.rs`)은 늘 `with_audit(HttpAudit)`를 연결하고, `TIKK_GW_API_URL`·`TIKK_GW_INTERNAL_TOKEN`이 없으면 뜨지 않는다.

## 불확정 대조(`reconcile.rs`)

[ADR 0080](adr/0080-brokers-are-added-as-a-closed-enum-with-adapter-modules-accounts-announce-capabilities-and-unknown-orders-are-reconciled-by-the-gateway.md)의 결정을 구현한다. 결과를 모르는 주문은 다시 보내지 않고 게이트웨이가 조회로 맞춘다.

- **등록**: 지정가·시장가 신규 주문(`Place`)이 `unknown`이 되면(전송 실패·시간 초과, 보내는 도중 연결이 끊김) 장부가 계좌별 "확정 전" 목록에 올린다. 정정·취소는 올리지 않는다. 장부의 멱등 키 기록은 그대로 `unknown`이라 같은 키로 다시 와도 다시 나가지 않는다.
- **대조 일꾼**: 셀 프로세스가 0.5초마다 `sweep`을 돌린다(`spawn_reconciler`). 차례가 된 항목마다 미체결(`ka10075`·`TTTC0084R`)과 당일 체결(`kt00007`·한투 체결 조회)을 한 번씩 읽는다. 조회는 화면 우선순위(`Screen`)로 한도 창을 지나므로 주문(`Order`)을 밀어내지 않는다. 키움 주문 쓰기 네 TR은 조회 TR과 창이 다르다.
- **후보**: 종목·방향·수량이 같고 보낸 시각 5초 전 이후에 생긴 주문이다. 지정가는 가격까지 같아야 하고(체결은 지정가보다 나쁘지 않아야 한다), 시장가·최유리는 가격을 보지 않는다. 체결은 한 주문번호의 수량 합이 보낸 수량과 같아야 하고, 거래소는 SOR이 아니면 같아야 한다. 장부가 이미 접수로 아는 주문번호는 후보에서 뺀다.
- **판정**: 후보가 정확히 하나면 그 주문번호로 확정한다(접수). 없으면 2초 뒤 한 번 더 보고 그래도 없으면 `not_placed`로 확정한다. 후보가 둘 이상이거나 조회가 세 번 연달아 실패하면 사람이 맞춘다. 3초 간격으로 다시 시도하고 Actor가 없으면 실패로 세지 않는다.
- **체결 통보**: 같은 계좌의 `AccountUpdate::OrderChanged`가 오면 확정 전 항목의 차례를 앞당긴다. 조회가 찾은 주문번호가 그 통보의 주문번호와 같으면 근거는 `fill_notice`, 아니면 `probe`다.
- **확정**: 장부 기록을 확정 결과로 바꾸고(접수면 `OrderAccepted`, 접수 안 됐으면 재시도 가능한 실패), 감사에 `OrderResult { resolved { orderNo?, by } }`를 남기고, 계좌 사건 채널로 `GatewayEvent::OrderResolved { target, idempotencyKey, orderNo?, by }`를 낸다. 같은 키로 다시 오면 접수는 `duplicate: true`로 돌려준다.
- **계좌 울타리**: 확정 전 항목이 있는 계좌(증권사·계좌번호)의 새 `Place`는 장부에 올리기 전에 `unknown_pending`으로 거절하고 증권사에 나가지 않는다. 모든 항목이 사람 몫이면 `manualActionRequired: true`다. 취소·정정은 통과한다. 탭이 여럿이어도, 모으기 임대 실행이어도 같은 장부를 지난다.
- **사람이 맞추기**: `GatewayCall::ResolveOrder { resolution }`가 확정 전 항목을 내리고 근거 `user`로 확정한다. `resolution`은 `SignedOrderResolution`(기기 공개키, 멱등 키, 주문번호?, 서명 시각, 서명)이고 서명 입력은 `tikk-order-resolve-v1\n<멱등 키>\n<주문번호|none>\n<서명 시각>`이다. 주문·스위치와 같이 기기 키 대조, 서명 시각 창, 서명 검증을 장부에 닿기 전에 거치며 어긋나면 `bad_signature`·`stale_signature`다. 주문번호를 주면 접수, 안 주면 접수 안 됨이다. 확정 전 항목이 아니면 `business_rejected`다.
- **셀이 다시 떴을 때**: 장부는 메모리라 사라진다. 계정의 첫 요청이 오면 `api`의 `GET /internal/v1/orders/unresolved?account=`(내부 토큰 Bearer)로 최근 24시간 안에 결과가 없거나 `unknown`에서 멈춘 의도를 받아 장부에 `unknown`으로 되살리고 확정 전 목록에 올린다. 이때 주문 요청은 되살리기가 끝날 때까지 `broker_unavailable`로 거절하고(못 읽으면 5초 뒤 다시), 추측하지 않는다. 24시간이 지난 항목은 목록에서 빠진다.
- 사용자에게 가는 문구에는 증권사 이름과 점검·장애 표현을 넣지 않고 증권사 응답 원문도 싣지 않는다. 이 절의 오류는 코드만 돌려준다.

## 모으기 임대 실행(`accumulate.rs`)

[ADR 0065](adr/0065-multi-day-lease-keeps-a-sealed-broker-key-that-only-gateway-cells-open-for-signed-accumulate-rules.md)의 여러 날 임대를 받는 내부 경로다. 브라우저 없이 `api` 예약기가 부른다.

- `POST /internal/v1/accumulate/run`은 `Authorization: Bearer <내부 토큰>`이 맞아야 한다. 임대 수신 키·그 인증서·내부 토큰을 `Gateway::with_lease_runner`로 줄 때만 열리고, 아니면 `404`다. 금고는 `GET /v1/gateway-lease-key`(금고 출처 CORS)로 임대 수신 키 인증서를 받는다. `api` 예약기는 `TIKK_API_GATEWAY_INTERNAL_URL`(셀 기준 주소, `{cell}` 자리)에 경로를 붙여 부른다.
- `POST /internal/v1/revoke`(`{account}`, 같은 내부 토큰)는 그 계정의 Actor를 유예 없이 끝낸다(`Cell::revoke`). `api`는 모으기 임대를 끄거나 바꾸거나 계정을 지울 때 저장소를 바꾸기 **전에** 부른다. 회수가 실패하면 `503 gateway_unavailable`로 답하고 임대·계정을 그대로 두어 다시 시도할 수 있다.
- `api` 예약기는 한 계정의 같은 분 규칙을 차례로 보낸다. 셀은 한 계정의 연결을 동시에 하나만 받아(`Busy`) 겹쳐 보내면 뒤 규칙이 `rate_limited`로 거절되기 때문이다. 계정끼리는 최대 16개를 동시에 보낸다. 선점한 계획이 그 뒤 바뀐 규칙 범위를 벗어나면 새 계획으로 바꿔 보낸다.
- 본문은 `AccumulateRunRequest`(계정, 셀, 기기 공개키, 임대 봉투, 서명된 규칙, 실행 계획, 실행일)다. 처리 순서:
  1. 규칙 서명을 기기 공개키로 검증하고 키 지문이 규칙의 것과 같은지 본다(`bad_rule`). 만료됐으면 `rule_expired`.
  2. 실행 계획이 규칙 범위 안인지 본다(`AccumulateRule::order_for`). 주문 방식이 맞고, 지정가와 기준가가 상한가 이하이고, 금액 기준이면 수량×단가가 회당 금액 이하, 수량 기준이면 회당 수량 이하다(`out_of_range`).
  3. 임대 봉투(`LeaseToGateway`, 최대 90일)를 임대 수신 키로 연다. AAD는 요청의 계정과 **규칙에 서명한 기기 키 지문**이다. 그래서 다른 기기나 다른 계정의 봉투로는 열리지 않는다(`no_lease`). 봉투는 날마다 다시 열므로 재전송 표를 쓰지 않는다.
  4. 봉투의 키로 그 계정의 Actor를 묶는다(`connect_keys`). 키가 같으면 있던 Actor에 다시 붙고, 임대가 바뀌어 키가 다르면 Actor를 새 키로 바꾼다. 임대는 `MarketClose`로 둔다. 브라우저의 수동 주문 스위치는 건드리지 않는다.
  5. 멱등 키 `acc-<규칙 id>-<실행일>`로 기존 주문 경로(멱등 장부, 감사 의도·결과, 한도 창)를 탄다. 주문 허용은 Actor의 스위치가 아니라 봉투의 `orderAllowed`로 정하고, 꺼져 있으면 `order_switch_off`로 건너뛴다.
- 답은 `AccumulateRunReply`(`accepted`, `skipped`, `refused`)다. 건너뛰면 증권사로 아무것도 보내지 않고 주문 의도 감사도 남기지 않는다.

## 앱 화면 쪽 연결(`web/src/gateway/`)

- 문서에 `<meta name="tikk-gw" content="wss://gw.tikk.trading/v1/gateway">`가 있을 때만 쓴다. 없으면 주문·계좌 창은 지금처럼 `/api/trading/*`·`/api/system/orders`를 쓴다.
- **연결 워커**(`hub.ts`, `worker.ts`): SharedWorker 하나가 탭 수와 무관하게 계좌 WSS를 하나만 연다. SharedWorker가 없으면 탭 안에서 같은 코드를 돌린다.
  - 입장권(`gw`)은 보이는 탭에 부탁해 받는다. 연결 직후 첫 메시지가 `ConnectReply`여야 요청을 보낸다.
  - 요청은 탭마다 번호를 바꿔 실어 보내고, 답은 보낸 탭에만 돌려준다.
  - 계좌 구독(`watch_account`)은 보이는 탭이 원하는 계좌의 합집합이다. 다시 붙으면 다시 보낸다. 계좌 알림은 그 계좌를 보는 탭에만 간다.
  - 보낸 뒤 끊긴 요청은 "보낸 뒤 답 없음"으로 돌려준다. 보내지 못한 요청은 15초 기다렸다 "보내지 못함"으로 끝내고 나중에 보내지 않는다.
  - 150초 동안 소식이 없는 탭은 쓸어 낸다. 숨은 탭의 타이머가 1분 단위로 묶여도 남도록 길게 잡았다. 쓸어 낼 때 그 탭의 요청에는 모두 "답 없음"으로 답한다.
  - 끊긴 동안 내린 구독은 다시 붙을 때 `unwatch_account`로 내린다. 금고에서 다시 연결하면 소켓이 열려 있어도 구독을 다시 보낸다(Actor가 바뀌면 감시가 사라지기 때문이다).
  - Actor가 없으면(첫 메시지 `ConnectRejected`, 닫힘 4404) `not_connected`로 답한다. 금고에서 키를 연결하거나 30초가 지날 때까지 다시 붙지 않는다.
  - 다른 끊김은 1·2·5·10초 간격으로 다시 붙는다. 마지막 탭이 떠나면 소켓을 닫는다(Actor는 유예로 넘어간다).
- **주문 서명**(`signing.ts`): 기기 서명 키로 `SignedOrder`·`SignedOrderSwitch`를 만든다. 서명 입력 글자는 Rust의 `signing_input`과 같다. 두 쪽 시험이 같은 문자열을 고정한다.
- **기존 창에 맞추기**(`orders.ts`): 주문 창·잔고·계좌 고르기는 그대로 두고, `orderApi.ts`와 `api/system.ts`의 함수만 게이트웨이로 바꾼다.
  - 계좌 참조는 `kiwoom:1234567890`처럼 증권사와 계좌번호다.
  - 주문 명령 ID(`cmd-<uuid>`)를 멱등 키로 쓴다. 그래서 "다시 보내기"는 같은 키로 나가고 게이트웨이가 한 번만 보낸다.
  - 결과를 모르는 주문(`unknown`)이 있으면 "조회로 확인"으로 정리하기 전까지 신규·정정·취소를 내지 않는다(지금 서버의 `unknown_pending`과 같다). 같은 명령의 다시 보내기만 허락한다.
  - 보낸 뒤 답을 못 받은 주문과 멱등 키 충돌도 `unknown`이다.
  - 명령 목록은 브라우저 `localStorage`(`tikk-gw-commands:<계좌>`)에 둔다. 그래서 다른 탭과 새로고침에도 막힘이 남는다. 저장소를 못 쓰면 그 탭의 메모리에만 둔다.
  - 다시 보내기는 그 명령 ID로 처음 서명한 명령을 그대로 싣는다(정정 수량이 그 사이 바뀌어도 같다). 일괄 취소의 멱등 키는 일괄 ID와 주문번호의 SHA-256이다.
  - 정정·취소는 미체결의 종목과 남은 수량으로 원주문을 가리킨다. 통합(`combined`)은 SOR이다.
  - 주문 가능 금액은 `buying_power`(키움 `kt00011`, 한투 `TTTC8908R`), 당일 체결은 `fills`(키움 `kt00007`, 한투 `TTTC0081R`)로 읽는다. 게이트웨이에서는 미수 정책을 바꿀 수 없어 주문 가능 금액은 현금 기준(`cash_only`)으로 답하고, 미수 정책 바꾸기는 안내 문구로 거절한다.
  - 주문 스위치는 시스템 설정의 키 연결 칸 아래(`GatewayOrderSwitch`)에서 켠다. 켤 때는 첫 계좌번호 끝 2자리를 꼭 넣어야 한다. 게이트웨이 스위치는 Actor 하나에 걸리므로 연결된 모든 계좌에 함께 적용된다.
  - 주문 상태는 계좌 WSS가 새로 열릴 때와 금고 연결이 성공했을 때 다시 읽는다.
  - 계좌 알림이 오면 그 계좌의 미체결·잔고·명령 조회를 바로 다시 한다. 폴링은 그대로 둔다.

## 디스크와 로그

- 라이브러리 소스에 파일·환경 변수·표준 출력 쓰기가 없다(시험이 소스를 검사한다). 예외는 실행 파일 `src/main.rs`뿐이다. 600 권한 env 파일 하나를 읽고, 키 도구(`new-seed`·`new-root`·`root-public`·`certify`)의 결과를 표준 출력에 쓴다. 셀을 띄운 뒤에는 쓰지 않는다.
- 로그에는 셀 번호, Actor 수, 증권사, 오류 범주만 남긴다. 시험이 합성 앱키·시크릿·토큰 문자열이 로그와 `Debug` 출력에 0회 나오는지 본다.
- 프로세스 제약은 systemd 유닛(`deploy/multiuser/tikk-gw@.service`)이 건다. 셀마다 `DynamicUser`로 OS 사용자가 다르고, `ProtectSystem=strict`(읽기 전용 루트), `LimitCORE=0`, `SystemCallFilter=@system-service`에서 `@debug`·`@privileged` 등을 뺀 seccomp, `ProtectProc=invisible`, `NoNewPrivileges`, `MemoryDenyWriteExecute`다. `PR_SET_DUMPABLE 0`은 따로 부르지 않는다. 셀 사용자의 다른 프로세스가 없어 같은 uid의 ptrace·`/proc/<pid>/mem` 접근이 생기지 않고 코어도 0이라서다(root는 어느 쪽이든 막지 못한다). 그래서 작업 공간의 `unsafe_code = "forbid"`를 그대로 둔다.
