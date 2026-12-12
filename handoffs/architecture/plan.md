# 아키텍처 정리 실행 플랜

설계: [`design.md`](design.md). 기준 커밋 f78651831(`refactor/web-api-no-features`), 2026-12-12.
범위는 설계 5절의 1·2·3번(서로 독립)이다. 4·5번은 운영자 서버 단계 B 뒤, 6번은 측정 뒤에 따로 플랜을 쓴다.

## 0. 조사로 바뀐 것 (설계 정정)

- `web/dist`는 2026-11-28 빌드라 낡았다. "진입 청크 2.59MB"는 지금 값이 아니다. 창 16종은 이미 `features/workspace/contents.tsx`의 `lazyWindow`로 지연 로드한다(차트·관심종목·스크리너만 정적). 그래서 번들 트랙은 **측정부터** 한다.
- `shell/`은 Tauri 다리 타입·호출이고 `api/generated`만 쓴다. 맨 위 층이 아니라 맨 아래 층이다.
- `public-mode/`는 두 가지가 섞여 있다. 세션·모드 상태(`serverMode`·`session`·`signedOut`·`retryHold`·`documents`·`sharedLimits`)는 `api`·`stores`·`chart`·`persist`·`journal`이 쓰는 아래 층 것이고, 화면(`KeyGate`·`PublicSetupWizard`·`PublicAccountMenu` 등)은 위 층 것이다.
- Rust: `server::clock`(166줄)은 다른 모듈을 쓰지 않아 바로 뽑힌다. `shared_data`(9,753줄)는 `api`(DTO 5,438줄)·`market_overview`·`screener::minute`·`symbols`·`kiwoom::wire`·`market_source`를 쓰고, `kiwoom`(18,833줄)·`kis`·`market_source`는 서로와 `api`·`trading`·`history`를 물고 있다. `shared-data`·`broker-io` 추출은 "이름만 옮기기"가 아니다. 순서를 정하는 조사가 먼저다.

## 1. 층 표 (웹)

| 층 | 폴더 |
|---|---|
| L0 kernel | `lib` `api` `wasm` `shell` `session`(신설: public-mode의 상태 쪽) |
| L1 runtime | `feed` `gateway` `vault` `vault-client` `persist` `stores` `layout` |
| L2 engines | `chart` `journal` `accumulate-engine` |
| L3 features | `features` |
| L4 app | `public-mode`(화면 쪽) `App.tsx` `main.tsx` |

아래 층은 위 층을 가져오지 않는다. 같은 층끼리는 이번 플랜에서 묻지 않는다(`lib ↔ api`, `stores ↔ persist` 등).

지금 위반(비시험 코드, 상대 경로 import 기준):

| 방향 | import / 파일 | 처리 slice |
|---|---|---|
| `api`·`chart`·`stores`·`persist`·`journal`·`accumulate-engine`·`vault-client` → `public-mode` | 25 / 17 | W2 |
| `persist`·`stores` → `features`(창 설정 모양) | 약 20 / 12 | W3 |
| `gateway`·`vault` → `features/order` 등 | 10 / 5 | W4 |
| `api` → `stores`·`chart`·`feed`·`gateway`·`journal` | 21 / 10 | W5 |
| `chart` → `features` | 14 / 6 | W6 |
| `vault-client`·`feed`·`stores`(나머지) → `features` | 약 20 / 15 | W6 |
| `lib`·`layout`·`persist`·`stores`·`gateway` → `chart` | 28 / 20 | 이번 범위 밖(허용 목록에 남김) |

## 2. PR 구조

기본은 독립 착지다. 머지는 PR CI(`ci-ok`) 통과 뒤 GitHub에서 한다. 티켓은 스펙 #1659의 하위 이슈 #1660~#1670이다.

| PR | 내용 | branch | base | depends_on |
|---|---|---|---|---|
| PR-W1 | 층 표 + 일반화한 경계 시험 + 허용 목록 | `refactor/web-layer-table` | main | `refactor/web-api-no-features` 착지 |
| PR-W2 | `session/` 신설, public-mode 상태 쪽 이동 | `refactor/web-session-layer` | main | PR-W1 |
| PR-W3 | 창 설정 모양을 `layout/windows/`로 | `refactor/web-window-shapes` | main | PR-W1 |
| PR-W4 | 주문 장부 런타임을 `gateway/`로 | `refactor/web-order-runtime` | main | PR-W1 |
| PR-W5 | `api`의 위쪽 import 제거 | `refactor/web-api-kernel` | main | PR-W2 |
| PR-W6 | `chart`·`vault-client`·`feed`·`stores` → `features` 나머지 | `refactor/web-ui-primitives` | main | PR-W1 |
| PR-B1 | 청크 보고 스크립트 + 측정 기록 | `perf/web-chunk-report` | main | 없음 |
| PR-B2 | 측정에 따른 분할 + 크기 예산 시험 | `perf/web-entry-split` | main | PR-B1, 가능하면 PR-W3 |
| PR-R1 | `market-time` 크레이트(`clock`) | `refactor/market-time-crate` | main | 없음 |
| PR-R2 | `server` 모듈 의존 조사 + 크레이트 층 검사 | `refactor/crate-layer-check` | main | 없음 |

PR-W2·W3·W4·W6은 파일이 겹치지 않아 병렬이다. 모두 허용 목록 파일 한 개를 고치므로 그 파일만 충돌한다. 줄 단위 정렬 목록이라 충돌은 줄 삭제끼리다.

## 3. Wave와 slice

모든 slice 공통: 동작을 바꾸지 않는다(파일 이동과 import 경로, 방향 뒤집기뿐). 주석 줄을 쓰지 않는다. `cargo fmt`를 돌리지 않는다. `web/`를 고친 PR은 `docs/web-checks.md` 기준으로 관련 e2e spec을 골라 통과를 확인한다.

### Wave 1 — 규칙을 구조로 (PR-W1, PR-B1, PR-R1, PR-R2: 서로 독립)

**slice W1** — status: pending
- 하는 일: `api/importBoundary.test.ts`를 층 표 하나를 읽는 시험으로 바꾼다. 층 표는 1절 그대로. 지금 위반은 `"<가져오는 파일> -> <대상 최상위 폴더>"` 정렬 목록으로 허용 목록에 넣는다. 시험은 둘: ①허용 목록에 없는 위반이 없다 ②허용 목록에 있는데 더는 위반이 아닌 줄이 없다(줄어들기만 한다). 정적·동적 import와 re-export를 모두 잡는 기존 정규식과 자기 검증 시험을 유지한다.
- owned_files: `web/src/api/importBoundary.test.ts`(→ `web/src/test/layerBoundary.test.ts`로 이동), `web/src/test/layers.ts`, `web/src/test/layerAllowlist.json`
- forbidden_files: 그 밖의 `web/src/**`
- dependencies: `refactor/web-api-no-features` 착지
- verify_cmd: `python3 scripts/web.py check src/test/layerBoundary.test.ts`

**slice B1** — status: pending
- 하는 일: 의존성을 더하지 않고 Vite 플러그인(`generateBundle`)으로 청크별 크기와 청크 안 모듈 상위 50개(`renderedLength`)를 JSON으로 내는 스크립트를 만든다. `pnpm build`를 돌려 결과를 `handoffs/architecture/chunks-<날짜>.md`에 적는다: 진입 청크 크기(원본·gzip), 진입 청크에 든 `features/*` 폴더별 합계, `@codemirror`·`lightweight-charts` 위치.
- owned_files: `web/scripts/chunk-report.mjs`, `web/vite.config.ts`(환경변수로 켤 때만 플러그인 추가), `web/package.json`(script 한 줄), `handoffs/architecture/chunks-*.md`
- forbidden_files: `web/src/**`
- dependencies: 없음
- verify_cmd: `cd web && VALLY_CHUNK_REPORT=1 pnpm build && node scripts/chunk-report.mjs --check`

**slice R1** — status: pending
- 하는 일: `crates/market-time`을 만들고 `server/src/clock.rs`를 옮긴다. `server`는 `pub use market_time as clock;`으로 안쪽 호출을 그대로 둔다. (정정: `feed-hub`는 `clock` 말고도 `server`의 여러 모듈을 쓰므로 `server` 의존은 빼지 못한다. verify의 마지막 조건은 폐기.) 바깥 크레이트(`feed-hub` 1곳, `rest-pool` 2, `feed-ingest` 3, `shared-reads` 2, `api` 1, `collector` 46)는 `market_time`을 직접 쓰게 고친다. `feed-hub`가 `server`에서 쓰는 것은 `clock`뿐이므로 `feed-hub/Cargo.toml`에서 `server` 의존을 뺀다(dev-dependency에 남는지 확인). `Cargo.lock`을 갱신해 함께 커밋한다.
- owned_files: `crates/market-time/**`, `Cargo.toml`, `Cargo.lock`, `crates/server/src/clock.rs`, `crates/server/src/lib.rs`, `crates/server/Cargo.toml`, 위 여섯 크레이트의 `Cargo.toml`과 `server::clock` 참조 줄
- forbidden_files: `crates/server/src/calendar.rs`(`shared_data::CollectorPaths`를 써서 이번에 못 옮긴다), `crates/server/src/shared_data/**`, `web/**`
- dependencies: 없음. 착수 전 `docs/development-builds.md`를 읽는다
- verify_cmd: `python3 scripts/dev.py cargo check -p feed-hub -p rest-pool -p feed-ingest -p shared-reads -p api -p collector && python3 scripts/dev.py cargo test -p market-time -p feed-hub && cargo tree -p feed-hub -e normal | grep -c '^.*server v' ` (마지막 값 0)

**slice R2** — status: pending
- 하는 일: ①`scripts/check_crate_layers.py`: `cargo metadata`로 "실행 파일을 가진 크레이트는 다른 워크스페이스 크레이트의 normal 의존 대상이 아니다"를 검사하고, 지금 위반(`server`를 쓰는 6개)은 허용 목록에 둔다. 줄어들기만 한다. ②`server`의 최상위 모듈 79개 사이 `crate::<모듈>` 참조 그래프를 뽑아 `handoffs/architecture/server-modules.md`에 적는다: 강결합 덩어리(SCC), 덩어리별 줄 수, 바깥 크레이트가 쓰는 모듈에서 닿는 범위, `shared-data`·`broker-io`를 뽑으려면 먼저 끊어야 할 참조 목록(`shared_data` → `api`·`market_overview`·`screener::minute`·`symbols`·`kiwoom::wire`·`kiwoom_themes`·`market_source::stream`·`config`). 이 문서가 다음 Rust 플랜의 입력이다.
- owned_files: `scripts/check_crate_layers.py`, `scripts/crate_layer_allowlist.txt`, `handoffs/architecture/server-modules.md`
- forbidden_files: `crates/**`
- dependencies: 없음. PR CI(`ci.yml`)의 `rust` 작업에 넣는다
- verify_cmd: `python3 scripts/check_crate_layers.py`

### Wave 2 — 위반 줄이기 (PR-W2·W3·W4·W6 병렬, PR-W5는 W2 뒤)

**slice W2** — status: pending
- 하는 일: `web/src/session/`을 만들고 `public-mode`의 `serverMode`·`serverModeLoad`·`modeProbe`·`session`·`signedOut`·`retryHold`·`documents`·`sharedLimits`·`restFeeds`·`restFrames`·`accumulate`(와 각 시험)를 옮긴다. 옮기는 파일이 `features`나 남는 `public-mode` 화면을 가져오면 그 파일은 남기고 허용 목록에 둔다. import 경로만 고친다.
- owned_files: `web/src/session/**`, `web/src/public-mode/**`, 그 파일들을 가져오는 줄(전 폴더), `web/src/test/layers.ts`, `web/src/test/layerAllowlist.json`
- forbidden_files: 가져오는 줄 말고 다른 내용 수정
- dependencies: W1
- verify_cmd: `python3 scripts/web.py check` + 로그인·공개 모드 e2e spec

**slice W3** — status: pending
- 하는 일: 창 설정 모양(순수 타입·기본값·검사)을 `web/src/layout/windows/`로 옮긴다: `features/brokers/prefs`, `features/tape-matrix/tapeMatrixConfig`, `features/index-intraday/series`, `features/ranking/rankingShape`, `features/similar/similarShape`·`explain`, `features/order/orderEntries`·`orderSettings`, `features/trades/highlight`·`tape`. React를 가져오는 파일은 모양 부분만 갈라 옮긴다. 이 slice는 진입 청크에서 창 코드를 떼는 선행 작업이기도 하다(`persist`·`stores`가 창 폴더를 정적으로 끌어온다).
- owned_files: `web/src/layout/windows/**`, 위 파일들, `web/src/persist/{autosave,brokerBoardScopes,restore,uiState}.ts`, `web/src/stores/{layout,layoutModel,layoutMutations,symbolDrag,similar,similarMirror,similarTypes,callAuctionSession,expectedHistory}.ts`, 가져오는 줄, 허용 목록
- forbidden_files: `web/src/gateway/**`, `web/src/session/**`, `web/src/public-mode/**`
- dependencies: W1
- verify_cmd: `python3 scripts/web.py check` + 레이아웃 저장·복원 e2e spec

**slice W4** — status: pending
- 하는 일: 워커와 금고 엔진이 쓰는 주문 런타임을 `web/src/gateway/order/`로 옮긴다: `features/order/{unresolved,orderStage,orderCapabilities,funds,statusText}`, `features/system-settings/brokers` 가운데 `gateway/orders.ts`가 쓰는 부분. 폴더 이름 `gateway → direct` 변경은 하지 않는다(별도 PR).
- owned_files: `web/src/gateway/**`, 위 파일들, `web/src/vault/engine/orderCrossRig.ts`, 가져오는 줄, 허용 목록
- forbidden_files: `web/src/features/order/**`의 화면 컴포넌트 내용, `web/src/layout/**`
- dependencies: W1. `features/order/orderEntries`·`orderSettings`는 W3 것이라 건드리지 않는다
- verify_cmd: `python3 scripts/web.py check` + 주문창 e2e spec

**slice W5** — status: pending
- 하는 일: `api`가 위 층을 가져오지 않게 한다. `api/http.ts` → `stores/{kiwoom,kiwoomLink,serverClock}`, `api/system.ts`·`trading.ts` → `gateway/start`·`journal/*`, `api/socket.ts` → `feed/{legacy,lossGate}`, `api/{account,collector,marketOverview,refetchNamesOnConnect}.ts` → `stores/*`, `api/outage/upstreamOutage.ts`: 지금 브랜치와 같은 수법(구독 방향 뒤집기, 순수 함수 내리기). `chart/time`은 `lib/`로 내린다(`api` 3곳, `lib` 2곳이 쓴다).
- owned_files: `web/src/api/**`(generated 제외), `web/src/chart/time.ts`, 이동에 따른 가져오는 줄, 허용 목록
- forbidden_files: `web/src/api/generated/**`
- dependencies: W2(`api → public-mode` 10건이 먼저 사라져야 한다)
- verify_cmd: `python3 scripts/web.py check` + 봉 조회·연결 끊김 e2e spec

**slice W6** — status: pending
- 하는 일: UI 기본 부품과 엔진 조각을 내린다. `features/icons.tsx`·`features/overlay/topLayer`·`features/menu/domSelect`·`features/dialog/DialogParts` → `web/src/ui/`(L1에 추가), `features/replay-core/{replayEngine,replayModel}`·`features/tick-replay/{chartBars,scope}`·`features/book-replay/pointScheduler` → `web/src/replay/`(L2에 추가), `features/drawings/liveEditor` → `chart/drawings/`, `features/key-wizard/flow`·`features/direct-feed/keyStates` → `vault-client/`. 남는 것(`chart → features/grid/savedMode`·`history-edge`·`indicator-command/settingsHistory`, `stores → features/collector-board/alerts`·`system-settings/menus`, `feed/legacy → relay-limits/reporting`)은 파일마다 내릴 수 있으면 내리고 아니면 허용 목록에 남긴다.
- owned_files: `web/src/ui/**`, `web/src/replay/**`, 위 파일들, `web/src/chart/**`의 가져오는 줄, `web/src/vault-client/**`, 허용 목록, `web/src/test/layers.ts`
- forbidden_files: W2·W3·W4가 옮기는 파일
- dependencies: W1
- verify_cmd: `python3 scripts/web.py check` + 차트 드로잉·호가 복기 e2e spec

### Wave 3 — 측정에 따른 분할 (PR-B2)

**slice B2** — status: pending (B1 결과로 범위 확정)
- 하는 일: B1 기록에서 진입 청크에 든 것 가운데 첫 화면(작업 영역: 차트·관심종목·스크리너)에 필요 없는 것을 지연 경계 뒤로 보낸다. 후보는 페이지(`market`·`heatmap`·`etf`·백테스트·저널·모으기), `@codemirror/*`, 설정·마법사 대화상자다. 저장된 레이아웃의 창 종류는 부팅 때 미리 받는다. 진입 청크 gzip 크기 상한을 B1 플러그인(`web/dev/chunkReport.ts`)의 옵션으로 넣어, 상한을 넘으면 빌드가 `this.error`로 실패하게 한다. 입력 값은 `chunks-20261212.md`의 `cb56986cd` 포함 트리 값(진입 2687.5 KB, gzip 876.3 KB)이다. 상한 값은 분할 뒤 실제 값에 여유 10%.
- owned_files: B1 결과로 정함. `web/src/App.tsx`, `web/src/features/workspace/contents.tsx`, `web/dev/chunkReport.ts`
- dependencies: B1. W3가 먼저 가면 효과가 크다
- verify_cmd: `cd web && pnpm chunks`(상한 초과 시 실패) + 페이지 이동·창 열기 e2e spec

## 4. 위험

- **W2~W6의 순환 import**: 파일을 내리면 초기화 순서가 바뀔 수 있다. zustand 저장소 모듈을 옮길 때 모듈 최상위 부수효과(구독 등록)가 있는지 slice마다 먼저 본다.
- **R1의 `Cargo.lock`**: 워크스페이스 멤버 추가로 잠금 파일이 바뀐다. CI가 `--locked`로 빌드하므로 함께 커밋해야 한다. 배포 빌드 스크립트(`deploy/*-build`)가 크레이트 목록을 직접 적는지 확인한다.
- **동시 작업과의 충돌**: 파일 이동 PR은 진행 중인 기능 PR과 잘 부딪친다. W3·W4(주문·레이아웃)는 주문 관련 작업이 없을 때 넣는다.
- **무거운 세션 동시 실행**: Wave 2를 한꺼번에 띄우면 e2e가 겹친다. 두 개씩 물결로 돌린다.

## 5. 끝난 상태

- 웹: 허용 목록에 `→ features`·`→ public-mode` 방향 줄이 없고, `→ chart` 28건만 남는다(다음 플랜).
- 번들: 진입 청크 크기가 기록돼 있고 상한 검사가 있다.
- Rust: `market-time` 크레이트가 있고 `server` 해체 순서를 정할 모듈 그래프 문서가 있다. `feed-hub`의 `server` 의존 제거는 R1 조사로 이번 범위에서 빠졌다(`feed-hub`가 `shared_reads`·`config`·`kiwoom`·`market_source`·`shared_data`도 쓴다). 그 모듈들을 `server`에서 뽑는 다음 Rust 플랜의 몫이다.
