# 금고 출처(vault)와 키 봉투

멀티유저 구조([ADR 0060](adr/0060-multi-user-service-splits-three-planes-with-gateway-cells-and-a-separate-vault-origin.md), [ADR 0082](adr/0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md), [ADR 0085](adr/0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md))에서 증권사 키를 보관하고 직결 엔진 워커(`crates/direct-engine/`, `crates/engine-wasm/`)를 돌리는 `vault.tikk.trading`의 정적 번들이다. 코드는 `web/src/vault/`(번들 입구 `web/vault.html`)이고, 앱 화면 쪽은 `web/src/vault-client/`다. 아래 "흐름"·"봉투"·"모으기 임대"의 서버 게이트웨이 경로는 [ADR 0085](adr/0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md)로 퇴역했으며, 웹에 남은 죽은 게이트웨이 경로는 2차 `gw-retire-b`에서 제거한다.

## 흐름

1. 앱 화면은 문서에 `<meta name="tikk-vault" content="https://vault.tikk.trading/vault.html">`가 있을 때만 시스템 설정의 "증권사 · 계좌" 자리에 금고 iframe과 "게이트웨이에 연결" 단추를 보인다. 없으면 지금 화면 그대로다.
2. 사용자는 먼저 마법사의 첫 단계(증권사 고르기)에서 증권사를 고른다. 카드마다 프로필(`web/src/api/generated/brokerProfiles.ts`)에서 읽은 지원 칩(주문 유형 수, 체결 통보, NXT, 정정)과 주의 칩(IP 등록 필요·미확인, 연결 중 시크릿 보관, 토큰 하나만 유효)을 보인다. 켜지지 않은 증권사는 "준비 중"으로 누를 수 없다. 고른 뒤 포털 링크와 IP 등록 안내는 `web/src/lib/brokerGuides.ts`의 증권사별 문구를 쓰고, IP 등록이 필요 없는 증권사(`EgressRule::NotRequired`)는 IP 단계 항목을 접는다. 이어서 iframe 안(금고 출처)에서 키 이름, 앱키, 시크릿을 넣는다. 입력 칸은 고른 증권사 프로필의 `key_fields`가 정한다. 한국투자 키는 체결통보용 HTS ID(영문·숫자 16자 이하)와 계좌번호(8-2자리)를 선택으로 넣는다. 한투는 토큰으로 계좌번호를 알려 주지 않아서, 계좌번호를 넣어야 앱 화면의 계좌 목록에 나온다. 게이트웨이는 이 값을 확인된 계좌로 쓰지 않는다. 금고는 `extractable: false` AES-GCM-256 키로 감싸 금고 출처의 IndexedDB(`tikk-vault`)에 둔다.
3. "연결"을 누르면 앱 화면이 기기 서명으로 `gw` 입장권을 받아 금고에 `connect` 명령으로 넘긴다. 입장권은 60초짜리이고 비밀값이 아니다.
4. 금고는 다음 순서로 키를 보낸다.
   1. 같은 사이트의 `api`에 사용자 쿠키로 `GET {앱 출처}/v1/session`을 묻는다. 세션 계정이 입장권의 계정과 다르면 키를 보내지 않는다(`account_mismatch`). 로그인 상태를 모르면 보내지 않는다(`not_signed_in`). 앱 출처의 스크립트가 공격자 계정의 입장권을 넘겨 사용자의 키를 공격자 Actor로 보내는 길을 막는다. `api`는 `TIKK_API_VAULT_ORIGIN`으로 정한 금고 출처에만 이 응답의 자격 증명 CORS를 연다.
   2. 게이트웨이 키 인증서(`GET {gw}/v1/gateway-key`)를 번들 설정의 루트 공개키(ECDSA P-256)로 확인한다.
   3. 키 묶음(`KeyBundle`: 키, 아직 쓸 수 있는 되받은 토큰, 금고 되받기 공개키)을 HPKE로 봉한다. 묶음은 DHKEM(P-256, HKDF-SHA256), HKDF-SHA256, AES-256-GCM이다.
   4. 봉투를 `POST {gw}/v1/keys`에 `Authorization: Bearer <입장권>`, `application/octet-stream`으로 보낸다.
5. 게이트웨이는 봉투를 열어 Actor를 만들고, 새로 발급한 토큰을 금고의 되받기 공개키로 봉해 돌려준다(`KeysAccepted.sealedTokens`). 금고는 그것을 열어 저장한다. 다음 연결에서는 토큰을 함께 보내 발급을 건너뛴다.
6. 계좌 WSS(`GET {gw}/v1/gateway?ticket=`)는 퇴역 전 게이트웨이 경로로, `web/src/gateway/`의 죽은 연결 워커 코드는 2차 `gw-retire-b`에서 제거한다. 현재 직결 모드에서는 아래 "엔진 워커" 경로만 사용한다.

## 봉투

- 형식과 AAD는 `crates/contract/src/envelope.rs`를 따른다. AAD는 용도, 수신 키 번호, 계정 ID, 기기 키 지문, 만료 시각, 일회용 값이다. 금고는 계정 ID와 기기 키 지문을 입장권의 claims에서 읽는다. 게이트웨이는 같은 값을 자기가 검증한 입장권에서 꺼내 AAD를 만든다. 그래서 다른 계정의 입장권으로 보낸 봉투는 열리지 않는다.
- 만료는 최대 120초이고 금고는 60초로 봉한다. 게이트웨이는 연 봉투의 일회용 값을 만료까지 기억해 재전송을 거절한다. 열리지 않는 봉투는 일회용 값을 기억하지 않는다.
- Rust(`hpke` 크레이트)와 TS(`web/src/vault/hpke.ts`, WebCrypto)가 서로 봉한 봉투를 여는지 `web/src/vault/hpke.fixture.json`으로 양쪽에서 시험한다.

## 메시지

- 금고는 브라우저가 조상 출처(`location.ancestorOrigins`)를 알려 주면 그것이 설정의 앱 출처 하나인지 본다. 아니면 화면을 그리지 않는다. 기본 막이는 호스팅의 `frame-ancestors`다.
- 앱 화면과 금고는 `postMessage`로만 말한다.
  - 금고는 설정의 앱 출처에서, 그리고 부모 창에서 온 메시지만 받는다. 답은 그 출처로만 보낸다.
  - 앱 화면은 금고 출처의 그 iframe에서 온 답만 받는다.
- 명령은 `connect`, `disconnect`, `lock`, `status`, `view`, `lease`, `sync_seal`, `sync_open` 여덟이다. `view { view: "list" | "keys" | "sync", broker? }`는 키 등록 마법사와 관리 화면에 맞춰 금고 iframe 안의 표시를 바꾼다. `keys` 보기의 `broker`(프로필에 있는 증권사만, 아니면 `unknown_command`)는 그 보기에서 쓸 증권사이고, 증권사 고르기 칸은 목록 보기에만 있다. 답은 키 수, 증권사, 연결 여부와 `lease`의 임대 봉투(게이트웨이 임대 키로만 열린다), `sync_seal`의 암호문 묶음뿐이고, 키나 토큰을 평문으로 돌려주는 명령은 없다. 모르는 명령은 `unknown_command`다.
- 키를 저장하면 `changed`(`key_saved`)를, 지우면 `changed`(`key_removed`)를 요청 없이 보낸다. 앱은 `key_removed`를 받으면 게이트웨이에 `detach`를 보내 Actor를 끝내고 모으기 임대를 끈다. 앱 탭이 없으면 다음 연결까지 Actor가 유예 동안 남는다.
- 키 입력 폼은 순수 함수 `web/src/lib/keyShape.ts`로 앞뒤 공백 정리, `appkey:`·`secretkey=` 이름표 떼기 제안, 한글·가운데 공백·따옴표·앱키/시크릿 동일·16자 미만 경고를 보인다. 경고는 저장을 막지 않는다. 키 이름을 비우면 기본 별칭(`키움 1`, `한투 1` 등)을 붙인다.
- 게이트웨이 `POST {gw}/v1/keys` 거절 응답은 `refusal`(`ip_not_registered`·`key_rejected`·`broker_down`)과 상태 코드(`409 key_in_use`, `429 rate_limited`, `503 cell_full`)를 좁은 검증기(`mapGatewayRejection`)로 `VaultFailure`(`ip_not_registered`·`key_rejected`·`broker_unavailable`·`key_in_use`·`busy`·`cell_full`)에 옮긴다. 칸이 없으면 기존 `rejected`로 물러난다. 사용자에게 보이는 실패 문구는 증권사 이름과 점검·장애 표현 없이 "증권사가 …" 중립 문구만 쓴다.

증권사 목록(금고 입력 칸, 토큰 증권사 검사, 고르기 카드)은 손으로 적은 표 없이 생성 프로필과 `Broker` 타입에서 나온다. 증권사별 이름·포털·발급 안내 문구는 `Record<Broker, BrokerGuide>`라서 새 증권사를 프로필에 넣으면 안내 문구가 빠진 채 컴파일되지 않는다. 키 지문에 들어가는 증권사 wire 값(`BROKER_WIRE`)만 `contract::Broker::wire`와 같게 손으로 맞춘다. 게이트웨이가 켠 증권사 목록(`GET {gw}/v1/brokers`)은 아직 게이트웨이에 없어서 고르기 카드는 `web/src/vault-client/brokers.ts`의 `enabledBrokers()`(지금은 생성 프로필 전부)를 쓴다. 게이트웨이 경로가 생기면 이 함수만 바꾼다.

## 모으기 임대

[ADR 0065](adr/0065-multi-day-lease-keeps-a-sealed-broker-key-that-only-gateway-cells-open-for-signed-accumulate-rules.md)의 여러 날 임대다. 앱 화면이 `lease` 명령(입장권, 만료 초, 주문 허용)을 보내면 금고는 연결 때와 같이 로그인 계정과 입장권 계정이 같은지 보고, `GET {gw}/v1/gateway-lease-key` 인증서를 루트 키로 검증한 뒤 `{keys, orderAllowed}`를 `lease_to_gateway` 봉투로 봉해 `leased` 답에 싣는다. 만료는 지금부터 90일 안이어야 한다(`bad_lease`). 앱은 봉투를 `PUT /v1/accumulate/lease`로 api에 맡긴다. api에는 임대 개인키가 없어 열 수 없고, 게이트웨이 셀만 매일 실행 때 연다.

## 배포 설정

- 금고는 같은 출처의 `vault-config.json`을 읽는다. 앱 출처와 게이트웨이 주소를 런타임 인수로 받지 않는 것은 다른 사이트가 금고를 끼워 자기 입장권으로 키를 빼 가지 못하게 하려는 것이다. 직결 모드(`direct: true`)에서는 `gatewayUrl`·`rootPublicKey`를 두지 않으며, 금고는 `connect`·`lease` 명령을 `unknown_command`로 거절한다.

  ```json
  { "direct": true, "appOrigin": "https://tikk.trading" }
  ```

  게이트웨이 모드(`TIKK_DIRECT=off`, `vault-csp-gateway`)는 [ADR 0085](adr/0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md)로 폐지됐다.

- 금고 응답 헤더. 값은 `web/src/vault/headers.ts`의 `vaultContentSecurityPolicy`·`vaultWorkerContentSecurityPolicy`가 변형(`"web"` | `"app"`)을 받아 한 곳에서 정하고, `deploy/multiuser-install`이 `vault-csp.caddy`에 `(vault-csp-direct)`(게이트웨이 출처 없음)를 쓰며 `deploy/multiuser/Caddyfile`이 그 값을 쓴다. 앱 변형(`"app"`)은 `connect-src` 끝에만 `http://127.0.0.1:* ws://127.0.0.1:*`를 더하고, 서버는 요청 `User-Agent`에 `TikkDesktop/<판>` 표식이 있을 때만 `/app/*` 경로(`/app/vault.html`, `/app/assets/*`, `/app/vault-config.json`)에 `(vault-csp-direct-app)`·`(vault-worker-csp-app)`과 `Cache-Control: private`, `Vary: User-Agent`를 붙여 응답한다. `User-Agent` 표식이 없는 `/app/*` 요청은 404다. 저장소의 Caddyfile은 표식 파일을 보지 않는다. 다만 설치는 `/vault-app-direct` 표식 파일을 계속 게시한다. 서버의 Caddyfile이 이 파일을 보는 옛 판(`try_files /vault-app-direct`)이어도 `/app/*`가 동작해야 해서다. 교체 절차와 표식을 없앨 조건은 [여러 사용자 서비스 배포](multiuser-deploy.md#서버-caddyfile-교체와-vault-app-direct-표식)에 있다. `src/vault/headers.test.ts`가 네 조각(문서·워커 × 웹·앱)을 Caddyfile과 바이트로 대조한다:

  ```text
  Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; worker-src 'self'; connect-src 'self' https://tikk.trading https://api.kiwoom.com wss://api.kiwoom.com:10000 https://api.ipify.org; frame-ancestors https://tikk.trading; base-uri 'none'; form-action 'none'
  Origin-Agent-Cluster: ?1
  ```

  웹 브라우저의 금고 헤더는 바뀌지 않는다. e2e(`web/e2e/vault.spec.ts`)는 웹 헤더에서 `127.0.0.1` 연결이 CSP로 막히고 앱 헤더에서는 합성 다리에 닿음을 확인한다. 앱 화면 CSP의 `frame-src`에 금고 출처가 있어야 한다.
- 번들은 Vite의 둘째 입구(`vault.html`)다. 금고 청크는 앱 코드를 import하지 않는다(생성 타입은 타입 전용 import).

## 금고 동기화(기본 꺼짐)

[ADR 0066](adr/0066-vault-sync-stores-only-a-password-encrypted-blob-the-server-cannot-open.md). `api`의 `/v1/vault-blob`은 세션과 기기 서명이 필요하다.

| 요청 | 서명 입력 | 답 |
|---|---|---|
| `GET` | `tikk-vault-blob-v1\nget\n{서명 시각}`을 `x-tikk-signed-at`·`x-tikk-signature` 헤더로 | `VaultBlobView`, 없으면 `404`, 한 시간 20번을 넘으면 `429` |
| `PUT` `VaultBlobPut` | `…\nput\n{읽은 판}\n{판}\n{형식}\n{KDF}\n{salt}\n{iv}\n{암호문 SHA-256 base64url}\n{서명 시각}` | `VaultBlobView`, 판이 다르면 `409 VaultBlobConflict` |
| `DELETE` `VaultBlobDelete` | `…\ndelete\n{읽은 판}\n{서명 시각}` | `204`, 판이 다르면 `409` |

서명 시각은 30초 안이고 세션마다 늘어나야 한다(입장권 요청과 같은 표시를 쓴다). 본문은 16KB까지다.

- 금고 명령 `sync_seal { version }`·`sync_open { blob }`. 금고가 자기 창에서 비밀번호를 받는다(켤 때 경고 세 줄로 비밀번호 분실 시 서버 복구 불가·초기화 후 재등록을 밝히고, 10자 이상·흔한 비밀번호·계정 ID 거절, 다섯 단어 문장 권하기). 봉하면 `sync_sealed { blob }`로 암호문만 앱에 준다. 풀 때 틀린 비밀번호는 GCM 인증 실패로 금고 안에서 끝나고 앱은 서버에 다시 묻지 않는다. 되살리기 화면의 "비밀번호를 잊었어요 → 동기화 금고 초기화(재등록)"를 누르면 `failed { code: "reset_requested" }`로 답해 앱이 확인 창을 띄우게 한다.
- 암호화: 지금은 PBKDF2-SHA256 600,000회(WebCrypto)로 AES-256-GCM 키를 만든다. AAD는 `tikk-vault-sync-v1`, 계정 ID, 형식, KDF, 판 번호다. Argon2id는 아직 번들에 없다(`src/vault/sync.ts`의 `derive`가 `argon2id` 묶음은 풀지 않는다).
- 앱 화면 `VaultSyncControls`가 서명해 올리고 받는다(`src/vault-client/sync.ts`). 판 번호는 기기 localStorage에 둔다. 감사 기록에서 이 기기가 아닌 지문의 `downloaded`가 보이면 "다른 기기가 내려받았다"고 알린다.

## 엔진 워커(직결 시세 · 앱 한투 다리)

- `vault.` 출처의 SharedWorker(`tikk-engine`)가 WASM 엔진(`direct-engine`)을 하나만 돌린다. 앱이 `engine_hello`를 보내기 전에는 워커도 만들지 않는다. 락 `tikk-engine`을 못 잡으면 `engine_unavailable(other_engine)`이다. 데스크톱 앱 안에서는 `web/src/shell/index.ts`의 `resolveVaultUrl`이 금고를 `/app/vault.html`로 열고, 금고 페이지(`vault/engine/page.ts`)가 같은 `/app/` 접두를 유지한 워커 스크립트 URL로 SharedWorker를 띄운다.
- WASM 바이트는 금고 페이지가 읽어 워커에 넘긴다. 워커는 자기 출처의 정적 파일을 따로 받지 않는다.
- 키움 토큰·REST·시세 소켓은 웹·앱 모두 워커가 직접 부른다. 주소는 `src/vault/engine/endpoints.ts` 상수이고, 시험용으로만 `vault-config.json`의 `kiwoomRestUrl`(https)·`kiwoomWsUrl`(wss)·`auditUrl`(https)로 바꾼다. 배포 설정에는 넣지 않는다.
- 데스크톱 앱의 한투 다리: 앱 화면이 `shell_info`로 받은 포트·입장권을 금고 iframe에 `shell_bridge {port, ticket}`로 넘긴다. 금고 문서는 LNA 권한 확보를 위해 첫 `OPTIONS` 확인 요청을 문서 컨텍스트에서 보낸 뒤 워커에 `shell_bridge`를 전달한다. 워커는 `EngineHandle.withCapabilities(..., kis)` 능력을 켜고, `vault/engine/kisBridge.ts`가 한투 REST(`http://127.0.0.1:<포트>/kis/{real|mock}/rest/...`, `x-tikk-bridge-ticket` 헤더)와 체결통보 WS(`ws://127.0.0.1:<포트>/kis/{real|mock}/ws`, `tikk-bridge.<입장권>` 서브프로토콜)를 운반한다. 앱에서는 `engine_hello`에 `place: "app"`을 실어 주문 의도 감사(`origin: "app"`)와 장부 동기화를 앱 자리로 기록한다.
- 워커가 금고 IndexedDB(`tikk-vault`)를 직접 열어 직결 가능한 증권사 키(`placement.web = direct`, 다리가 켜진 앱에서는 `kis` 포함), 주문 일지, 주문 스위치를 읽고 쓴다. 저장된 키에 유효한 `accountNo`가 있으면 `EngineService`가 `key_account` 사건으로 즉시 전파한다. 포트 메시지에는 앱키·시크릿·토큰을 담는 칸이 없다. 어느 금고 페이지에서든 키를 저장·삭제·되살리면 `BroadcastChannel("tikk-vault-changed")`로 바뀜만 알리고, 워커가 저장소를 다시 읽어 엔진에 반영한 뒤 지문·증권사·별칭 목록을 모든 포트에 방송한다.
- 모으기 등록 자리(빈 훅): `vault/engine/accumulateHook.ts`가 `AccumulateHost`·`AccumulateHook` 인터페이스와 등록기를 두고, `worker.ts`가 `web/src/accumulate-engine/register.ts`를 선택 glob으로 발견한다. 등록된 훅이 없으면 `accumulate` 포트 메시지는 `failed(unsupported)`로 거절하고 추가 타이머·요청을 만들지 않는다.
- 탭 생존: 금고 iframe이 탭마다 배타 Web Lock `tikk-engine-tab:<무작위>`를 쥐고 이름을 `hello`에 싣는다. 워커는 같은 잠금을 기다리다 얻으면 그 포트를 내린다. `pagehide`의 `bye`는 빠른 길로 남긴다.
- 토큰·앱키·요청 본문은 콘솔과 IndexedDB에 남기지 않는다.
- `lock`은 모든 키를 엔진에서 빼고 소켓을 닫으며 모든 포트에 `locked`를 알린다. 다음 `engine_hello`까지 키 동기화와 새 주문을 받지 않는다.

### 이 키 쓰지 않기

- 기기 설정이다. 금고 IndexedDB의 `engineDisabledKeys`(지문 목록, 봉인 저장)에만 두고 동기화 묶음에는 넣지 않는다.
- 쓰지 않는 키는 `set_key_disabled`를 먼저 보낸 뒤 `add_key`하므로 이 기기에서 토큰을 받지 않는다.

### 앱 포트 메시지(직통 MessagePort)

- 포트 넘기기: 앱이 금고 iframe에 `engine_hello {id, version, claimFirst?, measure?}`를 보내면 금고 iframe은 `MessageChannel`을 만들어 한쪽을 SharedWorker에 넘기고 다른 한쪽을 `postMessage({type: "engine_port", version}, appOrigin, [port])`로 부모 탭에 한 번 넘긴다. 그 뒤 모든 엔진 메시지는 이 `MessagePort`를 통해 앱 탭과 SharedWorker 사이에서 직접 오가며 금고 페이지를 지나지 않는다. 금고 iframe에는 워커 띄우기, 포트 넘기기, 탭 생존 잠금만 남는다.
- 워커 입구 검증: 워커는 포트에서 받은 모든 입력을 믿지 않고 입구 파서(`portProtocol.ts`의 `parseAppPortMessage`)로 모양과 허용 목록을 거른다.
- 앱 → 워커(포트): `command {id, command}`(`want_symbols` 1,000개 이하·`set_key_disabled`·`key_in_use_elsewhere`·`key_owner {id, owned}`·`retry_key`·`reconnect`), `order {id, order, tClick?}`, `order_switch {id, signed}`, `order_resolve {id, resolution}`, `query {id, target, query}`, `accumulate {id, action, payload?}`, `public_ip {id}`, `bye`. `add_key`·`place_order`·`remove_key` 등은 `unknown_command`로 거절한다. 금고 iframe은 `engine_command` 등 엔진 중계 명령을 받지 않는다(`unknown_command`).
- 워커 → 앱(포트): `ready {version}`, `locked`, `unavailable {reason}`(`version`·`no_shared_worker`·`other_engine`·`load_failed`), `keys`(비밀 없는 목록, 저장소 변경 때마다 모든 포트에 방송), `event`(키·자리·세션·`key_account`), `market`(배처 묶음), `order_result {id, key, outcome, text?, timing?}`, `order_event {event}`, `query_result {id, outcome}`, `accumulate_result {id, payload}`, `accumulate_event {event}`, `done {id}`, `failed {id, code}`.
- 금고 → 앱(창 메시지): `engine_port {version}`(포트 이전), `engine_unavailable {reason}`. 버전 상수는 `ENGINE_VERSION`(`protocol.ts`, 현재 `2`) 하나다. 판이 다르면 포트를 만들지 않고 `engine_unavailable(version)`만 답한다.
- 배처(`vault/engine/batcher.ts`): 한가할 때 첫 시세 프레임은 타이머 없이 즉시 보낸다. 직전에 보낸 지 `MARKET_COALESCE_MS`(4ms) 안에 온 것만 모아 창 끝에 한 번 보낸다. 같은 종목·거래소의 호가는 마지막 값만 남긴다.
- 구간 측정 시각 칸: 문서에 `<meta name="tikk-measure" content="on">`이 있을 때만 `engine_hello`에 `measure: true`를 싣는다. 이 포트에 나가는 `market` 메시지에만 `timing {t1, t2, t3}`(소켓 수신·엔진 출력·포트 전송, `performance.timeOrigin + performance.now()`)이 붙고, 앱이 `t4`(포트 수신)·`t5`(스토어 반영)를 붙여 `window.__tikkMeasure.market`에 쌓는다. 주문도 같은 방식으로 `tClick`·`tWorker`·`tAuditStart`·`tAuditEnd`·`tEngineSend`·`tAppResult`를 `window.__tikkMeasure.orders`에 쌓는다. meta가 없으면 시각 칸도 버퍼도 만들지 않는다.
- claim 먼저(`claimFirst`): 키움 토큰은 키당 하나만 살아서, 엔진이 토큰을 받으면 다른 곳(앱·다른 브라우저)의 토큰이 무효가 된다. 어느 포트든 `engine_hello`에 `claimFirst: true`를 실으면 그 워커는 키 주인(`key_owner`)이 확인되기 전까지 모든 키를 꺼진 키로 넣는다(`add_key` 앞의 `set_key_disabled(true)`). 없는 인사는 바로 켠다.
- `key_owner {id, owned}`: 앱이 키 주인 claim 결과를 알린다. `owned: true`이면 주인으로 표시하고 꺼짐을 풀어 토큰을 받는다(앞서 `owned: false`로 막힌 키면 `retry_key`도 함께 보낸다). `owned: false`이면 엔진에 `key_in_use_elsewhere`를 보내고 꺼진 채로 둔다. 저장된 `쓰지 않기` 키는 주인이어도 꺼져 있다. 주인 상태는 워커 메모리에 하나만 두고 저장하지 않으며, `lock`과 목록에서 빠진 키는 다시 "아직 주인 아님"이다.
- 브라우저에서 연속조회 헤더를 읽을 수 있음을 2026-12-06에 실제 키움 REST로 확인했다(키 없는 요청). 사전 요청은 200이고 `Access-Control-Allow-Origin: *`, `Access-Control-Allow-Headers`에 `authorization`·`api-id`·`cont-yn`·`next-key`, 응답에 `Access-Control-Expose-Headers: api-id,cont-yn,next-key,resp-cnt,user-data`가 있다. 그래서 엔진의 쪽 읽기(`cont-yn`·`next-key`)가 금고 출처 fetch에서 그대로 된다.
- `event`는 키 계좌번호를 읽으면 `key_account {key, account}`도 알린다. 키에 계좌번호 칸이 없는 증권사는 토큰을 받은 뒤 엔진이 계좌 조회(`ka00001`)로 읽고, 못 읽으면 5초 뒤 다시 묻는다. 새 포트에도 되풀이한다.
- 8050이면 엔진이 풀 전체를 멈추고 `event`로 `ip_registration_needed`를 알린다. 앱이 `reconnect`를 보낼 때만 다시 발급한다.

### 주문(워커 단일 소유, 서명된 주문, 의도 먼저)

- 주문·조회 책상(`OrderDesk`·`QueryDesk`), 멱등 일지, 주문 스위치, 감사 호출은 모두 SharedWorker(`EngineService`) 한 곳만 소유한다. 금고 페이지에는 주문 상태가 없다.
- 앱 → 워커(포트): `order {id, order, tClick?}`(`SignedOrder`), `order_switch {id, signed}`(`SignedOrderSwitch`), `order_resolve {id, resolution}`(`SignedOrderResolution`). 모양은 `portProtocol.ts`의 `parseAppPortMessage`가 거르고, 서명 검증은 하지 않는다. 서명은 감사 경로에서 api가 검증한다.
- 워커 → 앱(포트): `order_result {id, key, outcome, text?, timing?}`(`outcome`은 `GatewayOutcome`, `text`는 1904 같은 중립 문구), `order_event {event}`(`order_result`·`order_unresolved`·`order_manual`·`order_resolved`·`order_switch`·`account`). `account`는 계좌 소켓의 체결·잔고 변화 알림 `{target, update}`이고 계좌번호·주문번호·체결 수량뿐이라 비밀이 없다. 새로 붙은 포트에는 끝나지 않은 주문(`order_unresolved`)과 수동 확인 대상(`order_manual`)을 다시 알려 준다.
- 감사 호출은 워커가 직접 `<앱 출처>/v1/orders/{intent,result,switch,unresolved}`를 `credentials: "include"`로 부른다(15초 제한). `api`는 금고 출처의 CORS와 사전 요청을 허용한다.
- 책상 단계: `starting`(일지·스위치 읽기 → `claimed`·`permitted`를 `refused(not_connected)`로 정산 → `settled` 보고 밀어내기 → `/v1/orders/unresolved`로 되살리기) → `ready`. `starting` 동안 온 주문은 줄에 세웠다가 처리하고, 10초를 넘으면 `not_connected`로 답한다.
- 맡음은 동기다: `place`가 들어오면 어떤 `await`보다 먼저 메모리 색인에 키를 올려 같은 키의 둘째 요청이 첫 요청에 합류한다. `claimed` 일지 쓰기와 의도 감사 호출은 함께 시작하고, 둘 다 끝난 뒤 `sent`를 일지에 쓰고 나서야 엔진에 `place_order`를 보낸다. 의도 응답 유실 뒤 같은 맡음 안에서 다시 보낸 `duplicate`만 허가로 보고, 첫 응답 `duplicate`는 수동 확인으로 둔다.
- 스위치는 기기 설정이다. 금고 IndexedDB의 `engineOrderSwitch`(봉인)에 두고 기본은 꺼짐이며, 엔진이 준비되면 저장된 값을 엔진에 되돌린다. 켤 때만 감사가 성공해야 하고, 끌 때는 감사가 실패해도 끈다.
- 멱등 일지(`orderJournal`, 봉인, 24시간·2,000건 이하)가 곧 상태 기계이고 곧 감사 outbox다. 옛 레코드(상태 칸 없음)는 결과가 있으면 `reported`, 없으면 `sent`로 읽는다.

| 상태 | 뜻 | 들어오는 때 | 다시 켜졌을 때 |
|---|---|---|---|
| `claimed` | 이 키를 워커가 맡음 | `place` 도착 즉시(동기, `await` 전) | 보낸 적 없음이 확실 → 감사에 `refused(not_connected)` 보고 |
| `permitted` | `api`가 의도를 허가함 | 의도 응답 뒤 `sent` 쓰기 전 | 위와 같음 |
| `sent` | 엔진에 넘김 | 일지에 쓴 **뒤에만** 엔진 명령 | 결과 모름 → `/v1/orders/unresolved`로 되살리기·대조 |
| `settled` | 결과 확정, 감사 미보고 | 엔진의 `order_result`·`order_resolved` | 보고 재시도(이것이 outbox) |
| `reported` | 감사까지 끝 | 결과 보고 2xx 또는 404 | 24시간 뒤 정리 |

| 사건 | 동작 |
|---|---|
| 주문한 탭이 닫힘 | 워커가 계속 처리·감사 보고. 모든 남은 포트에 `order_result` 방송 |
| 한 탭이 잠금 | 워커가 `locked`로 전이하고 모든 포트에 방송. 새 주문은 즉시 `not_connected`. `sent` 주문은 일지에 남기고 결과 모름으로 답한 뒤 잠금 해제 때 되살려 대조. `settled` 보고는 잠금 중에도 계속 |
| 마지막 탭이 닫힘(워커 종료) | 다음 시작 때 일지 상태 표대로 복구 |
| 30초 넘어 늦게 온 접수 | 워커가 감사에 보고하고 모든 포트에 `order_result` 방송 |
| 탭이 비정상 종료됨 | 금고 iframe의 Web Lock `tikk-engine-tab:<무작위>`가 풀리면 워커가 포트를 내리고 그 탭의 구독 종목만 제거 |

- 결과를 모르는 주문(`unknown`)은 엔진이 열린 주문·체결 조회로 대조한다. 확정되면 `order_resolved`와 함께 감사 결과를 서명 없이 남기고, 사용자 확정(`engine_order_resolve`)은 서명을 붙여 남긴다.
- 주문 경로(`/api/dostk/ordr`)의 네트워크 오류는 브라우저가 보냈는지 알 수 없으므로 연결 실패가 아니라 응답 대기 실패로 엔진에 알려 `unknown`으로 대조한다.
- 1904(주문 불가 종목)는 원문을 앱에 보내지 않고 엔진의 중립 문구만 `text`로 보낸다.

### 계좌 조회와 공인 IP

- 앱 → 워커(포트): `query {id, target, query}`. `target`은 `{broker, brokerAccount}`, `query`는 `balance`·`holdings`·`open_orders`·`fills`·`buying_power {symbol, price}`다. 서명이 없다(읽기라서). 워커 → 앱(포트): `query_result {id, outcome}`(`GatewayOutcome`).
- `QueryDesk`는 워커에 하나만 두고 포트별 대기 표를 관리한다. 포트가 떠나면 그 포트의 대기만 정리하고, 잠그면 대기 중인 조회 모두에 `not_connected`로 답한다. 엔진이 준비되지 않았으면 `not_connected`로 바로 답한다.
- 앱 → 금고: `public_ip {id}`. 금고 페이지가 이때만 `https://api.ipify.org`를 한 번 부른다(쿠키·참조 주소 없음, 8초 제한, IPv4 모양만 받음). 금고 → 앱: `public_ip {id, ip}`, 실패는 `failed`의 `ip_check_failed`다. 키·토큰은 보내지 않는다.

### 키 마법사 안내(placement)

- 증권사 고르기 카드는 프로필 `placement.web`에서 칩을 만든다. `direct`는 "웹에서 주문 가능", `app_only`는 "앱에서 주문"이다.
- 준비 단계(`IpRegisterCard`)는 증권사 안내 두 줄(`BROKER_GUIDE`의 `placementNote`·`accountNote`)을 보인다. 키움은 "계좌 하나에 앱키 하나, 실시간 자리는 계좌마다 198개, 늘리려면 계좌를 더 만들고 그 계좌의 키를 등록", 한국투자는 "웹에서는 시세·조회만, 주문은 데스크톱 앱"이다.
- `placement.web`이 `direct`인 증권사는 게이트웨이 출구 IP 아래에 "이 PC에서 직접 연결하는 IP" 칸을 더한다. 문장은 "이 PC의 공인 IP를 증권사 포털에 한 번 등록하면 모든 키에 적용됩니다. 다른 PC에서도 쓰려면 그 PC에서도 IP를 확인해 같은 목록에 더하세요"이고, 단추를 눌렀을 때만 위 `public_ip`로 확인하며 "외부 확인 서비스(api.ipify.org)를 부릅니다"를 적는다.

### CSP

- 금고 문서: `script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self'`, `connect-src`에 `https://api.kiwoom.com wss://api.kiwoom.com:10000 https://api.ipify.org`를 더한다.
- 워커 스크립트(`/assets/*`)에도 앱 출처(감사 직접 호출)와 증권사 연결 출처만 허용하는 CSP를 건다. 워커의 연결은 문서가 아니라 스크립트 응답의 CSP를 따르기 때문이다.

## 시험

| 단정 | 시험 |
|---|---|
| 앱 출처 스크립트가 금고 입력 값·IndexedDB를 읽지 못함 | `e2e/vault.spec.ts` "앱 화면의 스크립트는…"(`SecurityError`, 앱 출처 DB 목록에 `tikk-vault` 없음) |
| 금고 동기화: 평문 키·비밀번호가 요청에 0회, 틀린 비밀번호는 서버 요청 0회 | `e2e/vault.spec.ts` "금고 동기화는…", `src/vault/sync.test.ts`, `crates/api/tests/vault_blob.rs` |
| 금고 명령에 키·토큰 반환 없음 | 같은 e2e와 `src/vault/connect.test.ts` "금고 메시지" |
| 네트워크 기록의 봉투 본문에 평문 키 없음 | `e2e/vault.spec.ts` 첫 시험(모든 요청 본문 검사), `src/vault/hpke.test.ts`, `crates/contract/src/envelope.rs` |
| 다른 계정 입장권으로 키를 보내지 않음 | `e2e/vault.spec.ts` 마지막 시험, `src/vault/connect.test.ts`, `crates/api/tests/tickets.rs`(세션 CORS) |
| 두 키 토큰·소켓·종목 등록·체결/호가 전달, 이 키 쓰지 않기, 8050 정지·재연결, 버전 불일치, 잠금, 명령 허용 목록, 저장소 | `e2e/vault-engine.spec.ts`(합성 TLS 서버, 시험은 `--ignore-certificate-errors`와 로컬망 검사 끔) |
| 서명된 주문: 스위치 꺼짐·켜기, 의도 먼저, 같은 키 한 번만, 서버 거절 시 미전송, 1904 중립 문구, 끊긴 주문 unknown과 서명 확정, 계좌번호 읽기 | `e2e/vault-engine-orders.spec.ts`, `src/vault/engine/orders.test.ts`, `crates/direct-engine/tests/trading.rs` |
| 계좌 조회 요청·결과 짝짓기, 공인 IP 확인(IPv4만, 오류는 null), 조회·IP 명령 모양 | `src/vault/engine/queries.test.ts`, `publicIp.test.ts`, `protocol.test.ts`, `crates/direct-engine/tests/trading.rs`, `e2e/vault-engine-orders.spec.ts` 마지막 시험 |
| 증권사 카드의 웹 주문 칩, 증권사 안내 두 줄, 이 PC IP 확인(누를 때만 외부 호출, 실패 경고), 한국투자는 IP 칸 없음 | `src/features/key-wizard/*.test.*`, `e2e/key-wizard-broker-picker.spec.ts` |
| 실행기(http 단계·소켓·단일 타이머)·서비스(키 합집합·잠금·재생)·묶음(한가할 때 즉시·4ms 모으기·마지막 호가)·직통 포트 입구 검증 | `src/vault/engine/*.test.ts`, `src/feed/enginePort.test.ts` |
| 금고 CSP 두 변형(문서·워커 × 웹·앱) 바이트 대조, 표식 없는 `/app/*` 404, 웹 CSP 루프백 차단 vs 앱 다리 연결 | `src/vault/headers.test.ts`, `scripts/test-deploy-scripts.py`, `e2e/vault.spec.ts` |
| 한투 다리 운반·`shell_bridge`·`origin: app`·모으기 빈 훅·앱 안 합성 한투 조회·주문 | `src/vault/engine/kisBridge.test.ts`, `src/vault/engine/accumulateHook.test.ts`, `e2e/desktop-kis.spec.ts` |

## 아직 없는 것

- 선택 잠금 비밀번호(PBKDF2-SHA256 600,000회). `lock` 명령은 지금 `unsupported`다.
