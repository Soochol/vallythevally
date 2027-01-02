# 알림은 화면에 띄우지 않고 되돌리기는 Ctrl+Z로 한다

> 지표를 넣은 일, 복사본을 만든 일, 불러오기 목록에서 내 지표를 지운 일은 [ADR 0150](0150-indicators-are-added-in-one-window-set-on-the-legend-and-coded-beside-the-chart.md)에 따라 그 창과 판 안에 보인다. 사용법 도움말은 [ADR 0157](0157-usage-tips-appear-once-the-user-has-taken-the-long-way.md)에 따라 화면에 띄운다. 레이아웃을 서버에 저장하거나 서버에서 불러온 결과는 [ADR 0119](0119-layouts-are-saved-manually-with-per-layout-browser-drafts.md)에 따라 누른 자리나 차트 단추 옆에 취소 단추와 함께 잠깐 보인다. 차트에서 고른 날짜로 가지 못한 이유는 그 차트 안에 6초 동안 보인다(`web/src/features/jump/JumpFailureDrop.tsx`). 차트가 움직이지 않아 이유를 알 다른 길이 없기 때문이다. 옮긴 결과는 차트에서 보이므로 띄우지 않는다.

화면 아래 가운데에 쌓이던 알림 토스트를 띄우지 않는다. 되돌리기·이동 버튼이 붙은 것도 모두 해당한다. 작업 화면을 가리는 팝오버 없이 쓰기 위해서다.

## 정한 것

- **알림은 보이지 않는 안내로만 남는다.** 호출하는 쪽은 그대로 `showToast`를 쓴다. `web/src/features/toast/Toast.tsx`는 문구를 화면 밖(`sr-only`)의 `status`·`alert` 줄로만 둔다. 알림은 종류와 상관없이 `TOAST_MS`(6초)가 지나면 사라진다(`web/src/stores/selection.ts`).
- **되돌리기는 Ctrl+Z(⌘Z)다.** 알림에 붙은 되돌리기는 그 알림이 남아 있는 동안 Ctrl+Z로 실행한다(`runLatestToastUndo`). 지금 쓸 수 있는 것 중 가장 최근 것부터 하나씩 실행한다. 이 키는 window의 capture 단계에서 먼저 받으므로 차트 칸·드로잉·배치의 Ctrl+Z보다 앞선다. 히트맵 페이지의 자체 되돌리기도 알림의 되돌리기를 먼저 쓴다(`web/src/features/heatmap-page/useHeatmapInlineEdit.ts`). 입력칸에 초점이 있으면 입력칸의 글자 되돌리기에 맡긴다.
- **알림의 다른 버튼은 없다.** 분봉 이어 받기 한도를 넘으면 최신 봉을 보이고 한도 초과만 알린다.
- **되돌리기는 실행할 때 다른 곳의 변경을 확인한다.** 관심종목 되돌리기는 실행할 때 최신 목록을 받아 보고, 그 사이 다른 곳에서 바뀌었으면 되돌리지 않는다.

## 받아들인 위험

- 넣기·빼기·저장 실패 같은 결과를 알림으로는 볼 수 없다. 저장 상태 표시와 셸 경고는 그대로 보인다.
- 키보드가 없는 휴대폰에서는 알림의 되돌리기를 쓸 수 없다.
- 알림이 남아 있는 6초 안에 다른 되돌릴 수 있는 동작을 하면, Ctrl+Z가 그 동작보다 알림의 되돌리기를 먼저 실행한다.
