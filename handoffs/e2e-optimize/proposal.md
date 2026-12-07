# web/ 전체 E2E 최적화 제안서

- 기준 커밋: `020bb7367` (`origin/main`)
- 상태: 조사 완료, 코드 미수정 (제안 단계)
- 측정 근거: 진행 중 main 전체 실행(`bvasr9mim.output`, `--workers=2`, `e2e-1shpne52`) 및 저장소 내 완료된 전체 실행 7건의 `manifest.json` · `durations.json` (`e2e-btef3xjs`, `e2e-uvcfs24l`, `e2e-dbu4fkhb`, `e2e-k2ixic5a` 등), 정적 코드 전수 감사

---

## 결정이 필요한 사항 (`[Q*]`)

### [Q1] 기본 워커 수 상향 (`scripts/web.py` `DEFAULT_E2E_WORKERS`)
현재 `python3 scripts/web.py e2e`는 `--workers`를 생략하면 `DEFAULT_E2E_WORKERS = 2`를 강제한다(`scripts/web.py:23,137`). 32코어·91GiB 호스트에서 `w=2`는 31~33분, `w=6`은 11.3분, `w=12`는 10.1분이 걸렸으나 `w=12`는 시험당 시간이 `+86%` 급증해 부하성 타임아웃·실패(3건)가 늘었다.
- **A안 (추천)**: `DEFAULT_E2E_WORKERS`를 `6`으로 올리고 `MAX_E2E_WORKERS = 12`는 유지한다(무실패 실측 11.25분, 시험당 시간 증가 `+14%`).
- **B안**: `DEFAULT_E2E_WORKERS = 4`로 보수적으로 올린다(18.2분).
- **C안**: `DEFAULT_E2E_WORKERS = 2`를 유지하고 배포 문서·실행 명령만 `--workers=6`으로 바꾼다.

### [Q2] 앱 코드(`web/src/`) 부트 최적화 포함 여부
2,525건 중 77.5%가 2초 미만 시험이며 전체 시간의 53.8%를 차지한다. 테스트 코드만 고쳐서는 시험마다 반복되는 `page.goto("/")` 62개 청크 프리로드·WASM 워커 컴파일 비용을 줄이기 어렵다.
- **A안 (추천)**: 테스트 인프라(`launchOptions` 프로젝트 분리, `context.route` 범위 축소, `trace: "on-first-retry"`, TLS 인증서 1회 생성)와 앱 부트 최적화(`indicators-wasm` 지연 기동, `PageStage`·`WINDOW_CONTENT` `React.lazy` 분할)를 함께 진행한다.
- **B안**: `web/e2e/`와 `scripts/web.py`만 고치고 `web/src/` 프로덕션 코드는 건드리지 않는다.

### [Q3] 매트릭스·스크린샷 전용 시험 축소 방식
`design-gallery.spec.ts` 40건(전체 시간의 약 1%)은 픽셀·레이아웃 검증 없이 `page.screenshot()`만 찍고 삭제된다. 또한 여러 spec이 동일 로직을 2~7개 화면 크기에서 재부팅·반복한다.
- **A안 (추천)**: `design-gallery.spec.ts`의 대량 촬영은 `VALLY_E2E_SCREENSHOTS=1` 전용으로 돌리거나 대표 1테마×1밀도로 줄이고, 동일 상태 기계 검증의 다중 뷰포트 반복(`setup-wizard`, `quarter-year`, `screener-height`, `screener-current`, `page-frame` 등)은 대표 경계·단일 페이지 리사이즈로 통합한다.
- **B안**: 시험 건수(2,525건)는 유지하고 다중 `goto`를 단일 페이지 `setViewportSize`로 합치거나 내부 루프(101회 리사이즈 등)만 줄인다.

### [Q4] 배포 전 실행의 계층화(빠른 핵심 묶음 vs 전체 실행)
현재 PR 단계는 `docs/web-checks.md:47-58`에 따라 관련 spec만 수동 실행하고, 배포 전 1회 전체 실행을 돌린다.
- **A안 (추천)**: 머지·사전 관문용 빠른 묶음(변경 영향 spec + 핵심 스모크 ~200건, `w=6` 기준 약 1~1.5분)과 배포 전 1회 전체 실행(최적화 적용 후 `w=6` 기준 약 5~7분, 2-shard 병렬 시 약 3~4분)으로 2단 운영한다.
- **B안**: PR은 현행 수동 선택(`web-checks.md`)을 유지하고 배포 전 전체 실행 시간 단축에만 집중한다.

---

## 1. 시간 분해

### 1.1 전체 요약과 워커별 병렬 효율
동일 호스트(32 vCPU, 91GiB RAM)의 최근 전체 실행 실측을 비교하면 다음과 같다.

| 실행 ID (커밋) | 워커 | 시험 수 | 실패 | 사용된 workerIndex 수 | 준비 시간 | Playwright 벽시계 | 시험 시간 합 | 시험당 평균 | 실효 병렬도 (합÷벽시계) | 벽시계÷시험 합 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `bvasr9mim` (`020bb73`, 진행 중) | `2` | 1,520 / 2,525 | 1 | 2 (추정) | 89.7s | ~1,124.0s (18.73m) | 2,222.8s (37.05m) | 1,462ms | 1.98x (98.8%) | 0.506 |
| `e2e-dbu4fkhb` (`6ba61dac`) | `4` | 2,523 | 6 | 44 | 20.7s | 1,092.3s (18.20m) | 4,296.1s (71.60m) | 1,703ms | 3.93x (98.3%) | 0.254 |
| `e2e-btef3xjs` (`836d2867`) | `6` | 2,419 | 0 | 6 | 5.1s | 675.2s (11.25m) | 3,988.1s (66.47m) | 1,649ms | 5.91x (98.4%) | 0.169 |
| `e2e-uvcfs24l` (`796af602`) | `6` | 2,407 | 0 | 6 | 4.9s | 745.3s (12.42m) | 4,399.9s (73.33m) | 1,828ms | 5.90x (98.4%) | 0.169 |
| `e2e-k2ixic5a` (`ba2e6295`) | `12` | 2,523 | 3 | 82 | 17.8s | 606.8s (10.11m) | 7,041.0s (117.35m) | 2,791ms | 11.60x (96.7%) | 0.086 |

`bvasr9mim`에서 관측된 동일 1,240~1,270개 시험 부분집합의 워커 수별 시험당 평균 시간 배율(기저 `w=2` = 1,425ms = `1.00x`)은 `w=4`에서 `1.15x`(1,632ms), `w=6`에서 `1.14x~1.28x`(1,620~1,834ms), `w=12`에서 `1.86x`(2,647ms)로 급등했다. `w=2` 기준 `bvasr9mim`의 전체 완료 예상 시간은 준비 1.5분 + Playwright ~31분 = 약 32.5분이다.

시간 분포(무실패 `e2e-btef3xjs`, 2,419건 기준):
- 2초 미만 시험 1,875건(77.5%, 중앙값 1,244ms)이 **전체 시험 시간의 53.8%(2,147.5s)**를 차지한다.
- 5초 이상 시험은 72건(3.0%)으로 **11.6%(464.0s)**만 차지한다.
- 280개 spec 파일 중 상위 41개 파일이 50%, 상위 122개 파일이 80%를 차지하는 전형적 롱테일 구조다(1위 파일도 전체의 3.1%).

### 1.2 준비 시간 분해 (`manifest.json` 실측)
- **WASM 재사용 시 (`e2e-btef3xjs`)**: 총 **5.10s** (`dependencies` 0.46s + `wasm` 0.19s + `types` 2.51s + `ui` 1.43s + `static` 0.51s).
- **WASM 재빌드 시 (`bvasr9mim` / `e2e-1shpne52`)**: 총 **89.65s** (`dependencies` 0.95s + `wasm` **84.07s** + `types` 2.38s + `ui` 1.77s + `static` 0.49s). 실제 3개 크레이트 `wasm-pack build` 합계는 `27.63s`(`indicators` 10.40s + `script` 7.19s + `engine` 10.04s)이며 나머지 ~56s는 공용 `compile.lock` 대기 시간이다.
- **반복 무결성 검사**: `scripts/evidence.py`의 `source(root)`(저장소 전체 git 파일 SHA-256 해싱)가 실행 1회당 약 17회, `dist/`(198개 파일) 해싱이 약 7회 중복 호출된다(`scripts/web.py:380,386,393-397`, `scripts/evidence.py:253-275`).

### 1.3 spec 파일별 시간 합계 상위 25개
최신 2,523건 전수 실행인 `e2e-dbu4fkhb`(`w=4`) 기준 상위 25개와 `e2e-k2ixic5a`(`w=12`) 값을 나란히 적는다.

| 순위 | spec 파일 | 시험 수 | `w=4` 합계(비중) | `w=4` 평균 | `w=12` 합계 | 비고 |
|---:|---|---:|---:|---:|---:|---|
| 1 | `e2e/win-order-panels.spec.ts` | 80 | 132.1s (3.1%) | 1,652ms | 189.7s | 101단계 폭 축소 루프, 다수 단언 |
| 2 | `e2e/drawing-panes.spec.ts` | 12 | 119.9s (2.8%) | 9,993ms | 45.2s | `w=4`에서 90.4s 타임아웃 1건 + 16.5s 실패 1건 포함 |
| 3 | `e2e/direct-full.spec.ts` | 18 | 111.0s (2.6%) | 6,169ms | 139.9s | `launchOptions` 워커 재생성 + `tikk-gw 있음/없음` 2벌 + `openssl` |
| 4 | `e2e/backtest-page.spec.ts` | 70 | 106.5s (2.5%) | 1,522ms | 246.4s | 70회 `/backtest` 진입 (`script-wasm` + CodeMirror) |
| 5 | `e2e/heatmap-atlas.spec.ts` | 3 | 92.0s (2.1%) | 30,669ms | 4.9s | `w=4`와 `bvasr9mim`(`w=2`) 모두 `L61` 90s 타임아웃 |
| 6 | `e2e/win-book.spec.ts` | 69 | 83.2s (1.9%) | 1,206ms | 153.6s | 다수의 짧은 독립 시험(각 `goto("/")`) |
| 7 | `e2e/market-page.spec.ts` | 75 | 81.2s (1.9%) | 1,082ms | 145.0s | 72회 `/market` 진입 + 10개 `clockStart` `describe` |
| 8 | `e2e/win-journey.spec.ts` | 23 | 79.0s (1.8%) | 3,437ms | 99.6s | 다중 `goto`/`reload` + 4개 뷰포트 루프 |
| 9 | `e2e/win-order.spec.ts` | 61 | 72.3s (1.7%) | 1,186ms | 120.0s | 다수의 짧은 주문 창 시험 |
| 10 | `e2e/chart-settings.spec.ts` | 29 | 65.9s (1.5%) | 2,271ms | 79.4s | 1s `fixedWait` + 다양한 설정 왕복 |
| 11 | `e2e/win-manage.spec.ts` | 22 | 64.5s (1.5%) | 2,933ms | 68.8s | `6s` `fixedWait` × 3건 = 18s 포함 |
| 12 | `e2e/win-layouts.spec.ts` | 23 | 56.5s (1.3%) | 2,456ms | 74.3s | `w=12`에서 `L356` 21.2s 실패 포함 |
| 13 | `e2e/win-ranking.spec.ts` | 37 | 52.2s (1.2%) | 1,412ms | 77.7s | `300ms` `fixedWait` × 4, `5` 카테고리·`3` 폭 매트릭스 |
| 14 | `e2e/win-bar-jump.spec.ts` | 47 | 51.1s (1.2%) | 1,088ms | 77.5s | 47건 독립 시험 |
| 15 | `e2e/screener.spec.ts` | 16 | 46.8s (1.1%) | 2,925ms | 86.6s | 23회 `goto`/`reload` + `320/360px` 반복 |
| 16 | `e2e/win-canvas.spec.ts` | 19 | 45.9s (1.1%) | 2,414ms | 87.0s | 24회 `goto`/`reload` + 다창 드래그 |
| 17 | `e2e/drawing-tools-all.spec.ts` | 13 | 45.7s (1.1%) | 3,519ms | 78.3s | `SLICES` 5개 × 각 최대 4~5회 내비게이션 |
| 18 | `e2e/indicator-add.spec.ts` | 22 | 45.1s (1.0%) | 2,048ms | 67.9s | 지표 추가·설정 왕복 |
| 19 | `e2e/watchlist-groups.spec.ts` | 28 | 44.0s (1.0%) | 1,572ms | 58.6s | 그룹 CRUD·드래그 |
| 20 | `e2e/direct-unknown.spec.ts` | 10 | 43.9s (1.0%) | 4,386ms | 61.1s | `launchOptions` 10개 워커 재생성 + `3s` `fixedWait` |
| 21 | `e2e/chart-period-settings.spec.ts` | 11 | 42.5s (1.0%) | 3,862ms | 61.5s | 다중 차트 설정 전파·되돌리기 |
| 22 | `e2e/screener-height.spec.ts` | 15 | 42.3s (1.0%) | 2,823ms | 75.1s | 7개 해상도 `surfaces` 매트릭스 |
| 23 | `e2e/legend-tiers.spec.ts` | 16 | 42.1s (1.0%) | 2,629ms | 53.6s | 범례 계층·레이아웃 측정 |
| 24 | `e2e/design-gallery.spec.ts` | 40 | 40.1s (0.9%) | 1,003ms | 68.3s | 4테마×2밀도×5시나리오 무조건 `screenshot()` |
| 25 | `e2e/chart-readability.spec.ts` | 7 | 39.8s (0.9%) | 5,690ms | 50.8s | 4차트 × 3해상도 + `rAF` 240프레임 + DOM 폴링 |

### 1.4 `describe`별 합계 상위 15개
`e2e-dbu4fkhb`(`w=4`)의 명명된 `describe`(최상위 `(top-level)` 제외) 및 `e2e-btef3xjs`(`w=6`) 기준:

| 순위 | `spec › describe` | 시험 수 | `w=4` 합계 | `w=6` 합계 |
|---:|---|---:|---:|---:|
| 1 | `e2e/direct-full.spec.ts › tikk-gw 없음` | 9 | 55.7s | 미포함 (신규) |
| 2 | `e2e/direct-full.spec.ts › tikk-gw 있음` | 9 | 55.3s | 미포함 (신규) |
| 3 | `e2e/market-page.spec.ts › 시장 종합 레이아웃` | 22~23 | 27.1s | 28.4s |
| 4 | `e2e/etf-page.spec.ts › 1440×900` | 25 | 21.7s | 25.9s |
| 5 | `e2e/watchlist-multicol.spec.ts › 관심종목 다열 흐름` | 11~12 | 17.3s | 17.8s |
| 6 | `e2e/design-gallery.spec.ts › 휴대폰` | 8 | 16.2s | 17.0s |
| 7 | `e2e/venue-global.spec.ts › 데스크톱` | 12 | 15.5s | 16.5s |
| 8 | `e2e/setup-wizard.spec.ts › 셋업 알림과 선택 대기의 경계` | 6 | 15.1s | 15.2s |
| 9 | `e2e/control-density-phone.spec.ts › 390×844 폰 셸` | 10 | 15.0s | 12.1s |
| 10 | `e2e/market-page.spec.ts › 1440×900 격자` | 14 | 14.7s | 15.5s |
| 11 | `e2e/account-login.spec.ts › 1440×900` | 17 | 14.1s | 17.9s |
| 12 | `e2e/legend-panels.spec.ts › 범례 패널 회귀` | 6 | 12.4s | 13.0s |
| 13 | `e2e/phone-sheet.spec.ts › 휴대폰 세로 시트와 키보드` | 5 | 12.0s | 11.8s |
| 14 | `e2e/book-replay-order.spec.ts › 호가 복기 주문 추가` | 8 | 10.9s | 12.9s |
| 15 | `e2e/setup-wizard.spec.ts › 1440×900` | 11 | 10.1s | 11.1s |

### 1.5 가장 느린 시험 30개
`e2e-dbu4fkhb`(`w=4`, 2,523건) 실측 기준 1~30위와 정상 통과(`e2e-btef3xjs`) 최장 순위 특이사항을 함께 적는다.

| 순위 | 시간 (`w=4`) | 상태 | 위치 및 제목 |
|---:|---:|---|---|
| 1 | 90.39s | `timedOut` | `e2e/drawing-panes.spec.ts:472` › RSI를 MACD 패널에 합치면 같은 pane에서 각 축으로 투영되고… |
| 2 | 90.13s | `timedOut` | `e2e/heatmap-atlas.spec.ts:61` › 통합 지도는 테마 머리와 접힌 칸으로 확대하고… (`bvasr9mim`도 90.0s 실패) |
| 3 | 33.55s | `passed` | `e2e/direct-full.spec.ts:135` › `tikk-gw 없음` › 주문은 의도 감사, 합성 증권사 주문, 결과 감사 순으로… |
| 4 | 33.51s | `passed` | `e2e/direct-full.spec.ts:135` › `tikk-gw 있음` › 주문은 의도 감사, 합성 증권사 주문, 결과 감사 순으로… |
| 5 | 16.84s | `failed` | `e2e/drawing-ux-upgrade.spec.ts:97` › 멀티 선택 배지·개체 트리 Ctrl 다중 선택… |
| 6 | 16.52s | `failed` | `e2e/drawing-panes.spec.ts:542` › RSI가 없는 다른 칸에서는 RSI 드로잉이 없는 패널 그룹에만… |
| 7 | 15.24s | `failed` | `e2e/density.spec.ts:277` › 저장소를 쓸 수 없어도 촘촘 28px로 그리고… |
| 8 | 11.50s | `passed` | `e2e/watchlists.spec.ts:122` › 휴대폰에서 목록이 20개여도 옮기기·복사 메뉴의 모든 대상을 누를 수 있다 (`w=6`: 12.12s) |
| 9 | 9.12s | `passed` | `e2e/search.spec.ts:9` › 초성으로 찾은 종목을 열고 과거로 끌면 과거 봉이 앞에 붙는다 (`w=6`: 9.47s) |
| 10 | 9.07s | `passed` | `e2e/direct-ux.spec.ts:147` › 가벼운 모드를 켜면 직결 구독이 풀리고 허브를 쓰며… |
| 11 | 9.04s | `passed` | `e2e/win-layouts.spec.ts:66` › 새 이름 저장 전 원본에도 편집을 저장하고… |
| 12 | 8.81s | `passed` | `e2e/legend-source.spec.ts:85` › all legend owners bound native main and shifted future fields… |
| 13 | 8.78s | `passed` | `e2e/win-manage.spec.ts:396` › 저장하지 못한 레이아웃 사본으로 다시 열어도… (`6s` `fixedWait` 포함) |
| 14 | 8.37s | `passed` | `e2e/sentence-conditions.spec.ts:51` › 모든 조건 종류의 문장 숫자 편집을 저장하고 마지막 줄까지 지운다 (`w=12`: 30.44s) |
| 15 | 8.25s | `passed` | `e2e/shared-overlays.spec.ts:7` › 공통 메뉴는 잘리지 않고 선택·키보드·포커스와 마지막 분봉 복원을 지원한다 (`w=12`: 25.90s) |
| 16 | 8.05s | `passed` | `e2e/screener.spec.ts:62` › 업데이트 상태와 조건식 결과를 표시하고… (`w=6`: 9.84s) |
| 17 | 7.89s | `passed` | `e2e/watchlists.spec.ts:39` › 목록 셋, 목록마다의 순서, 고른 열이 새로고침 뒤에도 그대로다 |
| 18 | 7.78s | `passed` | `e2e/chart-readability.spec.ts:320` › full pinned rail restores its capacity and saved state after a short resize |
| 19 | 7.74s | `passed` | `e2e/drawing-tools-all.spec.ts:130` › 모든 도구 대표 1~5번째: 도구 막대에서 골라 놓고… |
| 20 | 7.45s | `passed` | `e2e/win-manage.spec.ts:348` › 서버가 이미 아는 차트 창의 드로잉을…: 탭을 고른 뒤 잠그기 (`6s` `fixedWait` 포함) |
| 21 | 7.36s | `passed` | `e2e/win-journey.spec.ts:120` › 하루의 창 편집을 캔버스와 이름 저장·다시 열기·새로고침으로 이어간다 |
| 22 | 7.17s | `passed` | `e2e/win-manage.spec.ts:348` › 서버가 이미 아는 차트 창의 드로잉을…: 새 드로잉 (`6s` `fixedWait` 포함) |
| 23 | 6.97s | `passed` | `e2e/indicators.spec.ts:342` › 범례 설정 패널에서 테마 색을 고르면 토큰을… |
| 24 | 6.86s | `passed` | `e2e/chart-period-settings.spec.ts:299` › 우측 패널 지표 탭의 같은 주기에 모두 적용은… |
| 25 | 6.83s | `passed` | `e2e/screener.spec.ts:543` › 좁은 휴대폰 360px › 편집 대화상자는 모든 종류와 판정에서… |
| 26 | 6.75s | `passed` | `e2e/win-order-panels.spec.ts:1773` › 고른 계좌가 없어지면 시세 키 계좌로 돌아가고… |
| 27 | 6.73s | `passed` | `e2e/gateway-orders.spec.ts:57` › 계좌 알림이 오면 폴링을 기다리지 않고 미체결을 다시 읽는다 |
| 28 | 6.72s | `passed` | `e2e/win-crosshair.spec.ts:184` › 레이아웃 메뉴에서 십자선 연동이 제거되고… |
| 29 | 6.70s | `passed` | `e2e/screener.spec.ts:543` › 좁은 휴대폰 320px › 편집 대화상자는 모든 종류와 판정에서… |
| 30 | 6.69s | `passed` | `e2e/win-book.spec.ts:952` › 끊김을 들은 창이 소켓을 다시 이었을 때 세션이 살아 있으면 끊김이 풀린다 |

참고로 `e2e-k2ixic5a`(`w=12`)에서는 `similar-select.spec.ts:88`이 90.11s 타임아웃(`w=3` 재실행 `e2e-3ywuogyn`에서는 통과), `mw-render.spec.ts:131`이 18.46s(`bvasr9mim`에서는 8.60s), `snapshot.spec.ts` 데스크톱 4건이 각 15.9~16.3s를 기록했다.

---

## 2. 원인 분류

### 2.1 고정 대기 (`waitForTimeout` · `fixedWait` · `sleep` · `rAF`)
전체 시험 시간(약 4,000~4,300s) 대비 비중은 약 **1%(~43~50s)** 로 주병목은 아니지만, 불필요한 실대기가 존재한다.
- **`fixedWait` 25곳 (총 42,650ms)**:
  - `win-manage.spec.ts:364,415`: 각 `6,000ms` × 3건 = **18,000ms** (같은 파일 `L334,L380`은 이미 `page.clock.install`을 사용함에도 이 3건은 실제 대기).
  - `setup-wizard.spec.ts:18`(`L427,450,464,495`, 총 `5,500ms`) · `account-login.spec.ts:11`(`L154,231`, 총 `3,000ms`) · `chart-settings.spec.ts:631`(`1,000ms`) · `win-ranking.spec.ts:317,345`(`600ms`): 이미 `page.clock.install()`과 `page.clock.runFor(ms)`로 가상 시간을 넘긴 뒤에도 같은 시간만큼 `fixedWait`를 한 번 더 실행해 순수 낭비가 발생한다(합계 **10,100ms**).
  - 그 외 `direct-unknown.spec.ts:175`(3s), `win-brokers-edges.spec.ts:81`(2.5s), `sunset.spec.ts:34,45`(2.5s), `direct-full.spec.ts:228`(1.5s×2), `journal-page.spec.ts:978`(1s) 등.
- **`waitForTimeout` 2곳 (`rules-baseline.json` 잔여)**: `pending-frame-series.spec.ts:67`(200ms), `setup-wizard.spec.ts:514`(1,000ms).
- **`rAF` 바쁜 대기**: `chart-readability.spec.ts:370-382`가 `4` 높이 × `60` `rAF` = 240프레임(~4s+)을 돈다.

### 2.2 시험마다 반복되는 무거운 준비
2,525건 모두가 독립 `BrowserContext`를 열고 앱을 초기화하므로 작은 부트 비용이 2,525배 증폭된다.
1. **초기 번들 75~90+회 `context.route("**/*")` IPC 왕복**:
   - `web/src/features/workspace/contents.tsx:1-45`(창 19종 정적 import)와 `web/src/features/page-rail/PageStage.tsx:3-12`(페이지 6종 정적 import) 때문에 빌드된 `index.html`에 **62개 `<link rel="modulepreload">` JS 청크 + 6개 CSS**가 박힌다.
   - `web/src/styles/index.css:2`의 Pretendard dynamic-subset CSS가 **92개 `@font-face` 규칙**을 선언한다.
   - `web/e2e/fixtures/scenario.ts:288-296`이 `context.route("**/*", ...)`로 정적 파일까지 전부 Node IPC로 가로채 `route.continue()`를 호출한다(페이지 진입 1회당 ~75~90회 IPC).
2. **3단 직렬 HTTP 부트 워터폴**:
   - `web/src/main.tsx:39`가 `await serverModeProbe`(`/api/server-mode`)로 React 마운트를 막고, `web/src/persist/start.ts:46`이 `/api/account`를 기다린 뒤, `web/src/persist/restore.ts:123,132`가 `uiState`/`watchlists`와 `openLayout`을 순차 호출한다.
3. **`indicators_bg.wasm` 무조건 컴파일·기동**:
   - 기본 레이아웃에 지표가 비어 있어도(`scenario.ts:74`) `ChartController` -> `IndicatorLayer` -> `openIndicatorPort`(`web/src/chart/indicators/client.ts:51-54,72-74`)가 즉시 Web Worker를 띄우고 `indicators_bg.wasm`(135KiB)을 초기화한다(`web/src/chart/indicators/worker.ts:9`).
4. **전 시험 Playwright Trace 기록 (`web/playwright.config.ts:18`)**:
   - `trace: "retain-on-failure"`가 통과한 2,520건에 대해서도 매 액션마다 DOM 스냅샷·네트워크·스크린샷을 기록한 뒤 폐기한다.
5. **직결·금고 픽스처의 `openssl` 동기 서브프로세스 (`direct-app.ts`, `synthetic.ts`)**:
   - `direct-app.ts:355-372`의 자동 픽스처(`owners`, `audits`)와 `kiwoom`이 매 시험마다 `SyntheticKiwoom.start`(`synthetic.ts:143`)와 `OrderAuditDesk.startServer`(`direct-app.ts:142-155`)에서 `execFileSync("openssl", ...)`을 2번 동기 실행해 임시 인증서를 새로 만든다. `SyntheticGateway.serveVault`(`vault.ts:119`)는 요청마다 디스크 `readFile`을 수행한다.
6. **큰 픽스처 복제와 분봉 캐시 미스**:
   - `scenario.ts:57,144`가 매 응답마다 `structuredClone`을 호출하고, `financial-data.ts`(208KB) 등이 공유된다. `web/dev/fakeMarket.ts:226`의 `cache`는 `clockStart`가 시험마다 다르면 미스가 나 5년치 일봉·분봉을 새로 계산한다.

### 2.3 화면 크기·테마·밀도 매트릭스 및 반복 루프
정적 `test` 선언 `2,279`건이 최상위/`describe` 루프 94개에 의해 **`+237`건** 불어난다(`2,516`건 이상).
- **뷰포트 매트릭스 (`+89`건 추가, 약 139건)**:
  - 동일 상태 기계·페이로드 중복: `setup-wizard.spec.ts:66-332` (11건 × 2해상도 = 22건), `financials.spec.ts:60-218` (2건 × 2), `quarter-year.spec.ts:59-112` (2×2 = 4건), `chart-display.spec.ts:104-194` (3해상도).
  - 과도한 다중 `goto`/세분화 폭: `page-frame.spec.ts:103-118` (4폭 × 2슬라이스 × 3페이지 = **24회 `page.goto`**), `screener-height.spec.ts:85-194` (7해상도), `screener-current.spec.ts:150-165` (5폭), `topbar-replay.spec.ts:480,728` (5폭 + 4폭), `watchlist-actions.spec.ts:309` (4높이 × 2).
- **테마·밀도·스크린샷 전용 (`+59`건 추가)**:
  - `design-gallery.spec.ts:56-120`: `4` 테마 × `2` 밀도 × `5` 시나리오 = **40건** (`VALLY_E2E_SCREENSHOTS` 가드 없이 매번 `screenshot()` 실행, 검증 단언 거의 없음).
  - `design-language.spec.ts:50` (12건), `theme.spec.ts:126` (6건), `accumulate-page.spec.ts:482` (4건), `win-order-panels.spec.ts:427` (3밀도×3폭).
- **단일 시험 내부 대량 루프**: `win-order-panels.spec.ts:467` (480→280px 2px 간격 **101회** 리사이즈), `system-settings.spec.ts:153` (**26회** 리사이즈), `volume-overlay.spec.ts:123` (42회 키 입력), `backtest-page.spec.ts:1163` (30회 `j` 입력).
- **내비게이션 과다**: 전체 1,385회 `.goto()` + 217회 `.reload()`. `drawing-tools-all.spec.ts:130` 슬라이스당 4~5회, `market-page.spec.ts:965` 5회, `shared-overlays.spec.ts:7` 5회.

### 2.4 사실상 겹치는 시험
- `drawing-tools-all.spec.ts:130` (44도구 21대표 배치·새로고침·모바일) vs `drawing-tools-tier12.spec.ts:11` (영구 8종 배치·새로고침) vs 개별 도구군 `drawing-tools-{fib,line,measure,note,shape}.spec.ts`.
- `win-brokers-compact.spec.ts:192,213` vs `win-brokers-top10.spec.ts:174,208,252` (둘 다 5×2 격자·넘침·막대/복합/숫자·480px 검증).
- `density.spec.ts:217,237` vs `control-density.spec.ts:376-479`, `window-density.spec.ts:611` vs `control-density-phone.spec.ts:168` (`44px` 폰 설정 탭 터치 대상 동일 검증).
- `design-gallery.spec.ts` vs `design-language.spec.ts` / `theme.spec.ts`.
- `direct-full.spec.ts:82,287` (`suite(true)` / `suite(false)`): 주문 테스트 2~3건 외 시세·IP·다중탭·문구 테스트까지 `tikk-gw 있음/없음`으로 18건 전부 2배 실행.

### 2.5 재시도(`retries`)와 흔들리는 시험
- `web/playwright.config.ts:9`에 `retries: 0`이 고정돼 재시도 자체가 쓰는 시간은 **0ms**다.
- 그러나 실제 전체 실행마다 흔들리는 시험·타임아웃이 발생한다. 실패/타임아웃 시 해당 워커가 폐기되고 새 브라우저 워커가 재기동되며 실패 trace 저장 비용까지 붙는다.
  - `e2e/heatmap-atlas.spec.ts:61`: `e2e-dbu4fkhb`(`w=4`, 90.1s)와 `bvasr9mim`(`w=2`, 90.0s)에서 연속 타임아웃.
  - `e2e/drawing-panes.spec.ts:472,542` & `drawing-ux-upgrade.spec.ts:97`: `e2e-dbu4fkhb`·`e2e-o1w3dglv`에서 반복 실패(90.4s 타임아웃).
  - `e2e/pro-windows-suite.spec.ts:139`: `e2e-foehhq58`, `e2e-lqzhjl88`, `e2e-9hw7q12y`에서 반복 실패.
  - `w=12` 부하 유발 실패(`e2e-k2ixic5a`): `similar-select.spec.ts:88`(90.1s 타임아웃), `win-layouts.spec.ts:356`(21.2s), `tape-matrix.spec.ts:35`(15.3s) — `w=3` 재실행(`e2e-3ywuogyn`)에서 모두 통과.

### 2.6 워커 수 · `launchOptions` 워커 폭증 · Sharding
1. **`scripts/web.py:23,137`의 `DEFAULT_E2E_WORKERS = 2`**: `playwright.config.ts:24`는 `workers: 12`지만 `web.py`가 CLI 기본값 `--workers=2`를 주입해 32코어 장비를 2코어 수준으로 제한한다(도움말 `web.py:406`도 옛 상한 `6` 표기가 남아 있음).
2. **`BROKER_BROWSER_ARGS` 11개 파일의 워커 폭증 (`direct-*.spec.ts`, `vault-engine*.spec.ts`, `order-lock`, `portfolio`, `sunset`)**:
   - 이 11개 파일이 `test.use({ launchOptions: { chromiumSandbox: true, args: BROKER_BROWSER_ARGS } })`를 각자 선언해 기본 워커 풀과 다른 worker hash를 만든다.
   - 그 결과 단 **74건(전체의 2.9%)** 을 돌리는데 `w=4`에서 **34개 워커**, `w=12`에서 **67개 워커**가 1~2건마다 새로 뜨고 죽었다(`e2e-k2ixic5a`에서 74건에 366.7s, 건당 평균 4.96s 소모).
3. **Sharding 미구성**: Playwright `--shard=i/N`과 `blob` 리포터 병합 경로가 없어 대역폭·워커를 여러 실행기나 코어 그룹으로 나누는 선택지가 없다.

---

## 3. 개선안 순위 (효과 · 위험 · 작업량)

효과(줄어드는 분)는 **현행 기본 실행(`w=2`, ~32.5분)** 기준과 **워커 6 상향(`w=6`, ~11.3분)** 기준을 분리해 산출했다.

| 순위 | 개선안 | 효과 (줄어드는 분) | 위험 (회귀 누락) | 작업량 | 근거 (파일 · 줄 · 측정) |
|---:|---|---|---|---|---|
| **1** | **기본 워커 `2 → 6` 상향** (`web.py` `DEFAULT_E2E_WORKERS = 6`, `w=12` 대신 `w=6` 권장) | **-20 ~ -21분** (`32.5분 → 11.3분`) | 낮음 (`w=6` 무실패 실측 2건; `w=12`의 `+86%` 경합 회피) | 극소 (상수 1줄 + 문서) | `scripts/web.py:23,137`, `docs/web-checks.md:44`, `e2e-btef3xjs`(11.25m, 0실패) |
| **2** | **`BROKER_BROWSER_ARGS` 11개 파일을 별도 Playwright `project`로 분리 + TLS 인증서 1회 공유** | **-0.4 ~ -0.6분** (`w=6` 기준, 67회 냉기동·148회 `openssl` 제거; `w=12`에선 -1.5분+) | 낮음 (동일 브라우저 인자·동일 검증, 인증서 생성만 공유) | 작음 (`playwright.config.ts`, `direct-app.ts`, `synthetic.ts`) | `e2e-k2ixic5a` 74건=67워커 366.7s, `synthetic.ts:143`, `direct-app.ts:142` |
| **3** | **Playwright `trace` 기본 `off` / `on-first-retry` 전환 + `route("**/*")` 범위 축소** | **-1.5 ~ -2.5분** (`w=6` 기준 2,525건 × ~250~400ms 단축 추정) | 낮음 (실패 재현은 `--trace=on` 또는 `on-first-retry`로 확보; 외부 차단도 regex route로 유지) | 작음 (`playwright.config.ts:18`, `scenario.ts:288`) | `playwright.config.ts:18`, `scenario.ts:288-296` (페이지당 75~90회 `route.continue()` IPC) |
| **4** | **앱 부트 경량화: `indicators-wasm` 지연 기동 + `PageStage`/`WINDOW_CONTENT` `React.lazy` 분할** | **-1.5 ~ -2.5분** (`w=6` 기준, 62청크 프리로드·매 테스트 WASM 컴파일 제거) | 중간 (실제 앱 동적 import 경계·번들 청크 로딩 검증 필요) | 중간 (`contents.tsx`, `PageStage.tsx`, `indicators/client.ts`) | `contents.tsx:1-45`, `PageStage.tsx:3-12`, `client.ts:53`, `worker.ts:9` |
| **5** | **매트릭스·스크린샷 전용·중복 시험 정리** (`design-gallery` 40건 가드, `page-frame` 24 `goto` 통합, `setup-wizard`·`screener-*`·`direct-full`·101단계 루프 축소) | **-1.2 ~ -2.0분** (`w=6` 기준 약 150~250건/다중 `goto` 축소) | 중간 (축소한 뷰포트/테마 경계에서 CSS 회귀 시 놓칠 수 있음 -> 브레이크포인트 2~3개만 유지로 완화) | 중간 (`design-gallery.spec.ts` 외 ~12개 spec) | `design-gallery.spec.ts:56-120`, `page-frame.spec.ts:103`, `setup-wizard.spec.ts:66`, `win-order-panels.spec.ts:467` |
| **6** | **배포/PR 실행 2단 분리 + Playwright `--shard` 지원** (PR: 영향 spec + 핵심 묶음, 배포 전: 전체 또는 2-shard) | PR **~1~1.5분**, 배포 전 2-shard **~3~4분** | 중간 (PR 단계에서 미선택 spec 회귀 가능 -> 배포 전 전체 실행으로 보완) | 작음~중간 (`scripts/web.py`, `docs/web-checks.md`) | `docs/web-checks.md:41-58`, `chute.toml:9-12` |
| **7** | **고정 대기·이중 대기·`rAF` 폴링 정리** (`passTime` 중복 `fixedWait` 제거, `win-manage` 6s×3 `page.clock` 전환, `chart-readability` `intervals: [50]`·프레임 축소) | **-0.15 ~ -0.25분** (`w=6` 기준 ~45~60s 합계 단축) | 낮음 (`page.clock`과 상태 폴링으로 동일 불변식 검증) | 작음 (`win-manage`, `setup-wizard`, `account-login`, `chart-readability`) | `setup-wizard.spec.ts:18`, `win-manage.spec.ts:364,415`, `chart-readability.spec.ts:49,370` |
| **8** | **준비 단계·WASM 캐시·해시 중복 제거** (`verify_ui` 2중 해싱 제거, UI 미변경 시 `dist` 재사용, WASM 크레이트별 `wasm_key` 분리) | **-0.1 ~ -1.0분** (UI 무변경 시 -4s, 부분 WASM 수정 시 -18s, `compile.lock` 분리 시 최대 -56s) | 낮음 (증거 `manifest.json`의 source/hash 검증 불변식은 유지) | 작음~중간 (`scripts/web.py`, `scripts/evidence.py`) | `web.py:204,265,355,393`, `evidence.py:166,253`, `bvasr9mim` `wasm` 84.1s |
| **9** | **흔들리는 시험 안정화** (`heatmap-atlas.spec.ts:61`, `drawing-panes.spec.ts:472`, `pro-windows-suite.spec.ts:139`) | **-0.3 ~ -0.5분** (90s 타임아웃·워커 재기동 제거) | 낮음 (실제 버그/레이스 수정이라 신뢰도 상승) | 중간 (개별 원인 디버깅 필요) | `e2e-dbu4fkhb`, `bvasr9mim:1351`, `e2e-foehhq58` |

### 결합 시 예상 총 소요 시간 (`Q1~Q4` A안 기준)
1. **워커만 `6`으로 조정 (1순위)**: ~32.5분 → **~11.3분**
2. **워커 `6` + 테스트 인프라(`2, 3, 7, 8, 9`) 적용**: **~7.5~8.5분**
3. **여기에 앱 부트 경량화(`4`) + 매트릭스 정리(`5`)까지 적용**: **~5.0~6.5분** (2,525건 기준 1회 전체 실행)
4. **2-shard 병렬(가능한 경우)**: **~3분대**
