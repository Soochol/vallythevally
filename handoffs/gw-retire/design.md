# gw-retire: 서버 게이트웨이(broker-gw) 퇴역·제거 설계

2026-12-07 기준 origin/main `8faae98ed`. `docs/broker-gw.md`와 `docs/direct-rollout.md`가 "G5 삭제는 별도 작업"으로 남겨 둔 일이 이 작업이다.

## 결정할 것

- **[Q1] 서버 PC 즉시 조치(코드와 무관, 승인 필요).** 지금 서버 설정은 멈춘 게이트웨이를 아직 가리킨다. 권장: 지금 승인하고 아래 "S0"을 실행한다.
  - `api.env`에 `TIKK_API_GATEWAY_INTERNAL_URL=http://127.0.0.1:8791`이 남아 있다(서버에서 읽어 확인). 코드상 셀이 배정된 계정은 계정 삭제(`DELETE /v1/account`)와 임대 끝내기가 게이트웨이 호출 실패로 `503 gateway_unavailable`이 된다(`crates/api/src/app.rs:538`, `accumulate.rs:82`). 코드로 읽은 결과이고 실서버에서 재현하지는 않았다.
  - `deploy/multiuser-install`의 기본 서비스 목록에 `tikk-gw.service`가 있다. 서버에서 `TIKK_SERVICES` 재정의를 찾지 못했다. 그대로면 다음 배포가 `systemctl --user restart tikk-gw.service`로 게이트웨이를 다시 띄운다(disable은 restart를 막지 않는다).
- **[Q2] 코드 삭제 머지 시점.** 크레이트를 지우면 직결 주문의 되돌리기 표(`docs/direct-rollout.md` 8절의 "`TIKK_DIRECT=off` + 셀 다시 켜기")가 없어지고, 되돌리려면 revert PR이 필요하다. 권장: 12-08 장중 확인(탭 소켓·시세·주문·결과 모름 0)이 통과한 뒤에 1차를 머지한다. 설계·구현은 그 전에 진행한다.
- **[Q3] `web/src/gateway/` 폴더와 `Gateway*` 이름.** 이 폴더는 통째로 지울 수 없다. 직결 주문이 쓰는 `transport.ts`(EngineCaller), `unresolvedWatch.ts`, `orders.ts`(GatewayOrders), `signing.ts`가 같이 들어 있고, `contract::gateway`의 `GatewayOutcome`·`OrderCommand` 등은 `direct-engine`·`broker-core`·`server`가 쓴다. 권장: 죽은 절반만 지우고 폴더·타입 이름은 그대로 둔다. 개명은 desktop-web-engine이 끝난 뒤 따로 한다(순수 개명이라 겹침만 크다).
- **[Q4] DB에 남는 흔적.** `accumulate_leases` 표, 계정의 셀 배정 열, 감사·주문 기록에 저장된 이름(`origin = gateway`, `place = gateway`, `broker_connected` 등). 권장: 표·열·저장된 이름은 이번에 건드리지 않는다. 코드 경로만 지운다. public-open-sqlite가 저장소를 SQLite로 옮기는 중이라 스키마 변경을 얹으면 겹치고, 옛 감사 기록을 읽는 코드는 이름이 있어야 한다.

## 조사 결과

| 범위 | 사실 | 판정 |
|---|---|---|
| `crates/broker-gw` | 소스 3,661줄 + 시험. 다른 크레이트가 의존하지 않는다. 열린 브랜치 어느 것도 건드리지 않는다 | 통째로 삭제 |
| 작업공간·검사 | `Cargo.toml` members, `chute.toml`의 clippy `-p broker-gw`와 `broker-gw-test` 검사, `crates/service-env/tests/env.rs`가 유닛 파일을 include | 같이 삭제 |
| deploy | `multiuser-build`(`-p broker-gw`), `multiuser-install`(서비스 목록·실행 파일 확인·`TIKK_WEB_GW`·`tikk-gw` meta·journalctl 문구), `tikk-gw@.service`, `gw.env.example`, `gw-stop` | 삭제. `gw-stop`은 api의 drain 경로와 함께 2차 |
| Caddyfile | `gw.tikk.trading` 호스트, `vault-csp-gateway`, 앱 CSP의 `https://gw…`·`wss://gw…`. `web/src/vault/headers.ts`와 `headers.test.ts`·`public-csp.spec.ts`가 이 값과 대조한다 | 웹 금고 정리와 한 PR(2차) |
| `web/src/gateway/` | 죽은 것: `hub.ts`·`worker.ts`·`socket.ts`·`bars.ts`·`config.ts`, `start.ts`의 `startGateway`. 산 것: `transport.ts`·`unresolvedWatch.ts`·`orders.ts`·`signing.ts`. `client.ts`·`closed.ts`·`protocol.ts`는 직결에서 "늘 닫힌 연결"로만 남아 여러 화면이 구독한다 | 부분 삭제(2차) |
| 금고 게이트웨이 모드 | `vault/connect.ts`의 `connectKeys`, `certificate.ts`, `protocol.ts`의 `GatewayOnlyCommand`, `vault-client`의 연결 단추·`LeaseControls`·`egress.ts`, `"gw"` 입장권 | 삭제(2차) |
| `crates/api` | `AccumulateGateway`·`HttpGateway`·`AccumulateScheduler`, 임대 3경로, `/internal/v1/audit`, `/internal/v1/key-owners/*`, `gateway_drain`, gw 입장권과 `TIKK_API_GATEWAY`, `TIKK_API_GW_CELLS`·`CELL_CAPACITY`, `TIKK_API_GATEWAY_INTERNAL_URL` | 삭제(2차) |
| `crates/contract` | 게이트웨이 소켓 전용 타입(`GatewayRequest`·`GatewayServerMessage`·`ConnectReply`·`GatewayKeyCertificate`·`GatewayEgress`·`GatewayRevoke`·`GatewayKeyOwnerClaim`·`GatewayAuditRecord`·`Audience::Gw`·임대 봉투)과 생성된 TS | 삭제(2차 마지막) |
| e2e | `gateway-orders.spec.ts`, `fixtures/gateway.ts`(`FakeGateway`)를 `direct-full`·`multi-broker-order-capabilities`·`order-lock`·`public-mode`·`fixtures/direct-app.ts`가 쓴다. `fixtures/vault.ts`의 `SyntheticGateway`는 금고 서빙도 겸한다 | 시험별로 직결 대응을 확인하고 옮기거나 삭제(2차) |
| 서버 PC(읽기만) | `tikk-gw.service` disabled·inactive. 유닛 파일, `gw-0.env`, `gw0*.cert`·`gw0*.seed` 남음. 공개 `index.html`에 `tikk-gw` meta 1개. Caddy에 `gw.tikk.trading` 호스트 있음 | 절차로만 정리 |

주문 스위치(`POST /v1/orders/switch`, 화면의 `GatewayOrderSwitch`)는 이름만 게이트웨이고 직결 엔진이 쓰는 기능이라 남긴다. `TIKK_DIRECT` 스위치도 남긴다(off는 키 기능을 숨기고 공용 시세만 보이는 상태, `direct-ux`·`direct-feed` spec이 본다). `deploy/multiuser-build`의 `-p server`는 api가 `server`에 의존하므로 남긴다.

## 겹침 판정

`bolt.py overlap --task gw-retire`는 touch-set 선언 전이라 "겹침 없음"만 낸다. 아래는 열린 트랙 브랜치의 실제 diff(origin/main 기준)와 원장에 선언된 touch-set을 직접 대조한 결과다.

| 상대 작업 | 겹치는 파일 | 상대 상태 | 판정 |
|---|---|---|---|
| desktop-web-engine accumulate | `crates/api/src/accumulate.rs`(실제 diff로 경로 추가 중), `crates/api/tests/accumulate*.rs`, `Cargo.toml`·`Cargo.lock` | step 2/3 | api 정리는 이 작업 착지 뒤. `Cargo.toml`은 members 한 줄 |
| desktop-web-engine web-app | 선언: `web/src/gateway/**`·`web/src/vault/**`·`web/src/vault-client/**`·`web/src/feed/**`·`web/e2e/**`·`features/order`·`features/portfolio`·`multiuser-install`·`Caddyfile`·`docs/vault.md`·`docs/direct-trading.md` | step 0/3, 진행 중 | 웹 정리는 web-app:3 착지 뒤 |
| public-open-sqlite | `crates/api`의 `app.rs`·`main.rs`·`settings.rs`·`error.rs`·`store/**`(`gateway_drain.rs` 포함)·`tests/**`, `api.env.example`, `multiuser-install`·`test-multiuser-install.py`(ops, `for bin in … broker-gw` 줄 바로 위에 줄 추가), `docs/multiuser-deploy.md`·`multiuser-ops-checklist.md` | store·guard·web 완료, ops 1/2 | 1차 server:1과 docs는 ops:2 통합 뒤 지시. api 정리는 착지 뒤 |
| operator-parity-fable | `crates/api`의 `app.rs`·`config.rs`·`settings.rs`, `crates/contract`의 `audit.rs`·`lib.rs`·tests, `api.env.example`, `docs/POLICIES.md`·`multiuser-feature-checklist.md`, `GLOSSARY.md` | ops-api·policy·infra 완료, 나머지 진행 | api·contract 정리는 착지 뒤. 1차 docs는 policy 통합분 위에서 |
| cloud-architecture entry | `deploy/multiuser/Caddyfile`(전체 구조 변경, `(gw-site)` snippet과 `TIKK_GW_UPSTREAM` 추가), `web/src/vault/headers.test.ts` | step 2/3 | Caddy 정리는 entry:3 통합 뒤. entry가 새로 넣은 gw 줄도 그때 같이 지운다 |
| serving-consolidation | 선언: `multiuser-build`·`multiuser-install`·`Caddyfile`·`api.env.example`·`test-multiuser-install.py`·`docs/direct-rollout.md`·`multiuser-deploy.md`·ADR 0060·`headers.ts`, `Cargo.toml` | 전 트랙 0 step | 이 작업 1차가 먼저 들어가고 서빙 통합이 그 위에서 시작. 서빙 설계가 게이트웨이를 전제로 한 곳이 있으면 그쪽에서 뺀다 |
| e2e-optimize | `web/e2e/direct-full.spec.ts`·`fixtures/direct-app.ts`·`fixtures/vault.ts`·`vault-engine*.spec.ts` | step 2/4 | 웹 정리는 착지 뒤 |
| kis-feed·kis-rest·kis-web | `docs/multiuser-deploy.md`, `Cargo.lock` | 사용자 보류 | 건드리지 않는다. 되살릴 때 그쪽이 재기준 |
| sector-rotation, market-data-direction 등 | `GLOSSARY.md`(핫 파일) | 진행 | 용어 줄 수정만, 순서는 오케스트레이터 |

결론: `crates/broker-gw`·`chute.toml`·유닛·env 예시는 아무와도 겹치지 않아 지금 갈 수 있다. 웹·api·contract·Caddy는 네 작업과 같은 파일이라 뒤로 뺀다. 그래서 작업을 둘로 나눈다.

## 단계 순서

| 단계 | 내용 | 조건 |
|---|---|---|
| S0 | 서버 설정이 게이트웨이를 안 가리키게 한다(절차는 아래) | [Q1] 승인 |
| 1차 (작업 `gw-retire`) | 배포 스크립트·크레이트·유닛·문서 | 구현은 지금, 머지는 [Q2] |
| S1 | 1차 배포 뒤 서버의 유닛·env·실행 파일 정리 | 1차 배포 확인 뒤, 승인 |
| 2차 (작업 `gw-retire-b`) | 웹·금고·Caddy·api·contract | desktop-web-engine, public-open-sqlite, operator-parity-fable, e2e-optimize 착지와 cloud entry:3 통합 뒤 |
| S2 | `gw.tikk.trading` DNS·터널 경로, 남은 키 파일 정리 | 2차 배포 확인 뒤, 승인 |

## 1차: 작업 gw-retire

| 트랙 | PR → step 순서 | 앞 step 의존 | touch-set(파일·glob) | 순차/병렬 |
|---|---|---|---|---|
| server | s1 배포가 게이트웨이를 찾지 않는다 → s2 크레이트·유닛 삭제 | s2는 s1 뒤(빌드가 `-p broker-gw`를 빼야 크레이트를 지울 수 있다). s1은 public-open-sqlite ops:2 통합 뒤 | `deploy/multiuser-install`, `deploy/multiuser-build`, `scripts/test-multiuser-install.py`, `crates/broker-gw/**`, `Cargo.toml`, `Cargo.lock`, `chute.toml`, `crates/service-env/tests/env.rs`, `deploy/multiuser/tikk-gw@.service`, `deploy/multiuser/gw.env.example` | 순차 2 step |
| docs | d1 퇴역 결정과 운영 문서 | 없음(코드 트랙과 파일이 안 겹친다) | `docs/broker-gw.md`, `docs/multiuser-deploy.md`, `docs/multiuser-ops-checklist.md`, `docs/multiuser-feature-checklist.md`, `docs/direct-rollout.md`, `docs/POLICIES.md`, `docs/architecture-and-policies.html`, `docs/shared-reads.md`, `docs/adr/0060-*`, `docs/adr/0080-*`, `docs/adr/*gateway-cells-are-retired*`, `GLOSSARY.md` | server와 병렬 |

### server:1

- `multiuser-install`: 기본 서비스 목록을 `tikk-api.service tikk-feed.service`로, 실행 파일 확인을 `tikk-api feed-hub`로 줄인다. `TIKK_WEB_GW`와 `tikk-gw` meta 삽입을 없앤다. 빌드한 `index.html`에 `tikk-gw` meta가 있으면 실패하는 검사는 남긴다. 실패 안내의 journalctl 유닛 목록에서 `tikk-gw`를 뺀다.
- `TIKK_DIRECT=off`일 때 쓰는 `import vault-csp-gateway`는 그대로 둔다(Caddyfile과 함께 2차에서 바꾼다).
- `multiuser-build`: `-p broker-gw`를 뺀다.
- `scripts/test-multiuser-install.py`: `TIKK_WEB_GW` 시험 4개를 지우고, 기본 목록 재시작 기대값과 가짜 실행 파일 목록을 맞춘다.
- 검사: `python3 scripts/test-multiuser-install.py`, `web`(headers.test.ts가 `multiuser-install`을 raw로 읽는다).

### server:2

- `crates/broker-gw/` 삭제, `Cargo.toml` members에서 제거, `Cargo.lock` 갱신(`hpke`·`cbc` 등 이 크레이트만 쓰던 의존이 빠지는지 확인).
- `chute.toml`: clippy 목록에서 `-p broker-gw` 제거, `broker-gw-test` 검사 삭제.
- `deploy/multiuser/tikk-gw@.service`, `gw.env.example` 삭제. `crates/service-env/tests/env.rs`의 유닛 대조 표에서 그 줄 제거.
- 검사: `clippy`, `test`(api·feed-hub·service-env·contract), `preflight`.

### docs:1

- 새 ADR "게이트웨이 셀은 퇴역했고 주문은 사용자 PC에서만 나간다": 0060의 게이트웨이 셀 부분과 0080의 "불확정 대조는 게이트웨이가 한다"를 대체한다고 적고, 두 ADR에는 대체 표시 한 줄만 넣는다. 번호는 착지 때의 다음 빈 번호(0084는 열린 두 브랜치가 이미 쓴다).
- `docs/broker-gw.md` 삭제, 링크를 가진 문서(`direct-rollout.md`·`multiuser-feature-checklist.md`·`architecture-and-policies.html`)에서 링크 제거. `docs/direct-trading.md`·`docs/vault.md`의 링크는 2차 웹 트랙이 지운다(desktop-web-engine web-app이 고치는 파일). 그 사이 깨진 링크 2개가 남는 것을 PR 본문에 적는다.
- `direct-rollout.md`: G4·G5 절과 되돌리기 표를 "게이트웨이는 없다, 직결을 되돌리려면 revert PR"로 줄인다. `multiuser-deploy.md`·`ops-checklist`: 셀 유닛·env·`TIKK_WEB_GW`·`gw.` DNS·셀 health 항목 제거. `POLICIES.md`·`architecture-and-policies.html`·`GLOSSARY.md`: 게이트웨이 셀을 현재 구조에서 뺀다.
- 화면 문구는 바꾸지 않는다.

### 오케스트레이터 선언

```
python3 /home/dev/.gemini/antigravity-cli/skills/bolt/bolt.py plan --task gw-retire \
  --track server:2 \
  --track-touch 'server=deploy/multiuser-install,deploy/multiuser-build,scripts/test-multiuser-install.py,crates/broker-gw/**,Cargo.toml,Cargo.lock,chute.toml,crates/service-env/tests/env.rs,deploy/multiuser/tikk-gw@.service,deploy/multiuser/gw.env.example' \
  --track docs:1 \
  --track-touch 'docs=docs/broker-gw.md,docs/multiuser-deploy.md,docs/multiuser-ops-checklist.md,docs/multiuser-feature-checklist.md,docs/direct-rollout.md,docs/POLICIES.md,docs/architecture-and-policies.html,docs/shared-reads.md,docs/adr/0060-*,docs/adr/0080-*,docs/adr/*gateway-cells-are-retired*,GLOSSARY.md' \
  --accept-overlap 'public-open-sqlite=server:1과 docs:1은 ops:2 통합 뒤에 지시(multiuser-install·test·multiuser-deploy.md·ops-checklist)' \
  --accept-overlap 'desktop-web-engine=Cargo.toml members 한 줄·Cargo.lock 재생성. multiuser-install은 이 작업이 먼저, web-app:2가 그 뒤' \
  --accept-overlap 'serving-consolidation=서빙 통합은 전 트랙 0 step. 이 작업 1차 착지 뒤에 seam·deploy·policy를 지시' \
  --accept-overlap 'operator-parity-fable=POLICIES.md·feature-checklist·GLOSSARY는 policy 통합분 위에서 줄 수정, Cargo.toml members 한 줄' \
  --accept-overlap 'cloud-architecture=ADR 0060은 대체 표시 한 줄. Cargo.lock은 다시 만든다' \
  --accept-overlap 'sector-rotation=GLOSSARY.md 용어 줄만' \
  --accept-overlap 'market-data-direction-fable=GLOSSARY.md 용어 줄만' \
  --accept-overlap 'kis-secondary-feed-opus=kis-* 브랜치는 홀딩. 건드리지 않고, 되살리면 그쪽이 재기준'
```

## 2차: 작업 gw-retire-b

앞선 작업들이 착지한 뒤 main에서 touch-set을 다시 대조하고 선언한다. 아래 표는 지금 main 기준이다.

| 트랙 | PR → step 순서 | 앞 step 의존 | touch-set(파일·glob) | 순차/병렬 |
|---|---|---|---|---|
| web | w1 게이트웨이 소켓 경로 삭제 → w2 닫힌 연결 걷어내기 → w3 금고 게이트웨이 모드·임대·CSP | 순차 | `web/src/gateway/**`, `web/src/api/bars.ts`, `web/src/api/system.ts`, `web/src/api/trading.ts`, `web/src/features/order/**`, `web/src/features/portfolio/**`, `web/src/features/relay-limits/**`, `web/src/features/sunset/**`, `web/src/features/journal-page/TodayOnlyNotice.tsx`, `web/src/features/journal-page/JournalPage.dom.test.tsx`, `web/src/features/key-wizard/**`, `web/src/public-mode/KeyGate*`, `web/src/public-mode/PublicSetupWizard*`, `web/src/public-mode/PublicMode.dom.test.tsx`, `web/src/public-mode/accumulate.ts`, `web/src/vault/**`, `web/src/vault-client/**`, `web/src/feed/start.ts`, `web/src/feed/ticket.ts`, `web/src/feed/enginePort.test.ts`, `web/e2e/gateway-orders.spec.ts`, `web/e2e/fixtures/gateway.ts`, `web/e2e/fixtures/vault.ts`, `web/e2e/fixtures/direct-app.ts`, `web/e2e/direct-full.spec.ts`, `web/e2e/multi-broker-order-capabilities.spec.ts`, `web/e2e/order-lock.spec.ts`, `web/e2e/public-mode.spec.ts`, `web/e2e/vault.spec.ts`, `web/e2e/public-csp.spec.ts`, `deploy/multiuser/Caddyfile`, `deploy/entry/**`, `deploy/multiuser-install`, `scripts/test-multiuser-install.py`, `docs/vault.md`, `docs/direct-trading.md`, `docs/design-system.md` | 순차 3 step |
| api | a1 api의 게이트웨이 경로 삭제 → a2 contract 전용 타입 삭제 | a2는 a1과 web:3 뒤(생성된 TS를 웹이 더는 import하지 않아야 한다) | `crates/api/src/**`, `crates/api/tests/**`, `deploy/gw-stop`, `scripts/test-gw-stop.py`, `deploy/multiuser/api.env.example`, `docs/key-owner.md`, `docs/order-audit.md`, `crates/contract/src/**`, `crates/contract/tests/**`, `web/src/api/generated/contract/**`, `crates/feed-hub/tests/server.rs` | a1은 web과 병렬, a2는 마지막 |

- **w1**: `hub.ts`·`worker.ts`·`socket.ts`·`bars.ts`·`config.ts`와 시험 삭제, `start.ts`에서 `startGateway`와 `"gateway"` 종류 삭제, `egress.ts`와 키 마법사의 게이트웨이 IP 안내 삭제. e2e는 `gateway-orders.spec.ts`와 `direct-full`의 "tikk-gw 있음" 묶음을 지우고, `FakeGateway`를 쓰는 `multi-broker-order-capabilities`·`order-lock`·`public-mode`(spec의 시험 수 4·2·15, 그중 `FakeGateway`를 쓰는 것)는 시험마다 같은 동작을 보는 직결 시험이 있는지 대응표를 만들어 옮기거나 지운다. 대응 없는 시험을 조용히 지우지 않는다.
- **w2**: `GatewayClient`·`closed.ts`·`protocol.ts`의 연결 상태를 없애고, 그것을 구독하던 화면(`KeyGate`, `gatewayStatus`, `connection`, `useKeylessRelay`, `SunsetNotice`, `PublicSetupWizard`, `KeyConnectPanel`, `useAccountUpdates`)은 엔진 상태만 본다. 화면에 증권사 이름·점검 문구를 새로 넣지 않는다.
- **w3**: 금고의 `connectKeys`·게이트웨이 키 인증서·`GatewayOnlyCommand`·임대 봉투, `LeaseControls`, `"gw"` 입장권 호출 삭제. `headers.ts`에서 게이트웨이 출처 인자를 빼고 Caddyfile의 `gw.tikk.trading`(cloud entry가 넣은 `(gw-site)`·터널 호스트 포함)·`vault-csp-gateway`·앱 CSP의 gw 출처를 지운다. `multiuser-install`의 `TIKK_DIRECT=off`는 `vault-csp-direct`를 쓴다.
- **a1**: 서버 쪽 적립식 실행(`AccumulateGateway`·`HttpGateway`·`AccumulateScheduler`·임대 경로·`revoke_actor`)과 desktop-web-engine이 넣은 앱 실행 경로를 구분해 앞의 것만 지운다. gw 입장권과 셀 배정 코드, `/internal/v1/audit`, 내부 키 주인 경로, drain 경로와 `deploy/gw-stop`, 관련 env 5개(`TIKK_API_GATEWAY`·`TIKK_API_GATEWAY_INTERNAL_URL`·`TIKK_API_GW_CELLS`·`TIKK_API_GW_CELL_CAPACITY`·`TIKK_API_ACCUMULATE`)를 지운다. 남은 env가 주어지면 시작을 막지 않고 무시한다(서버 env 정리와 배포 순서를 묶지 않기 위해).
- **a2**: 조사 표의 contract 전용 타입과 생성 TS 삭제. 저장된 이름(`OrderAuditOrigin::Gateway`, `KeyOwnerPlace::Gateway`, 감사 사건 종류)은 [Q4]대로 남긴다.

선언(착지 뒤 다시 대조해서 확정):

```
python3 /home/dev/.gemini/antigravity-cli/skills/bolt/bolt.py plan --task gw-retire-b \
  --track web:3 --track-touch 'web=<위 표의 web touch-set>' \
  --track api:2 --track-touch 'api=<위 표의 api touch-set>' \
  --track-after api:2=web:3 \
  --land-after desktop-web-engine --land-after public-open-sqlite --land-after operator-parity-fable --land-after e2e-optimize --land-after gw-retire
```

## 서버 PC 절차(이 작업에서는 실행하지 않는다)

**S0 (지금, [Q1])**
1. `~/.config/vally/tikk/api.env`를 날짜 붙인 사본으로 백업하고 `TIKK_API_GATEWAY_INTERNAL_URL` 줄을 지우고 `TIKK_API_GATEWAY=off`를 넣는다. 장이 닫힌 시간에 `systemctl --user restart tikk-api.service`.
2. `systemctl --user mask tikk-gw.service`로 배포의 restart가 되살리지 못하게 한다. 1차가 배포되기 전까지의 배포에는 `TIKK_SERVICES="tikk-api.service tikk-feed.service" TIKK_WEB_GW=off`를 준다.
3. 확인: api 상태 응답의 `gatewayScheduler`가 false, `tikk-gw.service`가 masked.

**S1 (1차 배포 뒤)**
- `~/.config/systemd/user/tikk-gw.service` 삭제와 `daemon-reload`, `gw-0.env`·`gw0.cert`·`gw0.seed`·`gw0-lease.cert`·`gw0-lease.seed`를 보관 폴더로 옮긴다(삭제는 S2). `target/release/broker-gw` 삭제.
- `root.pk8`·`root.pub`·`proof.seed`·`internal.token`은 다른 서비스가 쓰는지 확인하기 전에는 두고, 2차 뒤에 판정한다.

**S2 (2차 배포 뒤)**
- Caddy 설정에서 `gw.tikk.trading` 호스트가 빠졌는지 확인하고, DNS의 `gw` 레코드와 cloudflared 터널의 `gw.tikk.trading` 경로를 지운다.
- `api.env`의 `TIKK_API_GW_CELLS` 등 남은 줄 제거, S1에서 옮긴 키 파일 삭제.

## 위험과 확인

- **되돌리기 상실**: 1차 뒤에는 설정으로 게이트웨이를 되살릴 수 없다. [Q2]의 장중 확인이 그 대신이다.
- **부분 삭제의 중간 상태**: 1차와 2차 사이에 웹·api에 죽은 게이트웨이 코드가 남는다. 직결 모드에서는 실행되지 않는 가지이고(`runtimeKindOf`가 `closed`), S0 뒤에는 api도 게이트웨이를 부르지 않는다.
- **e2e 범위 축소**: `FakeGateway`를 쓰는 세 spec(시험 합계 21개 중 해당 시험)이 직결 대응 없이 사라지지 않게 w1에서 대응표를 PR에 넣는다.
- **확인하지 못한 것**: 서버의 배포 실행 스크립트가 `TIKK_SERVICES`를 어디서 주는지(서버 설정 폴더와 배포 checkout에서 찾지 못함), 계정 삭제 503의 실서버 재현, DB의 게이트웨이 사건 행 수.
