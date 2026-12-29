# e2e 시험 작성 기준

`web/e2e`의 Playwright 시험을 쓰거나 고치기 전에 읽는다. e2e를 돌리는 방법과 산출물 경로는 [로컬 웹 검사와 E2E](web-checks.md)에 있다. 자동으로 확인할 수 있는 규칙은 [기계 검사](#기계-검사)에서 막고, 나머지는 이 문서와 리뷰가 맡는다.

시험은 `harness.ts`의 `test`와 `scenario`를 쓴다.

## 한 시험은 한 동작을 확인한다

여러 대상(그리기 도구 44개 등)을 확인할 때 한 시험 안의 반복문으로 돌지 않는다. 시험 하나가 길어지면 부하 때 시험 제한 90초를 넘긴다.

- 대상을 그룹(한 그룹 4개 이하)으로 나누고 그룹마다 `test`를 만든다. 파일 최상위 `for` 안에서 `test(...)`를 호출한다.
- 그룹 목록을 합치면 전체 목록과 같다는 빠짐없음 시험을 함께 둔다. 대상이 늘어도 그룹에서 빠지면 이 시험이 실패한다.

예는 [`web/e2e/drawing-tools-all.spec.ts`](../web/e2e/drawing-tools-all.spec.ts)다. `SLICES`의 `slice`마다 `test(\`모든 도구 ${slice.name}: …\`)`를 만들고, 빠짐없음 시험이 `TOOLS` 44개와 모든 그룹·배치 형태를 `SLICES`가 빠짐없이 담는지, 한 묶음이 `SLICE_SIZE`를 넘지 않는지 확인한다.

## 시간 예산은 30초다

부하가 없을 때 시험 하나는 30초 이하여야 한다. 시험 제한 90초를 부하 때 측정한 배율 3배로 나눈 값이다. 넘으면 위 방식으로 나눈다. 예산을 넘는다고 `test.setTimeout`이나 `test.slow`로 제한을 늘리지 않는다.

반대로 너무 잘게 쪼개지 않는다. 시험마다 새 context를 만들고 앱을 열기 때문에 시험 하나에 약 0.2초(Navigate와 Before Hooks)가 든다. 몇 초짜리 시험을 단언 하나씩으로 쪼개면 전체가 느려진다. 한 동작을 확인하는 데 필요한 단언은 한 시험에 둔다.

같은 페이지 안에서의 단순 탭/목록 전환을 검증할 때마다 `page.goto()`를 반복하지 않고 UI 클릭이나 `page.goBack()`을 쓰며, 반응형 폭 검증도 2px 단위 전수 루프 대신 CSS 브레이크포인트 경계값과 전후 1단계를 고른다.

## `launchOptions`와 선택기 규칙

- 키움 직결·금고 시험은 [`web/playwright.config.ts`](../web/playwright.config.ts)의 `broker` 프로젝트와 [`web/e2e/fixtures/broker-args.ts`](../web/e2e/fixtures/broker-args.ts)가 공용 `launchOptions`를 준다. 개별 spec 파일에 `test.use({ launchOptions })`를 추가해 워커 풀을 쪼개지 않는다.
- 개발 중·PR 전 선택(`python3 scripts/web.py e2e --changed`)과 넓은 확인용 빠른 선택(`--quick`)은 [`scripts/e2e_select.py`](../scripts/e2e_select.py)의 `FEATURE_SPEC_PREFIXES`를 쓰고, `--quick`은 `CORE_E2E_SPECS`를 더한다. 새 `web/src/features/<이름>` 디렉터리나 도메인 spec 접두사가 기존 이름과 다르면 `FEATURE_SPEC_PREFIXES`를 함께 맞춘다.

예산 초과는 실패가 아니라 경고다. 실행이 끝나면 `budget-reporter.ts`가 30초를 넘은 시험을 오래 걸린 순서로 출력하고 실행의 `results/budget.json`에 남긴다. 예산은 `VALLY_E2E_BUDGET_MS`로 바꿀 수 있다.

시험별 시간은 같은 `results/`에 `durations.json`으로도 남는다. 최상위는 `runStart`(실행 시작 시각), `result`(Playwright의 실행 결과. 중단되면 `interrupted`), `notRun`(돌지 못한 시험 수), `globalErrors`(시험 밖에서 난 오류 수), `count`(시험 수), `tests`(시험마다 `file`, `line`, `title`, `status`, `durationMs`, `workerIndex`, `startMs`(실행 시작부터 잰 시작 시각), `retry`)다. 재시도, 실패, 건너뜀도 한 줄씩 들어간다. 실행 폴더는 곧 지워지므로 같은 JSON을 gzip과 base64로 바꾼 한 줄 `e2e-durations: <base64>`도 표준 출력에 나와 CI 로그에 보존된다. 이 줄은 마지막 요약보다 앞에 나온다. 로그에서 JSON으로 되돌린다.

```
grep '^e2e-durations: ' e2e.1.log | cut -d' ' -f2 | base64 -d | gunzip
```

## 휴대폰 검색 결과는 터치로 고른다

휴대폰 시험에서 검색 결과는 [`web/e2e/phone.ts`](../web/e2e/phone.ts)의 `pickPhoneSearchResult`로 고른다. 마우스 `click`은 커서를 그 자리에 남기고, 올라오는 종목 한 장의 "왜 움직였지?" 뱃지가 커서 밑을 지나며 hover 카드를 연다. 그러면 다음 바깥 클릭이 카드를 닫는 데 쓰인다.

## 시간 대신 상태와 이벤트를 기다린다

고정 시간을 기다리지 말고 기다릴 상태를 정한다.

- web-first 단언: `expect(locator).toHaveAttribute(...)`, `toBeVisible()` 등
- `expect.poll`: 값이 조건을 만족할 때까지 다시 읽는다. 시나리오가 저장한 상태나 요청 기록처럼 node 쪽 값만 읽을 때는 간격이 촘촘한 `pollSaved`(`harness.ts`)를 쓴다
- `page.waitForResponse`
- `scenario.hold`로 응답을 붙잡고 `reply`로 풀어 늦은 응답을 시험한다
- 앱이 내놓는 `data-*` 속성(`data-value` 등)

`harness.ts`의 `test`를 쓰면 크기와 위치를 재는 호출은 팝오버가 다 열린 뒤에 잰다. 기다리는 움직임과 호출은 [`web/e2e/measure-after-open.ts`](../web/e2e/measure-after-open.ts)에 있다. 그 밖의 움직임이 끝나기를 기다릴 때는 `expectMenuOpened`를 쓴다.

차트 화면을 열거나 새로고침할 때는 `harness.ts`의 `openChart(page, url)`와 `reloadChart(page)`를 쓴다. 새 문서의 `/api/bars` 응답까지는 시험 제한 안에서 기다리고, 그 뒤의 상태만 `expect`로 확인한다. `page.goto` 바로 뒤의 15초 단언은 부팅 전체를 기다리게 되어 부하에서 먼저 실패한다. 다른 화면은 `navigateUntilResponse(page, 경로, 이동)`로 첫 화면이 기대는 응답을 기다린다.

`expect`의 제한 시간은 기본 15초이고 더 짧게 두지 않는다. 바깥 `toPass`가 다시 시도하는 안쪽 단언 하나의 짧은 제한만 예외다. 부하에서 짧은 제한이 먼저 실패하면 흔들리는 시험이 된다.

## 고정 대기는 "N초 안에 일어나지 않는다"를 볼 때만 쓴다

무언가 일어나지 않음을 보려면 시간이 지나야 하므로 이때만 고정 대기를 쓴다.

1. 먼저 `clockStart`와 `page.clock`(`install`, `fastForward`)으로 가상 시간을 넘긴다. 예는 [`financial-consistency.spec.ts`](../web/e2e/financial-consistency.spec.ts)의 `page.clock.install`과 `fastForward`다.
2. 실제 시간이 필요할 때만 `harness.ts`의 `fixedWait(page, ms, reason)`을 쓴다. 이유는 주석이 아니라 인수로 적는다. 이유가 비면 시험이 실패하고, 이유와 시간이 시험 annotation `fixed-wait`으로 HTML 보고서에 남는다.

수십 초를 넘길 때는 `runFor`가 아니라 `fastForward`를 쓴다. `runFor`는 그 사이의 모든 프레임과 타이머를 돌려 부하에서 시험 제한을 다 쓴다. `fastForward`는 밀린 타이머를 한 번씩만 돌린다.

`page.waitForTimeout`을 시험에서 직접 부르지 않는다. 기계 검사가 막는다.

`clockStart`와 `clock.setSystemTime` 주의사항:

- `clockStart`는 브라우저 시계를 고정한다. 서버 기준 재시도 시험은 합성 응답의 `Date` 헤더와 함께 명시하고 필요하면 `clockStart: null`로 실행한다.
- 시계를 멈출 때는 `clock.pauseAt`을 직접 부르지 않는다. 흐르는 시계가 넘긴 시각을 먼저 지나치면 `Cannot fast-forward to the past`로 실패한다. 화면을 열기 전부터 정한 시각에 멈추려면 `harness.ts`의 `installPausedClock(page, 시각)`, 흐르던 시계를 지금 시각에 멈추려면 `pauseClock(page)`를 쓴다. 기계 검사가 막는다.
- Playwright `clock.setSystemTime`은 벽시계만 바꾸고 `performance.now`는 그대로다.
- `clock.install`은 `AbortSignal.timeout`과 `setTimeout`으로 건 요청 제한도 가짜 시계에 묶는다. 요청을 내보내는 주기와 그 제한을 `runFor` 한 번에 함께 넘기면 실제 응답이 오기 전에 요청이 끊긴다. 주기까지만 `fastForward`로 넘기고 응답을 기다린 뒤 다음 시간을 넘긴다. 예는 [`visitor-workspace.spec.ts`](../web/e2e/visitor-workspace.spec.ts)의 `passAccessWatch`다.

## 시험은 서로 독립이다

Playwright 설정이 `fullyParallel: true`라서 같은 파일의 시험도 서로 다른 worker에서 동시에 돈다. 시험 사이에 상태를 공유하지 않는다.

- 상태는 `scenario` fixture가 시험마다 새로 만든다. `scenario.documents`는 한 시험 안의 탭과 추가 context가 공유하고 다음 시험에서 새로 만든다.
- `beforeAll`, `afterAll`, `serial` 모드, 모듈 수준의 바뀌는 변수(`let`, `var`)를 쓰지 않는다.
- 앞 시험의 결과에 기대는 시험을 쓰지 않는다. 한 시험이 필요로 하는 상태는 그 시험이 만든다.

## 다시 시도로 덮지 않는다

`retries`는 0이다. 흔들리는 시험은 다시 시도로 덮지 않고 원인을 고친다.

기본 설정의 Playwright `trace`는 `"off"`다. 실패 원인을 추적하려면 `VALLY_E2E_TRACE=retain-on-failure`(또는 `on`, `1`)를 켜고 해당 spec·줄만 다시 실행해 실행 폴더의 `results/`와 `report/`를 확인한다.

```sh
env VALLY_E2E_TRACE=retain-on-failure python3 scripts/web.py e2e e2e/<파일>.spec.ts:<줄>
```

## 시간에 민감한 새 시험은 부하에서 반복해 확인한다

대기, 애니메이션, 실시간 프레임, 늦은 응답을 다루는 새 시험은 부하를 흉내 내 반복으로 확인하고, 명령과 결과를 PR 본문에 적는다.

재현 수단은 두 가지다.

- 결정적 방법: `scenario.hold`와 `reply`로 응답을 늦추고, `clockStart`와 `page.clock`으로 가상 시간을 넘기고, 앱이 내놓는 상태·전환 완료 신호(`data-*`, `aria-*`)를 기다린다.
- 그 실행에만 거는 제한: 아래 `VALLY_E2E_CPU_THROTTLE`과 `VALLY_E2E_BOOT_DELAY_MS`다. 뒤의 것은 `GET /api/ui-state` 응답을 그 밀리초만큼 늦춰 부팅이 느린 상황을 결정적으로 만든다. `16000`이면 `page.goto` 바로 뒤의 15초 단언이 실패한다.

PC 전체에 인위적 부하를 걸지 않는다. 무한 루프, `stress`·`stress-ng`, 코어 수만큼의 바쁜 프로세스, 같은 시험 실행을 여러 벌 동시에 띄우는 것이 모두 해당한다. 이 PC는 다른 작업자가 함께 쓰므로 전체 부하는 그들을 함께 느리게 하고 다른 시험을 흔든다. 위 수단으로 재현하지 못하면 부하를 키우지 않고, 무엇을 시도했는지 보고하고 멈춘다.

```sh
env VALLY_E2E_CPU_THROTTLE=4 python3 scripts/web.py e2e --repeat-each=20 --workers=6 e2e/<파일>.spec.ts:<줄>
```

`VALLY_E2E_CPU_THROTTLE`은 1 이상의 수이며, `scenario` fixture가 그 context의 모든 페이지에 Chromium CPU 제한을 건다. 실제 부하는 시험 실행기와 정적 호스트도 느리게 하므로 완전히 같지는 않지만, 브라우저 안의 타이머·애니메이션·렌더 경합을 반복으로 재현하기에는 충분하다. `--repeat-each`와 `--workers`는 Playwright 인수다. `--workers`가 12를 넘으면 12로 줄어든다.

시험이 Docker 컨테이너를 띄울 때는 `--network host`나 `--network none`을 쓴다. 기본 bridge 네트워크는 호스트에 veth 인터페이스를 만들었다 지우고, 그때 이 PC에서 돌던 Chromium의 요청이 `net::ERR_NETWORK_CHANGED`로 끊긴다. 화면 조각을 못 받은 e2e는 창을 찾다가 시험 제한 90초를 넘긴다.

## 부하 실패는 기록하고 모아서 고친다

부하 때만 실패한 시험은 `flaky` 라벨을 붙인 GitHub 이슈로 연다. 같은 spec의 이슈가 열려 있으면 그 이슈에 댓글로 더한다. 시험을 끄거나 시간 제한만 늘리는 것은 고침이 아니다.

## 기계 검사

| 무엇을 | 어디서·언제 | 허용 목록 | 고칠 방법 |
|---|---|---|---|
| `harness.ts` 밖의 `waitForTimeout` | [`scripts/e2e_rules.py`](../scripts/e2e_rules.py). `python3 scripts/web.py check`의 첫 단계이고, PR CI의 `web` 작업으로 머지 전에 돈다 | [`web/e2e/rules-baseline.json`](../web/e2e/rules-baseline.json)의 `waitForTimeout`(파일별 개수) | 상태·이벤트를 기다리거나 `page.clock`, 실제 시간이 필요하면 `fixedWait` |
| `serial` 모드(`describe.serial`, `mode: "serial"`) | 같음 | `serial` | 시험마다 `scenario` fixture로 상태를 새로 만든다 |
| `beforeAll`, `afterAll` | 같음 | `beforeAll-afterAll` | 같음 |
| spec 파일의 모듈 수준 `let`, `var` | 같음 | `module-variable` | 같음 |
| `test.setTimeout`, `test.slow`, `describe.configure`의 `timeout` | 같음 | `test-timeout` | 30초 예산을 넘는 시험은 그룹별 시험으로 나눈다 |
| `harness.ts` 밖의 `pauseAt` | 같음 | `pauseAt` | `installPausedClock` 또는 `pauseClock` |
| 30초를 넘은 시험 | [`web/e2e/budget-reporter.ts`](../web/e2e/budget-reporter.ts). e2e 실행이 끝날 때 보고하고 `results/budget.json`에 남긴다. 경고만 하며 종료 코드를 바꾸지 않는다 | 없음 | 그룹별 시험으로 나눈다 |

허용 목록은 지금 있는 시험이 걸리는 곳만 담은 파일별 개수다. 양쪽으로 맞춘다. 개수가 늘면 실패하고 고칠 방법을 출력한다. 개수가 줄어도 실패하고 허용 목록을 낮추라고 출력한다. 줄어든 자리가 다시 차는 것을 막기 위해서다. 줄 번호가 아니라 개수라서 다른 줄을 고쳐도 걸리지 않는다. 허용 목록을 늘려서 새 위반을 통과시키지 않는다.

반복문 안의 여러 대상과 짧은 `expect` 제한은 정규식으로 가려낼 수 없어(정당한 `toPass` 안의 짧은 제한과 모양이 같다) 이 문서와 시간 예산 보고에 맡긴다.

## 임시 시험 파일

임시 웹 시험 파일은 `web/` 안에 둔다. 밖에서는 ESM 설정이 적용되지 않아 `import.meta`가 실패할 수 있다.
