# 로컬 웹 검사와 E2E

저장소 루트에서 실행한다. Python 3.11 이상, Node·pnpm, Rust의 `wasm32-unknown-unknown` target, `wasm-pack`과 Playwright Chromium이 필요하다.

## 웹 검사

```sh
python3 scripts/web.py check
python3 scripts/web.py check src/chart/settings.test.ts
```

도구는 `pnpm install --frozen-lockfile`, WASM 준비, `tsc -b`, `vitest run`을 순서대로 실행한다. `check` 뒤의 인수는 Vitest로 전달한다. WASM은 입력과 산출물이 일치하면 재사용하고, 준비가 필요할 때 기존 공통 컴파일 잠금과 작업 수 4를 사용한다. 타입 검사와 단위 시험은 잠금 밖에서 실행한다.

단위 시험은 모듈을 처음 읽는 시간을 시험 본문과 훅에 넣지 않는다. 부하에서는 이 시간이 시험 제한 5초, 훅 제한 10초나 `findBy`의 1초를 넘긴다. 파일 머리에서 읽는 시간에는 제한이 없다. `vi.resetModules` 뒤 `await import`로 다시 읽는 모듈은 파일 머리에서도 가져오고(가져오는 순간 요청이나 타이머를 시작하는 모듈은 빼고 그것이 쓰는 모듈만), 열 때 받는 화면은 파일 머리에서 `await preloadPage(...)`나 `await phoneScreenRegistry.preload(...)`로 받아 둔다. `beforeAll` 안의 `import()`와 preload는 `web/src/test/hookModuleReads.test.ts`가 막는다. `lazy`나 `import()`로 열 때 받는 부품과 모듈을 본문에서 기다리는 시험은 파일 머리에서 `import "./MePopover";`처럼 가져와 둔다. `vi.mock`으로 늦추는 화면은 파일 머리에서 `await vi.importActual`로 읽어 둔다. 모듈을 따로 격리하는 시험(`isolated` 프로젝트)은 본문에서 `src/` 모듈을 상한보다 많이 처음 읽으면 실패한다(`web/src/test/firstReadLimit.ts`). 다른 프로젝트는 같은 worker의 앞 파일이 무엇을 읽었는지에 따라 수가 달라져 검사하지 않는다. 확인할 때는 `src/` 모듈마다 변환을 그 밀리초만큼 늦추는 `VALLY_UNIT_MODULE_DELAY_MS`를 건다(`web/dev/slowModules.ts`). 이 값을 주면 변환 캐시(`fsModuleCache`)를 끄고 돌아 모든 모듈이 다시 변환된다.

단위 시험은 실제 네트워크에 닿지 않는다. 가짜 `fetch` 없이 나간 요청과 그 밖의 소켓 연결은 보내지 않고 오류로 끝낸다(`web/dev/networkGuard.ts`). 응답이 필요한 시험은 `stubFetch`로 준다. 가짜는 화면을 뗀 뒤에 지운다. `resetDomAfterEach()`가 이 순서로 정리하므로 그것을 쓰는 파일의 `afterEach`에서 `vi.unstubAllGlobals()`를 따로 부르지 않는다.

```sh
VALLY_UNIT_MODULE_DELAY_MS=60 pnpm --dir web exec vitest run src/persist/visitorBoot.test.ts
```

## 청크 보고

```sh
cd web && pnpm chunks
```

배포용 빌드를 `target/chunk-report/dist`에 만들고 `target/chunk-report/chunks.md`(요약)와 `chunks.json`(청크마다 모듈 목록)을 쓴다. 요약은 진입마다 처음 받는 JS(진입 청크와 정적으로 이어진 청크)의 크기, 그 안의 패키지·폴더별 합계, 나중에 받는 청크를 보인다. 청크 크기는 내보낸 파일 기준이고 폴더별 합계는 minify 전 모듈 크기다. `web/dist`는 건드리지 않는다. 다른 빌드에서는 `VALLY_CHUNK_REPORT=<폴더>`를 줄 때만 보고를 쓴다.

처음 받는 JS에는 gzip 크기 상한이 있다(`web/vite.config.ts`의 `FIRST_LOAD_BUDGETS`). 앱 진입 `main`과 금고 진입 `vault`에 따로 상한을 둔다. 첫 로드 JS는 `vendor`(node_modules), `vault-shared`(두 진입이 함께 쓰는 금고 모듈), `app`(나머지 앱 모듈) 묶음으로 나뉘고 `vault`는 `vault-shared`만 함께 받으므로, `vault` 쪽에서 앱 모듈을 가져오면 `app` 묶음 전체가 따라와 상한에 걸린다. 넘으면 `pnpm chunks`가 넘은 양을 적고 실패한다. PR CI의 `web` 작업이 이것을 돌린다. 화면 코드를 첫 화면에 정적으로 끌어오는 import를 더하면 여기서 걸리므로, 대화상자·페이지·창은 열 때 받도록(`lazy`, `lazyDialog`, `lazyWindow`) 둔다. 상한을 올리려면 그 이유를 PR에 적는다.

## E2E

```sh
python3 scripts/web.py e2e e2e/search.spec.ts
python3 scripts/web.py e2e --grep '조건식' --workers=3
python3 scripts/web.py e2e --grep @measure --workers=1 e2e/design-gallery-screens.spec.ts
VALLY_E2E_TRACE=retain-on-failure python3 scripts/web.py e2e e2e/search.spec.ts
```

`@measure` 태그 시험은 기본 실행에서 빠진다. 갤러리 촬영(`design-gallery-screens.spec.ts`)은 마지막 줄처럼 `--grep @measure`로 단독 실행한다. 인수에 `@measure`가 있으면 `scripts/web.py`가 `VALLY_E2E_SOURCEMAP=1`로 UI를 빌드해 `web/vite.config.ts`의 `build.sourcemap`을 켠다(산출물에 `.map`이 생기고 일반 실행의 빌드는 그대로다). 유사 패턴 사례를 띄운 일봉 6,000봉 차트를 3초간 끄는 비용은 `e2e/similar-drag-perf.spec.ts`가 CDP Profiler로 재서 프레임 수, 프레임당 전체·유사 패턴 코드(`src/features/similar/`, `src/stores/similar*`) 스크립트 시간, 유사 패턴 함수 순위를 출력한다. 호출 프레임은 `web/dev/cpuProfile.ts`가 source map으로 원래 파일에 귀속하고, 결과 JSON과 `.cpuprofile`(Chrome DevTools 성능 탭에서 열린다)은 `target/similar-drag-perf/`(`VALLY_PERF_OUT_DIR`로 바꾼다)에 쓴다. 부하 없는 PC에서 `--workers=1`로 돌린다. Playwright `trace`는 기본이 `"off"`이므로 실패한 시험을 추적할 때만 `VALLY_E2E_TRACE=retain-on-failure`(또는 `on`, `1`)를 켜고 해당 spec을 다시 돌린다. trace 파일은 실행 폴더의 `results/`에 남는다.

frozen 의존성 설치, WASM 준비와 타입 검사, 현재 UI의 Vite 빌드가 성공한 뒤 실행별 정적 호스트와 Playwright를 시작한다. Rust 서버·DB·원천 수집을 준비하지 않는다. 각 시험의 `Scenario`가 생성된 애플리케이션 DTO 타입에 맞는 HTTP·WebSocket 응답과 문서 저장 상태를 제공한다. 알 수 없는 API·외부 통신은 실패한다. 준비 단계가 실패하면 시험을 실행하지 않는다.

`web/src/api/generated/`의 TypeScript 정의는 각 Rust 계약 크레이트의 `ts-rs` 단위 시험이 만든다. 브라우저 계약 DTO는 `python3 scripts/dev.py cargo test -p browser-contract`, 기기·허브 와이어 계약(`generated/contract/`)은 `cargo test -p contract`, `server`에 남은 모듈 타입은 `cargo test -p server`가 생성한다(`cargo test -p server`만 돌려서는 `browser-contract` 타입이 갱신되지 않는다).

각 실행은 `target/web-runs/e2e-<고유값>/`에 다음 경로를 만든다.

| 경로 | 용도 |
|---|---|
| `static.log` | 동적 loopback 포트의 실행별 정적 호스트 로그 |
| `dist/` | 이번 실행에서 빌드한 UI |
| `tmp/` | 실행별 준비 경로 (브라우저 임시는 짧은 `target/t` 아래 고유 경로) |
| `results/` | Playwright 결과·실패 추적 |
| `report/` | HTML 보고서 |

`web.py`는 새 실행 폴더를 만들기 전에 `target/web-runs`를 한 번 정리한다. `wasm`·`check`·`e2e`·`doctor`·`live`가 모두 그렇다. 종류(폴더 이름의 첫 `-` 앞)마다 통과한 실행은 최근 5개, 실패한 실행은 최근 10개만 남기고 나머지를 지운다. 최근 순서는 manifest의 `started_at`이고, 없으면 폴더 수정 시각이다. 6시간 넘게 `running`이거나 manifest가 없는 폴더는 실패로 센다. 6시간이 안 된 것은 다른 실행일 수 있어 지우지도 세지도 않는다. 심볼릭 링크, 파일, `<종류>-<고유값>`이 아닌 폴더, `target/dev-runs`는 건드리지 않는다. 지운 것이 있으면 `dev-web:` 줄로 개수와 크기를 알린다. 지우다 실패하면 경고만 내고 실행을 계속한다. 값은 `scripts/web.py`의 `KEPT_PASSED_RUNS`, `KEPT_FAILED_RUNS`, `STALE_RUN_SECONDS`다.

도구가 출력한 경로에서 결과를 확인한다. 기본 worker는 8이며 Playwright 인수로 바꿀 수 있다. 기본 worker(8)나 전체 실행 같은 무거운 E2E는 `systemd-run --user --scope -q -p MemoryHigh=16G -p MemoryMax=24G --` 같은 메모리 상한 scope 안에서 돌리는 것을 전제로 한다. 한 실행의 동시 브라우저는 12개가 상한이다. `web.py`는 `--workers`·`-j`가 12를 넘으면(퍼센트는 코어 수로 계산해 비교) `--workers=12`로 줄이고 `dev-web:` 줄로 알린다. `web.py`를 거치지 않는 직접 Playwright 실행도 `chromium` project의 `workers: 12`로 12개를 넘지 않는다. `--output`을 직접 지정하면 해당 경로를 사용하므로 동시 실행마다 다른 경로를 선택한다. 브라우저 임시 경로는 절대 경로로 정규화해 `TMPDIR`로 전달한다.

도구는 `VALLY_E2E_STATIC_DIR`로 이번 UI 빌드를 전달하고 정적 호스트를 빈 포트(`VALLY_E2E_PORT=0`)에 띄운다. 주소는 `VALLY_E2E_BASE_URL`로 Playwright에 전달한다. 종료 시 이번 호스트만 정리한다. 이전 `web/dist`는 이번 산출물로 사용하지 않는다. 직접 Playwright를 실행하는 CI는 `web/dist`와 기본 포트 4173을 사용한다. 동시 직접 실행에서는 서로 다른 `VALLY_E2E_PORT`를 지정한다.

시험은 `harness.ts`의 `test`와 `scenario`를 사용한다. `scenario.documents`는 시험 안의 탭·추가 문맥에서 공유하고 다음 시험에서 새로 만든다. `scenario.reply/on/hold`와 실시간 프레임으로 화면 입력을 명시한다. 자료 수집·계산·재시도·재시작 영속성은 실제 Rust 서비스 시험이 담당한다.
`web.py e2e`는 같은 저장소의 모든 worktree를 합쳐 한 번에 하나만 Playwright를 돌린다([`scripts/e2e_queue.py`](../scripts/e2e_queue.py)의 `RUNNING_SLOTS`). 준비와 빌드를 마친 뒤 줄을 서고, 먼저 온 순서대로 시작한다. 기다리는 동안에는 앞에 있는 실행 수를 `dev-web:` 줄로 알린다. 기다리는 사이에 소스를 고치면 그 실행은 실패하므로 다시 돌린다. 강제로 끝난 실행의 자리는 저절로 비므로 줄을 손으로 지우지 않는다. `web.py`를 거치지 않는 직접 Playwright 실행은 줄을 서지 않으므로 로컬에서는 쓰지 않는다.

전체 E2E는 배포 전 수동으로 1회 실행한다. 기본 워커(8) 또는 12워커 단일 실행과 2-shard 실행을 고를 수 있다(동시에 두 shard를 같은 호스트에 겹쳐 띄우지는 않는다).

```sh
python3 scripts/web.py e2e
python3 scripts/web.py e2e --workers=12
python3 scripts/web.py e2e --workers=6 --shard=1/2
python3 scripts/web.py e2e --workers=6 --shard=2/2
```

도는 범위는 시점에 따라 고른다.

| 시점 | 명령 | 도는 것 |
|---|---|---|
| 개발 중·PR 전 | `python3 scripts/web.py e2e --changed` | 고치거나 새로 만든 spec + 바뀐 코드와 관련된 spec(합쳐서 파일 10개·시험 약 150개까지) |
| 여러 화면이 함께 쓰는 부품을 고친 PR 전 한 번 | `python3 scripts/web.py e2e --quick` | 위 범위 + 핵심 묶음 8개 |
| 배포 전 한 번 | `python3 scripts/web.py e2e` | 전체 |
| 매일 새벽 | `python3 scripts/e2e_nightly.py` | 전체 + 실패한 시험만 한 번 더 |

`e2e_nightly.py`는 실패가 있을 때만 표준 출력에 쓴다. 다시 돌려도 실패한 시험과 다시 돌리면 통과한 시험을 나눠 적는다. 모두 통과한 커밋은 기억해 두고 다시 돌리지 않는다. 시험 결과 없이 끝나면 1로 끝난다.

`--changed`는 [`scripts/e2e_select.py`](../scripts/e2e_select.py)의 `select_e2e_specs`로 `origin/main`과의 변경분·작업 트리에서 고른다. 직접 바뀐 spec은 모두 돌고, 남는 자리를 관련 spec으로 채운다. 합쳐서 파일 10개, 시험 약 150개까지다(`MAX_SELECTED_SPECS`·`MAX_SELECTED_TESTS`, 시험 수는 파일의 `test(` 줄로 센 어림). 바뀐 파일 여러 개와 관련된 spec이 먼저이고, 20개가 넘는 spec이 함께 가져오는 파일의 사용처는 그 뒤에 핵심 묶음부터 넣는다. 상한을 넘어 뺀 spec은 개수를 `dev-web:` 줄로 알리고 배포 전 전체 E2E가 확인한다. 관련 spec이 없으면 빌드 없이 성공으로 끝난다. 비교 기준은 `--base`로 바꾼다.

`--quick`은 `--changed`와 같은 범위에 핵심 묶음 8개(`boot-states`, `page-frame`, `win-canvas`, `search`, `indicators`, `screener`, `direct-ux`, `phone-shell`)를 합쳐 한 번에 돌린다. 핵심 묶음은 상한에 세지 않는다. `--base` 기준이 없거나 비어 있으면 오류로 종료한다.

```sh
python3 scripts/web.py e2e --quick
python3 scripts/web.py e2e --quick --base=main
```

수동으로 고를 때도 같은 기준을 따른다. spec은 화면을 겉에서 시험하고 `../src/`에서는 생성된 API 타입, 차트 설정, 그리기 도우미를 주로 가져온다. 화면 컴포넌트를 거의 가져오지 않으므로 import를 따라가는 선택(Playwright `--only-changed`)은 컴포넌트 변경과 관련된 spec을 잡지 못한다. 다음에서 고른다.

- 고친 spec 자체
- 고친 기능 영역 이름의 spec(`drawing-*`, `financial-*`, `screener-*`, `chart-*`, `win-*`, `watchlist*`, `phone-*` 등)
- 바뀐 화면의 문구·역할·`data-testid`를 쓰는 spec. `rg -l "종목 검색" web/e2e`로 찾는다.
- 공용 부품을 고치면 핵심 묶음과 그 부품을 거치는 주요 흐름 spec 몇 개

고른 spec은 한 번에 넘긴다. 준비 단계가 실행마다 한 번 돈다. 작업마다 전체 e2e를 돌리지 않는다. 전체 E2E를 배포 전에 돌리는 규칙은 그대로 유지한다.

```sh
python3 scripts/web.py e2e e2e/search.spec.ts e2e/search-filters.spec.ts
```

브라우저가 없는 환경에서는 웹 의존성 설치 후 Chromium을 준비한다. Linux 시스템 의존성과 sandbox 설정은 기존 프로젝트 절차를 따른다.

```sh
cd web
pnpm exec playwright install --only-shell chromium
```

## 시험 작성 시 주의사항

시험 작성 기준(`clockStart`, `clock.setSystemTime`, 임시 웹 시험 파일 위치 포함)은 [e2e 시험 작성 기준](e2e-tests.md)을 따른다.

웹 검증 도구를 변경하면 다음 시험을 실행한다. 실원천 도구의 loopback 시험은 [실제 DART 확인](#명시적으로-실제-dart-확인)을 따른다.

```sh
python3 scripts/test-web.py
```

## WASM 재사용과 직접 pnpm 명령

`pnpm wasm`, `pnpm typecheck`, `pnpm test`, `pnpm build`도 같은 WASM 준비 경로를 사용한다. 이 명령에 외부 `flock`을 추가하지 않는다. `build-wasm.sh` 자체가 준비 도구로 연결된다.

WASM의 입력은 해당 크레이트와 전이적인 로컬 의존성의 파일, workspace 매니페스트·lockfile, Cargo 설정, 빌드 도구·도구 체인과 빌드 환경이다. 산출물의 체크섬은 `target/web/wasm.json`에 저장한다. UI만 바뀌면 WASM을 재사용한다. 입력 변경·파일 누락·손상 시 다시 준비하며, 동시에 요청하면 잠금 획득 후 다른 요청이 준비했는지 재확인한다.

새 WASM은 임시 패키지에 빌드한 뒤 완성된 산출물로 교체한다. 빌드 실패나 빌드 도중 입력 변경은 이전 패키지를 새 입력의 결과로 기록하지 않는다. 이 WASM 재사용 기록은 worktree 안에서 관리한다. 서버 실행 파일의 worktree 간 공유는 [개발 서버 빌드 재사용](development-builds.md)을 따른다.

## 설치 전에 Chromium 진단

```sh
python3 scripts/web.py doctor
python3 scripts/web.py doctor --headed --json
```

빌드·설치·인증 요청 없이 Python·Node·pnpm·Playwright·브라우저 파일과 실제 Chromium 페이지 실행을 확인한다. 기본은 headless이며 `--headed`는 headless와 headed를 각각 실행한다. DISPLAY 부재, 의존성 부재, 실행 실패와 TMPDIR의 Unix socket 길이 문제는 별도 상태다. CUA 연결은 검사하지 않으므로 CUA 실패를 로컬 Chromium 실패로 해석하지 않는다. `--json`은 JSON Lines로 진단과 manifest 경로를 출력한다. 실패는 종료 코드 1이다.

기본 브라우저 `TMPDIR`는 worktree 안의 짧은 `target/t`다. Chromium과 E2E는 그 아래에 고유한 임시 디렉터리를 만든다. doctor는 사용자가 지정한 `TMPDIR`도 검사한다. 긴 경로로 실패하면 `TMPDIR`를 해제하거나 worktree 안의 짧은 경로를 지정해 다시 진단한다. doctor가 설치를 대신 실행하지 않는다.

## 명시적으로 실제 DART 확인

```sh
python3 scripts/web.py live --mode connect
python3 scripts/web.py live --mode full --headed --timeout 600
python3 scripts/web.py live --mode full --headed --key-file /absolute/path/to/.env
```

`OPENDART_API_KEY` 환경변수 또는 명시한 `--key-file`에서 키 하나만 읽는다. 키가 없으면 준비·접속 없이 `not_configured`와 종료 코드 1을 기록한다. 파일을 복사하지 않고 서버 자식의 환경에만 키를 전달한다. 기존 `VALLY_ENV_FILE`·키움 설정·proxy 환경은 자식에 넘기지 않는다. 명령을 명시 실행하면 실제 DART를 호출하므로 자동 시험에서 사용하지 않는다.

각 실행은 키움 의존성이 없는 `dart-smoke` 재무 서비스를 동적 loopback 포트로 시작한다. 임시 재무 DB와 로그는 `target/web-runs/live-<고유값>/`에 둔다. 사용자 서버와 실제 키움은 사용하지 않는다. 종료 시 자신이 시작한 프로세스만 중지한다. 제품의 DART client·TLS·인증서 검증을 그대로 사용하며 별도 Python DART 호출은 하지 않는다.

- `connect`는 새 DB에서 `corpCode.xml`·`company.json`을 통한 `005930`의 회사 식별을 확인한다. `connected`는 전체 수집과 UI를 검증했다는 뜻이 아니다.
- `full`은 재무 서비스·WASM 준비와 현재 UI 빌드 후 전체 수집이 `ready`로 끝나고 available 매출액이 존재해야 한다. 이어 Chromium에서 같은 보고연도의 표시값을 실제 재무 API 숫자와 비교하고 스크린샷을 남긴다. 가격·종목·문서 응답은 진단용 브라우저 입력이며 실제 시세 검증으로 세지 않는다. 수집 중의 available 값, `partial_failure`, 미확인·미공시·산출 불가만 있는 결과는 성공으로 세지 않는다. 각 지표의 available 개수와 상태·사유를 `result.json`에 남긴다.

종목은 `005930` 하나로 고정한다. 준비 이후 원천 단계는 `--timeout` 10~600초(기본 300초), 앱 조회는 최대 300회이며 UI는 별도 최대 120초다. refresh POST와 자동 재실행은 없다. 제품 DART client의 요청 간격 250ms와 단일 수집 작업에 따라 원천 단계의 요청 상한은 `4 × timeout + 2`다. 요청수를 프록시로 측정한 값은 아니며, 실제 호출은 준비와 응답 시간에 따라 더 적다. 빠른 mode도 제품 API가 시작한 수집은 종료 직전까지 진행될 수 있다. 네트워크 실패나 시간 초과는 실패 결과를 남긴다.

`result.json`, `api.json`, `browser.json`, `financials.png`, 정제된 서버 로그와 `manifest.json`을 함께 확인한다. 이전 DB·과거 실원천 로그는 재사용하지 않는다. trace·인증 헤더·인증 URL은 수집하지 않는다. 자동 행동 시험은 loopback 또는 가짜 모듈만 사용한다.

```sh
python3 scripts/test-live.py
node scripts/test-dart-ui.mjs
```

`test-dart-ui.mjs`는 현재 `web/dist`를 열어 loopback 재무 응답이 진단 화면에 실제로 표시되는지 검증한다. 웹 빌드가 먼저 필요하며 외부 원천을 호출하지 않는다. 별도 산출물 경로는 첫 인수로 지정한다. 이 진단은 로컬 전용이고 GitHub 러너에서는 돌리지 않는다.

## 실행 근거 확인

`web.py wasm/check/e2e/doctor/live`는 실행별 `target/web-runs/<종류>-<고유값>/manifest.json`을 남긴다. `e2e`와 `live`는 준비 시작 source를 고정하고 단계 진입·종료와 최종 종료에서 다시 대조한다. `live`의 재무 서비스·DuckDB는 자식 빌드 manifest의 source와 해시를 확인해 실행별 `bin`에 복사하고 그 사본을 실행한다. 이후 공유 `target/dev/bin`이 바뀌어도 실행 사본은 유지한다. `e2e`와 `live --mode full`은 현재 실행의 `dist`를 다시 빌드하며, 서버·DuckDB·WASM·UI의 기록과 실제 파일도 단계 경계와 브라우저 전후에 대조한다. source나 실행 산출물이 다르면 해당 실행은 실패하며 다른 실행을 막지 않는다. 이전 `web/dist`로 대체하지 않는다. 준비 실패 시 이후 단계는 `not_run`이며 Playwright를 실행하지 않는다.

manifest는 HEAD, dirty 여부, 비밀 파일을 제외한 source 지문, 서버·DuckDB·WASM·UI의 SHA-256과 기존 빌드 키, 명령·종료 코드·시간·로그 경로를 기록한다. `execution`의 `direct`와 `reused`는 이번 빌드와 기존 지문 검증 후 재사용을 구분한다. 전체 종료 상태와 각 명령의 종료 코드는 별개다. 환경 전체와 diff 원문은 저장하지 않는다. 마지막 JSON 한 줄의 `manifest` 경로로 성공·실패 모두 확인한다. 로그는 키·토큰·인증 URL·헤더를 정제한다.

검증 실행 범위에서는 SIGTERM·SIGINT를 정리 가능한 중단으로 처리한다. 소유 자식과 명령별 별도 세션의 자식 프로세스를 정리하고 실패 manifest를 남긴다. `live`는 실패 `result.json`도 남긴다. 부모 종료 코드는 SIGTERM 143, SIGINT 130이며 manifest의 `signal`·`termination_reason`과 일치한다. 명령의 `process_exit_code`는 정리 후 실제 자식 종료 코드여서 부모 코드와 다를 수 있다. 중첩 실행은 기존 처리를 유지하고 범위를 나갈 때 이전 신호 처리기를 복원한다. 모듈 import는 신호 처리를 바꾸지 않는다. SIGKILL처럼 처리할 수 없는 중단은 이 정리를 보장하지 않는다.
