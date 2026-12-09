# 부하 실패 기록

부하 때만 실패하고 혼자 다시 돌리면 통과한 e2e를 모은다. 새로 나오면 아래 표에 한 줄을 더하고 모아서 고친다. 고치는 방법은 [e2e 시험 작성 기준](../../docs/e2e-tests.md)을 따른다. 시험을 끄거나 시간 제한만 늘리는 것은 고침이 아니다.

`spec:줄`은 실패한 실행 시점의 줄이다. 아직 고치지 않은 줄은 `원인`을 "미확인", `고친 PR`을 "-"로 둔다.

| spec:줄 | 날짜 | 증상 | 원인 | 고친 PR |
|---|---|---|---|---|
| `admission-recovery.spec.ts:60` | 2026-12-09 | `data-bar-count`가 15초 안에 0에서 안 바뀜 | 앱 부팅(청크 로드와 순차 API) 전체를 15초 단언 하나가 기다림 | PR_NUMBER |
| `axis-additions.spec.ts:84,93,109,132,140,155` | 2026-12-09 | 첫 화면 `aria-busy="true"` 15초 초과 | 위와 같은 부팅 대기 | PR_NUMBER |
| `axis-additions.spec.ts:253` | 2026-12-09 | 시험 90초 초과 | 한 시험이 축 전환 3회와 화면 이동 6회를 돌았음 | PR_NUMBER |
| `axis-additions.spec.ts:291,314` | 2026-12-09 | `toPass` 3초 초과 | 눈금 다시 그리기에 3초 제한 | PR_NUMBER |
| `backtest-page.spec.ts:241,256` | 2026-12-09 | KPI·서식 맞추기 단추를 15초 안에 못 찾음 | 부팅 대기 | PR_NUMBER |
| `chart-period-settings.spec.ts:58,149,278,300,509,778` | 2026-12-09 | 시험 90초 초과 | 한 시험에 여러 동작과 새로고침이 몰림 | PR_NUMBER |
| `chart-period-settings.spec.ts:876` | 2026-12-09 | 첫 화면 `aria-busy="true"` 15초 초과 | 부팅 대기 | PR_NUMBER |
| `chart-pro-indicators-suite.spec.ts:151` | 2026-12-09 | 차트 칸을 15초 안에 못 찾음 | 부팅 대기 | PR_NUMBER |
| `chart-readability.spec.ts:157` | 2026-12-09 | 거래소 선택 클릭 10초 초과 | spec의 `actionTimeout: 10_000` | PR_NUMBER |
| `chart-readability.spec.ts:221` | 2026-12-09 | 차트 칸을 15초 안에 못 찾음 | 부팅 대기 | PR_NUMBER |
| `direct-wizard.spec.ts:94` | 2026-12-09 | "저장됨 · v1" 15초 초과(내내 "미사용") | 부하가 아니라 유실 클릭. 보안 칸 iframe이 다시 보인 직후의 클릭이 폼에 닿지 않음. 부하 없이 30회 중 2회 재현 | PR_NUMBER |
