# 관심종목 창의 배치와 열 수는 창별 레이아웃 상태로 저장한다

관심종목 창을 다열로 확장하면 같은 관심종목 목록이라도 넓은 창은 4열, 좁은 창은 1열처럼 창마다 다르게 볼 수 있어야 한다. 배치와 열 수를 전역 `UiState`가 아니라 창별 레이아웃 상태(`WindowContent::Watchlist.view`)에 저장하고, 표시 컬럼 선택은 기존 전역 선호로 남기며, 다열 실시간 구독(lease)은 보이는 줄만 잡기로 정했다.

## 정한 것

- **창별 레이아웃 상태로 저장한다.** `WindowContent::Watchlist`에 선택 필드 `view: Option<WatchView>`를 둔다. `WatchView`는 `arrange`(`"flow" | "board"`)와 `columns`(`1 | 2 | 3 | 4 | "auto"`)로 구성한다. SQLite `layout_windows` 테이블에 `watch_view TEXT CHECK (watch_view IS NULL OR (kind = 'watchlist' AND json_valid(watch_view)))` 열을 추가한다(`0040_watchlist_window_view.sql`). 1차 구현은 흐름(`flow`) 배치만 제공하되 `board`를 스키마에 미리 열어 두어 후속 그룹 보드 확장이 계약과 마이그레이션을 다시 바꾸지 않게 한다.
- **기본값은 저장하지 않는다.** 거래원 창의 `view`·`cards` 선례를 따라 기본값 `{ arrange: "flow", columns: 1 }`은 JSON 직렬화에서 생략하고 DB에 `NULL`로 정규화한다. 클라이언트 스토어(`setWindowWatchView`)와 레이아웃 복원(`restoreWindow`)도 같은 규칙으로 기본값을 생략한다.
- **표시 컬럼은 전역 선호로 남긴다.** 어떤 시세 컬럼을 켤지(`UiPrefs.watchColumns`)는 앱 전체 공통 설정으로 유지한다. 열이 좁아지면 각 창의 열 폭 기준으로 `fitColumnsAt`이 우선순위 뒤쪽 컬럼부터 숨긴다.
- **구버전 왕복 호환을 위해 알 수 없는 필드를 거절하지 않는다.** `WindowContent::Watchlist`와 `WatchView`에 `deny_unknown_fields`를 추가하지 않는다. 옛 서버나 옛 데스크톱 개인 엔진과 레이아웃이 왕복하면 `view` 설정만 유실되고 요청은 오류 없이 통과한다.
- **다열 실시간 구독은 보이는 줄만 잡는다.** 키움 실시간 200자리와 한투 40자리는 앱 전체의 차트·호가·체결·관심종목이 함께 쓰는 공유 예산이다. 다열에서 렌더 여유 줄(overscan)까지 lease에 넣으면 관심종목 한 창이 실시간 자리 대부분을 차지하므로, 렌더 여유 줄과 실시간 lease 범위를 분리해 화면에 보이는 줄만 구독한다.

## 따져 본 다른 길

| 길 | 버린 까닭 |
|---|---|
| `UiState`에 창 id별 맵(`watchViews`)으로 저장한다 | 서버 마이그레이션은 없지만 레이아웃 복제·내보내기·셋업 공유에 따라가지 않고, 창을 닫을 때 남은 항목을 따로 정리해야 한다 |
| 표시 컬럼(`watchColumns`)까지 창별로 옮긴다 | 열 폭에 따른 자동 축약으로 좁은 열 문제가 이미 풀린다. 창마다 컬럼을 따로 두면 창을 늘릴 때마다 같은 컬럼을 반복 설정해야 한다 |
| 5열 이상을 허용하거나 `arrange` 없이 열 수만 둔다 | 5열 이상은 열당 종목 이름과 현재가만 남아 가독성 이득이 작다. `arrange`를 함께 두면 후속 그룹 보드 추가 때 스키마 변경을 피한다 |
| `deny_unknown_fields`로 구버전 왕복을 차단한다 | 레이아웃 저장 자체가 막혀 다른 창 변경까지 잃는다. 배치 설정만 기본 1열로 돌아가는 편이 안전하다 |
