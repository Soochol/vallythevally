# 화면 척도

`web/`의 모양은 아래 값과 부품으로만 만든다. 값은 [`web/src/styles/tokens.css`](../../web/src/styles/tokens.css)에 있다. 테마는 다크·화이트 두 개다.

## 쓸 수 있는 값

| 항목 | 토큰 | 값과 쓰임 |
| --- | --- | --- |
| 면 3단 | `--surface` `--raised` `--overlay` | 창 · 올린 면(버튼·고른 조각) · 뜨는 면. 차트 바탕 `--chart-bg`는 창 면과 같은 값이고, 창 면은 작업 영역 바탕 `--page-bg`보다 1.04~1.06:1만큼 밝다. 창은 테두리 없이 면 대비와 8px 간격(`--island-gap: var(--s2)`, `DOCK_GAP = 8`)으로 나눈다([ADR 0089](../adr/0089-windows-share-one-surface-slightly-lighter-than-the-workspace.md)). |
| 선 3단 | `--line-subtle` `--line` `--line-strong` | 페이지의 열 머리 밑줄·표 묶음 경계(가로 격자 `--grid-h` 농도) · 입력과 뜨는 면 가장자리, 관심종목 칸 사이 · 고른 고리. 간격이나 면 대비로 나뉘는 곳과 작업 영역 창 안의 줄 사이에는 선을 두지 않는다. |
| 글자색 3단 | `--text` `--text-2` `--text-3` | `--text`(제목·값·본문 강조) · `--text-2`(본문·보조 값·축 눈금·범례·보합 값) · `--text-3`(이름표·단위·설명·열 머리). `--accent`는 면·선·초점 고리용 잉크이며 글자색으로 쓰지 않는다. |
| 페이지 바탕 | `--page-bg` `--page-well` | 차트 작업 화면과 카드 없는 페이지, 그 둘레(상단 막대·옆 막대·상태 줄)의 바탕(다크 `#0F1215`, 화이트 `#F9FAFB`). 그 위 찾기 단추의 키 모양은 `--raised`. 입력 칸처럼 파인 자리와 휴대폰의 바탕은 `--bg`다. 카드 없는 페이지에 남기는 옅은 면은 `--text` 5%를 `--page-bg`에 섞은 `--page-well`이다. |
| 비활성 글자색 | `--text-off` | 누를 수 없는 조작부. 투명도로 흐리지 않는다. 읽어야 하는 잠긴 입력 묶음은 `--text-3`. |
| 뜻 색 | `--up` `--down` `--success` `--warning` `--danger` | 등락 방향과 상태에만. 채팅에서 나를 부른 말풍선(`.ch-m[data-calls-me]`)은 내 말과 구분되게 `--overlay`에 `--warning`을 16% 섞은 면을 쓴다. |
| 캔들 색 | `--candle-up` `--candle-down` `--candle-up-dim` `--candle-down-dim` `--candle-up-vol-dim` `--candle-down-vol-dim` | 캔들과 거래량 막대. 차트 설정에서 봉 색을 고른 차트는 `withCandleColors`(`web/src/chart/theme.ts`)가 이 색들을 그 차트 안에서만 바꾼다. 두 테마 모두 `--candle-up`·`--candle-down`은 `--up`·`--down`의 별칭이다. 라이트 등락색은 글자 대비 4.5:1 대신 3:1을 지킨다([ADR 0106](../adr/0106-direction-colors-are-the-candle-colors-in-both-themes.md)). 복기 재생 시각 뒤 봉에 쓰는 `*-dim` 4개는 캔들 색을 차트 바탕 `--chart-bg`와 sRGB 비율(캔들 30%, 거래량 14%)로 섞은 불투명 단색이다. |
| 그래프 색상표 | `--ind-1`~`--ind-24` `--series-1`~`--series-10` `--cmp-1`~`--cmp-3` `--link-a`~`--link-j` `--inv-*` | `--ind-1`~`--ind-16`, `--series-1`~`--series-10`, `--cmp-1`~`--cmp-3`, `--link-a`~`--link-j`는 OKLCH 8개 색조 × 2단(채도 0.12 이하)의 기본 16색에서 나온다. `--ind-17`~`--ind-24`는 상위 8색(`--ind-1`~`--ind-8`)을 점선으로 되풀이한다. 상태색(`--success`·`--warning`·`--danger`)은 글자와 아이콘에만 쓰므로 그래프 색상표와 ΔE00 거리를 띄우지 않는다. 투자자 선(`--inv-*`)은 기본 16색 밖의 고정 3색을 다크·라이트에 공통으로 써 외국인 살구(`#EC9C79`, 44°), 기관 보라(`#8F79DD`, 292°), 개인 하늘(`#61BDD4`, 216°), 프로그램 `--text-3`을 쓴다([ADR 0120](../adr/0120-investor-line-colors-use-red-and-blue-outside-the-indicator-palette.md)). 주요 세 선은 네 가지 색각에서 서로 ΔE00 12 이상, `--up`·`--down` 모두와 ΔE00 14 이상 떨어지고(프로그램 포함 시 정상·라이트 ΔE00 12 이상, 다크 색약 ΔE00 10 이상), `--bg`·`--surface` 위 대비는 다크 3:1 이상·라이트 기관 3:1·프로그램 4.5:1·외국인/개인 1.9:1 이상을 지킨다. 타일 색(`--tile-up`·`--tile-down`)은 캔들 색조의 ±2° 안에 두고, 십자선(`--crosshair`)·데이터 위 글자(`--on-data`)·격자(`--grid`·`--grid-h`)·날짜 구분선(`--day-sep`)은 차가운 회색(OKLCH 257° ± 5°)으로 맞춘다. |
| 간격 | `--s0`~`--s6` | 2 · 4 · 8 · 12 · 16 · 24 · 32px |
| 조작부 높이 | `--ctl-s` `--ctl-m` `--ctl-l` | 24 · 28 · 36px, 터치 `--touch-min` 44px. 밀도는 목록 줄 높이를 바꾸고 조작부 높이는 바꾸지 않는다. 메뉴 줄 `--menu-row`는 조작 밀도를 따르며 처음 값(촘촘)에서 28px다. |
| 글자 크기 7단 | `--fs-xs` `s` `b` `m` `l` `h` `xl` | 12 이름표 · 13 보조 · 14 본문 · 15 강조 값 · 17 제목 · 20 큰 값 · 28 쪽 대표 값과 카드 없는 페이지의 제목. 목록 줄은 `--fs-row` 계열(최대 밀집 주·보조와 밀집 보조는 11px). 히트맵 칸의 글자는 칸 크기에 맞춰 9px까지 줄인다([`tileFit.ts`](../../web/src/lib/heat/tileFit.ts)). |
| 카드 없는 페이지 제목 | `--fs-section` `--fs-part` | 24 구획 제목 · 18 구획 안 작은 제목. [카드 없는 페이지](#카드-없는-페이지)의 제목 클래스에서만 쓴다. |
| 굵기 | 400 · 500 · 600 | 본문·이름표·열 머리·체결 시각 · 창 제목·값 · 현재가·고른 것·큰 체결량. 700은 카드 없는 페이지의 세 제목에만 쓴다. |
| 반경 | `--r-s` `--r-m` `--r-l` | 4 조작부 · 6 뜨는 면 · 8 창. 데스크톱 작업 영역의 창 안에서는 조작부 12·뜨는 면 15px이고(`calm-windows.css`), 창에서 열리는 팝오버는 바깥 21px에 조작부 14·뜨는 면 15px이다(`popover-drop.css`). 휴대폰에서는 하단 메뉴 30·올라오는 판 32·메뉴 27·카드 24·조작부 19~22px이고(`phone-drop.css`, `phone.css`), 누르는 자리는 44px를 지키고 보이는 알약만 위아래로 3px씩 줄인다. 알약(`--r-round`)은 칩·스위치, 종목 글자 원(`.symbol-mark`), 프로필 단추와 거기 붙는 급한 문제 이름(`.acct-problem`)만. |
| 그림자·고리 | `--shadow-s` `--shadow` `--shadow-window` `--shadow-drag` `--ring-line` `--ring-strong` `--ring-focus` | 메뉴·풍선 · 대화상자 · 다른 창 위에 올라간 창과 끌어낸 탭 · 끄는 창 · 안쪽 선. `--ring-focus`는 글자 입력 칸에만 쓴다. 단추·링크·창은 초점 테두리를 그리지 않고, 메뉴와 목록에서 초점이 있는 항목은 `--hover` 배경으로 보인다(우클릭 메뉴는 가리킨 줄과 같은 `--accent` 면). 나란히 놓인 창에는 그림자를 두지 않는다. 도킹에서 떼어 낸 창처럼 크기를 바꿀 수 있는 떠 있는 창은 표식을 따로 그리지 않고, 마우스가 잡을 수 있는 가장자리에 올라갔을 때와 크기를 바꾸는 동안 테두리에 `web/src/features/ui/EdgeLight.tsx`의 빛을 켠다(번짐 세기 `--edge-glow`). 터치 화면에서는 오른쪽 아래에 옅게 늘 켜 둔다. 도킹의 경계는 창 테두리 대신 경계 선에 `web/src/features/workspace/FlowingLight.tsx`의 빛을 켠다. 캔버스의 창 변과 모서리는 지나갈 때 커서만 바뀐다. 0.2초 머물거나 누르면 폭 2px, 길이 112px의 `--accent` 줄이 바뀔 창의 테두리 자리에 붙고, 양 끝은 흐려진다. 머물 때는 60%, 누르면 90%로 보인다. 그 창만 바뀌면 그 창에만 선다. 누르는 동안 바뀌지 않는 창은 `--bg` 30%로 덮고, 혼자 바뀌는 창은 5px 띄운다. 모서리에서는 같은 굵기의 줄이 바뀔 창마다 하나씩 서고, 모서리가 닿는 창은 한쪽 56px로 꺾인다(`web/src/features/workspace/EdgeBars.tsx`, `CornerBars.tsx`, `edge-bars.css`). |
| 스크롤바 | `--scrollbar-w` `--scrollbar-thumb` | 폭 4px · 막대 색. 모양은 `index.css`의 공통 규칙 하나가 모든 스크롤 영역에 준다. 터치 기기는 브라우저가 내용 위에 띄우는 막대를 그대로 쓰므로 폭이 0이다. 줄의 면이나 띠가 오른쪽 끝까지 차야 하는 목록(체결·관심종목·조건검색)은 기본 막대를 숨기고, 창에 마우스를 올리거나 스크롤할 때만 내용 위에 겹쳐 뜨는 `web/src/features/ui/OverlayScrollbar.tsx`를 쓴다. |
| 겹침 순서 | `--z-sticky` `--z-rail` `--z-float` `--z-pop` `--z-dialog` | 아래에서 위 순서 |
| 전환 | `--dur` `--dur-fast` | 120ms 이하. 휴대폰에서는 두 움직임이 예외다. 시장·순위 보기를 옆으로 넘기는 움직임과 이름 줄 글자색이 따라 바뀌는 전환은 260ms이고(`web/src/features/phone-shell/swipe.ts`, `web/src/styles/phone.css`), 종목 한 장은 380ms에 올라오고 280ms에 닫히며 덜 끌고 놓으면 220ms에 제자리로 온다(`web/src/features/phone-shell/sheetMotion.ts`). 둘 다 동작 줄이기 설정에서는 바로 바뀐다([ADR 0151](../adr/0151-phone-moves-with-five-fixed-bottom-tabs-and-a-view-name-row.md)). 데스크톱 홈에서는 더 긴 움직임을 허용한다([ADR 0123](../adr/0123-home-is-a-moving-landing-surface-with-motion-kept-inside-home.md)). 홈 첫 구획의 강은 캔버스에서 계속 흐르고, 지수를 고르면 숫자와 빛이 `--rv-pick-dur`(420ms) 동안 옮겨 가며, 둘 다 같은 설정에서 멈춘다([ADR 0127](../adr/0127-market-page-opens-with-a-money-river-and-says-each-section-in-a-sentence.md)). ETF 첫 구획의 블록은 `--eb-stack-dur`로 한 번 쌓이고 같은 설정에서 움직이지 않는다([ADR 0130](../adr/0130-etf-page-opens-with-a-block-wall-and-has-two-views-without-tabs.md)). ETF 자금 흐름의 강물은 캔버스에서 계속 흐르고, 기간·날짜·묶음을 바꾸면 물길이 520ms 동안 옮겨 가며(`MoneyRiver.tsx`), 같은 설정에서 멈춘다. ETF 첫 구획의 재생은 사용자가 누를 때만 날짜를 1.7초마다 넘긴다([ADR 0144](../adr/0144-etf-page-sizes-moves-in-won-and-labels-its-estimates.md)). 작업 화면 펼쳐 보기는 화면이 물러나고 돌아오는 데 `--dur-overview`(300ms)를 쓴다. 같은 설정에서 움직이지 않는다([ADR 0134](../adr/0134-windows-and-layouts-are-managed-in-a-workspace-overview.md)). 데스크톱 우클릭 메뉴와 창 설정 물방울은 `--dur-drop-open`(300ms)으로 커지며 열리고, 줄이 움직이는 그동안은 마우스 클릭을 받지 않으며, 고른 줄의 면은 앞 가장자리 `--dur-drop-lead`(120ms)·뒤 가장자리 `--dur-drop-trail`(340ms)로 옮겨 가며, 같은 설정에서 움직이지 않는다. 창 더하기 메뉴([`addWindow.css`](../../web/src/features/workspace/addWindow.css))에서 고른 줄은 `--dur-drop-open` 동안 새 탭 자리로 날아가고, 같은 설정에서는 날아가지 않는다. 휴대폰에서 올라오는 판과 메뉴도 `--dur-drop-open`으로 열리고, 하단 메뉴·이름 줄·고르기 묶음의 고른 면은 같은 시간으로 옮겨 가며, 같은 설정에서 움직이지 않는다. 데스크톱 옆 막대와 상단 메뉴의 아이콘은 가리킬 때 `--dur-glyph`(600ms)로 한 번 움직이고([`railGlyphs.css`](../../web/src/features/page-rail/railGlyphs.css)), 옆 막대의 고른 면은 우클릭 메뉴의 고른 줄과 같은 시간으로 옮겨 가며, 같은 설정에서 움직이지 않는다. 가격 알림이 울릴 때의 선과 상단 한 줄은 `--dur-alert-*`를 쓰고 같은 설정에서 움직이지 않는다([ADR 0140](../adr/0140-price-alerts-live-in-the-browser-and-ring-on-trades.md)). 순위 창의 줄과 순위 흐름의 이름은 순위가 바뀔 때 360ms로 새 자리에 옮겨 가고([`useRowGlide.ts`](../../web/src/features/ranking/useRowGlide.ts)), 같은 설정에서는 바로 바뀐다. 소리 설정의 파형은 미리듣기 길이만큼 채워진다. 시장 화면 왼쪽 목차([`outline.css`](../../web/src/features/market-page/outline/outline.css))의 세 줄기는 스크롤하거나 마우스를 올릴 때만 투자자 색이 켜지고 멈추면 `--mo-cool`(1200ms) 동안 회색으로 돌아간다. 같은 설정에서는 전환 없이 바뀐다. |

## 하지 말 것

- 색을 `#`·`rgb()`·색 이름으로 직접 쓰지 않는다.
- 비활성을 `opacity`로 나타내지 않는다.
- 숫자라는 이유로 색을 칠하지 않는다. 등락 방향이 없는 값은 글자색 3단이다.
- 배경 흐림(`backdrop-filter`)을 쓰지 않는다. 뜨는 면은 불투명하다. 데스크톱 메뉴(`context-menu.css`), 창 설정 물방울(`settings-drop.css`), 그 밖의 팝오버(`popover-drop.css`), 대화 상자(`dialog-drop.css`), 로그인·드로잉 스타일 막대·한 줄 도움말(`float-drop.css`), 툴팁과 코드 편집기의 자동 완성(`tooltip-drop.css`), 페이지의 떠 있는 조작 줄(`page-drop.css`), 휴대폰의 하단 메뉴·올라오는 판·메뉴(`phone-drop.css`)만 예외로 파일마다 한 번 쓴다.
- `--size-*`, 원시 px 간격, 700 이상 굵기(카드 없는 페이지의 세 제목은 700), 숫자로 적은 `z-index`를 새로 쓰지 않는다. 간격 척도 밖의 Tailwind 숫자 단계(`gap-1.5`, `p-px`)와 간격에 쓰는 사용자 속성에 담은 px도 원시 px 간격이다.
- 지운 별칭(`--glass*`, `--ctrl-xs`~`--ctrl-l`, `--ctl-xs`, `--text-name`, `--text-price`, `--flat`)을 다시 만들지 않는다. 조작부 높이는 `--ctl-*`, 뜨는 면은 `--overlay`, 보합은 `--text-2`다.
- 스크롤바 모양을 부품에서 따로 정하지 않는다. `scrollbar-width: none`으로 숨기는 것만 되고, 세로로 넘치는 목록에서 숨기면 `OverlayScrollbar`를 함께 둔다. Chrome은 `scrollbar-width`나 `scrollbar-color`가 있으면 공통 규칙(`::-webkit-scrollbar`)을 무시한다.
- 스타일 갈래(`data-style`)를 만들지 않는다. 히트맵 칸의 점무늬(`data-heat-look="led"`)만 예외다([ADR 0129](../adr/0129-heatmap-splits-themes-at-a-zero-line-and-offers-a-dot-board-look.md)).
- 고른 상태를 밑줄이나 왼쪽 띠로 나타내지 않는다. 고른 것은 면(`--accent-soft`, `--raised`)과 굵기로 나타낸다. 시장 화면의 상단 메뉴(`.site-nav-item`)와 왼쪽 목차(`.mo-item`)는 면 없이 `--text` 색과 600 굵기로만 나타낸다. 활성 창도 외곽선을 바꾸지 않는다.
- `--accent`를 글자색(`color: var(--accent)`, `text-accent`)으로 쓰지 않는다.

## 창 안 줄 순서와 높이

창 안 줄은 위에서 아래로 도구 줄 → 요약 줄 → 열 머리 → 본문 순서로 놓는다. 창 머리(`.window-head`), 요약 줄, 열 머리, 본문 첫 글자의 왼쪽 기준선은 모두 `--win-pad-x`(12px)이다. 창 머리는 연동 그룹 숫자, 종목 이름, 창 이름, 도구를 한 줄에 놓고 본문에 종목 줄을 따로 두지 않는다. 창 안의 단추·조각·카드는 면과 테두리 없이 글자색과 굵기로 나타낸다. 창 머리 단추를 가리키면 `--accent-soft` 동그라미 하나가 그 밑으로 미끄러져 온다(`web/src/features/workspace/headPlate.ts`). 차트 머리의 등락 이유 뱃지는 `--up-soft`·`--down-soft` 면을, 이유가 없으면 `--accent-soft` 면을, 연동 그룹 숫자는 가격 숫자와 구별되게 `--hover` 면을 가진다. 줄 사이 구분선을 그리지 않는다([ADR 0128](../adr/0128-window-heads-are-one-line-that-starts-with-the-symbol.md), [`window-look.css`](../../web/src/styles/window-look.css)). 좁은 창에서는 사다리 가로 여백이 `--win-pad-x` 아래로 줄어, 호가주문창은 컨테이너 폭 300px 미만([`web/src/styles/order-window.css`](../../web/src/styles/order-window.css)), 10호가창은 240px 미만([`web/src/styles/market-window.css`](../../web/src/styles/market-window.css))에서 2px를 쓴다.

| 줄 | 높이 | 부품 |
| --- | --- | --- |
| 도구 줄 | `--win-toolbar-h` 32px | `ui/WindowRows`의 `WindowToolbar`. 오른쪽 끝 묶음은 `trailing`, 글자 단추로 시작하면 `buttons`로 왼쪽 여백을 단추 안쪽 여백만큼 줄여 글자를 맞춘다 |
| 요약 줄 | `--win-summary-h` 28px | `WindowSummary`와 값 쌍 `Figure`(이름 `--text-3`, 값 `--text`, 방향이 있을 때만 `tone`) |
| 열 머리 | 22px | `ui/ColHead` |
| 글자 단추 | `--ctl-s` 24px | `TextButton`. 창 안에서는 언제나 면 없이 글자이고, 누르거나 펼친 것은 `--text` 색과 600 굵기로 나타낸다. 뜨는 틀에서는 `pressed`를 받으면 누르지 않았을 때 `--hover` 면, 눌렀을 때 `--raised` 면과 600 굵기 |
| 이름표 | `--win-tag-h` 16px | `.win-tag` |
| 카드 | 안쪽 여백은 쓰는 곳이 정한다 | `.win-card`. `--r-m` 반경, `--hover` 면 |

## 페이지 여백과 구획 면

홈, 히트맵, ETF, 매매 복기, 백테스트 다섯 페이지는 아래 틀 규칙을 따른다. 구획 면은 [카드 없는 페이지](#카드-없는-페이지)를 따른다.

- [`pageFrame.css`](../../web/src/features/pages/pageFrame.css)의 `.page-frame`과 `.page-frame[data-full-width]`는 데스크톱에서 모두 가로 안쪽 여백 `--s3`(12px)를 쓴다. `.page-stage`의 바깥 여백 `--island-gap`(8px)과 합쳐 1440×900에서 틀 안쪽 기준선은 20px이며, `.desktop-topbar` 내용 시작선과 같다. `.page-frame-status-strip`에는 아래 구분선을 두지 않는다.
- 굵기와 글자색 단은 위 표의 규칙을 따른다.

## 카드 없는 페이지

[`pages.ts`](../../web/src/features/page-rail/pages.ts)의 `CARDLESS_PAGES`에 있는 페이지는 구획을 카드 상자에 담지 않고 바탕에 바로 놓는다([ADR 0125](../adr/0125-cardless-pages-sit-on-the-page-background-with-large-titles.md)). 차트 작업 화면을 뺀 모든 페이지(홈, 시황, 캘린더, 히트맵, ETF, 게시판, 요청사항, 매매 복기, 백테스트, 운영, 종목 분석)가 켜져 있다. 데스크톱에서 이 페이지가 열리면 `App.tsx`가 `.app-shell`에 `data-cardless`를 붙이고 아래 공통 규칙이 켜진다. 휴대폰 화면에는 붙지 않는다.

| 항목 | 규칙 |
| --- | --- |
| 바탕 | 페이지와 둘레가 모두 `--page-bg`다([`pageRail.css`](../../web/src/features/page-rail/pageRail.css)). 페이지 안의 `--bg`도 이 값이고, 차트 작업 화면도 같은 값을 쓴다. 전역 `--bg`·`--surface`·`--chart-bg`는 그대로다. |
| 폭 | 본문은 1656px까지 넓어지고 가운데에 놓인다. `fullWidth` 페이지도 같다. 페이지 제목 시작선은 본문 왼쪽 선과 같다. |
| 제목 | 페이지 `.page-frame-title` 28px · 구획 `.page-section-title` 24px · 구획 안 `.page-part-title` 18px, 모두 굵기 700이다. 페이지 제목과 본문 사이는 24px이다. 구획·작은 제목 클래스는 `.page-stage` 안에서만 커진다. 매매 복기는 페이지 제목 옆에 `복기`·`수익 현황` 탭을 둔다(`PageFrame`의 `titleAside`). 운영은 제목과 같은 줄에 탭 다섯을 두고, 다섯 탭 모두 왼쪽 목록과 오른쪽 내용을 `.page-split`으로 나눈다([`SplitView.tsx`](../../web/src/features/ops/SplitView.tsx)). 휴대폰에서는 목록을 먼저 보이고 고르면 내용으로 바뀐다. 시장 첫 구획의 코스피·코스닥 지수(`.rv-market-level`)만 `river.css`의 더 큰 크기와 굵기 500을 쓰고, 고른 지수는 크기와 등락 색, 아래로 번지는 옅은 빛(`.rv-light`)으로 나타낸다. |
| 구획 | `.page-sections` 안에 `.page-section`을 쌓는다. 구획 사이는 여백 32px, 1px `--line` 가로선, 여백 24px이다. 게시판 글, 매매 복기, 백테스트 결과는 자기 간격을 쓰고, 여백은 선 위 24px, 아래 16~24px이다. 나란히 놓인 구획은 줄 위에 선 하나만 두고, 좁아져 쌓이면 구획마다 선을 둔다. |
| 목록과 내용 | 두 칸을 `.page-split`으로 묶으면 사이에 1px `--line` 세로선이 선다. 목록 폭은 `--page-split-list`, 두 칸 사이는 `--page-split-gap`이다. 한 칸으로 줄면 선이 없다. 백테스트의 전략 코드는 페이지 안의 칸이 아니라 오른쪽 코드 판에서 고친다([ADR 0150](../adr/0150-indicators-are-added-in-one-window-set-on-the-legend-and-coded-beside-the-chart.md)). |
| 상자 | 면, 안쪽 여백, 테두리를 두지 않는다. 구획 안 묶음은 32px 간격으로 나눈다. |
| 옅은 면 | 입력 칸, 안내 줄, 댓글과 요청 대화 말풍선, 매매 복기 달력의 거래 없는 날, 백테스트의 말로 고치기 칸, 히트맵 주도섹터 탭의 섹터(`.hm-lead-sector`)는 `--page-well`이다. 섹터는 소식과 종목이 어디까지 한 섹터인지 보이도록 하나씩 면에 담고, 반경은 21px(휴대폰 24px)이다. 채팅의 말풍선과 입력 칸은 뜨는 면 위에 있어 `chat.css`의 `--ch-bubble`(내 말은 `--ch-bubble-mine`)을 쓴다. `.page-split` 안에서는 `--bg`가 이 값이라 파인 면이 바탕에 묻히지 않는다. |
| 시작선 | 1440×900에서 글자와 조작부의 왼쪽 시작선은 20px 하나다. 누르는 줄은 글자를 이 선에 두고 고른 면과 올린 면만 바깥으로 8px 내민다. |

## 휴대폰 틀

- 목록은 `PhoneTable`의 한 줄 표(줄 44px, 열 머리 `--fs-xs`, 값 `--fs-m`)이고, 머리와 첫 열에 면과 선을 두지 않는다. 그래프를 두는 화면은 [ADR 0166](../adr/0166-phone-shows-tables-and-keeps-graphs-to-the-market-views.md)를 따른다.
- 머리 제목은 `--fs-h` 600, 이름 줄은 `--fs-l` 600이다. 이름 줄은 면을 두지 않고 고른 이름만 `--text`, 나머지는 `--text-3`이다.
- 하단 다섯 칸은 바탕이 `--bg`이고 위로 20px 그라데이션을 둔다. 아이콘 24px, 이름 `--fs-xs`이며 고른 칸은 `--text`와 채운 아이콘이다.
- 다섯 칸 바로 위에 붙는 입력 칸·보내기 줄·저장 띠는 `--z-chrome`으로 그라데이션 위에 두고, 관심·순위·최근 본 종목 목록은 끝에 20px를 비워 마지막 줄이 그라데이션에 가리지 않게 한다.

## 뜨는 틀과 고르기 단추

단추 이름을 알려 주는 풍선은 `title`에 글자를 넣고 `overlay/Tooltip`의 `TooltipHost`가 그린다. 풍선에는 이름만 보인다. 이름 뒤 괄호의 단축키(`keyTitle`)는 화면 읽기용 설명에 남고 풍선에서는 `titleWithoutKeys`가 뺀다. 마우스를 올렸을 때는 표시해 둔 단추에만 뜬다. 창 머리처럼 아이콘 단추가 모인 곳은 묶음에 `data-icon-tooltips`를 붙이고, 그 안에서 글자가 없는 단추에만 0.4초 뒤 단추 아래 가운데에 뜨며 옆 단추로 옮기면 바로 바뀐다. 그리기 도구처럼 왼쪽에 세로로 선 묶음은 `data-icon-tooltips="right"`로 오른쪽에 띄운다. 옆 막대처럼 세로로 선 아이콘은 단추마다 `data-hover-tooltip="icon"`을 붙여 왼쪽에 띄운다. 글자가 있는 단추에는 붙이지 않는다.

설정이 무엇을 바꾸는지는 이름 옆 정보 아이콘([`HelpTip`](../../web/src/features/ui/HelpTip.tsx))이 알린다. 마우스를 올리거나 키보드 초점이 오거나 누르면 뜨고, 누른 풍선은 다시 누르거나 바깥을 누르거나 Esc를 누를 때까지 남는다. 아이콘을 감싼 줄에 `data-help-row`를 붙이면 풍선이 그 줄의 오른쪽에 뜨고, 자리가 없으면 아이콘 아래에 뜬다. 풍선에는 첫 문장, 낱말 풀이, 덧붙임만 둔다.

툴팁은 모두 `web/src/styles/tooltip-drop.css`의 물방울 모양 하나다. 단추 이름은 `TooltipHost`, 포인터를 따라가는 값은 [`usePointerTip`](../../web/src/features/overlay/usePointerTip.tsx), 점이나 막대 옆에 붙는 값은 [`TipDrop`](../../web/src/features/overlay/TipDrop.tsx)이 그리고, 내용은 `TipTitle`·`TipRow`·`TipText`·`TipNote`로 쌓는다. ETF 강물의 툴팁([`RiverTip.tsx`](../../web/src/features/etf-page/desktop/RiverTip.tsx))만 큰 금액과 날짜 막대, 비율 띠를 함께 둔다. 한 줄은 28px 알약, 여러 줄은 반경 17px에 최대 폭 300px이고 안에 구분선을 두지 않는다. 가리킨 쪽에서 부풀어 열리고, 옆 대상으로 옮기면 닫히지 않고 미끄러져 간다. 동작 줄이기 설정에서는 움직임이 없다. 화면마다 툴팁의 면·그림자·반경을 따로 정하거나 SVG `<title>`로 브라우저 기본 풍선을 띄우지 않는다(`styleRules.ts`의 `findOwnTipViolations`).

상한이 있는 값은 `쓰는 양 / 상한`과 가는 막대로 보이고, 80%부터 수와 막대가 `--warning`이다([`limits.ts`](../../web/src/features/ops/limits.ts)의 `HOT_RATIO`).

뜨는 면 안은 `overlay/PopoverFrame`의 틀로 위에서 아래로 제목(`title`)·곁글(`aside`)·닫기 줄 → 본문 → 아래 줄(`footer`) 순서로 놓는다. 제목이 필요 없는 메뉴나 보조 판은 `head`를 생략한다. 검색이 머리인 틀(`head={{ search }}`)은 제목 자리에 `PopSearchField`를 둔다. 본문은 `PopGroup`(이름표가 붙은 묶음) 안에 `PopRow`(이름·설명 + 조작부) 또는 `PopSwitchRow`(스위치 한 줄), `PopToggles`(두 칸씩 놓인 켜고 끄는 단추)를 쌓고, 목록형은 `PopItem`을 쓴다. `Menu`·`RadioMenu`는 항상 `PopoverFrame`으로 그린다. `Popover` 예외 목록(풍선 도움말, 토스트, 대화 상자 바탕, 캡처 덮개, 휴대폰, 소개 페이지)에 이름이 없는 파일은 `PopoverFrame`을 직접 쓰거나 `PopoverFrame`을 그리는 자식에 위임해야 한다.

| 항목 | 팝오버·메뉴 | 대화 상자 |
| --- | --- | --- |
| 배경 면 | `--overlay` | `--overlay` |
| 왼쪽 시작선 | 12px(아이콘 있는 줄은 아이콘 12px, 글자 36px) | 단마다 16px(아이콘 있는 줄은 글자 40px) |
| 제목 | 14px(`--fs-b`) · 500 | 17px(`--fs-l`) · 600(대화 상자마다 하나) |
| 본문 글자 | 13px(`--fs-s`) | 14px(`--fs-b`) |
| 줄 높이 | 고르는 줄 28px(`--ctl-m`) | 시스템 설정 갈래 줄 40px |
| 묶음 이름표 | 12px(`--fs-xs`) · 500 · `--text-3` | 500 · `--text-3` |

- 뜨는 화면에는 `--fs-m`·`--fs-h` 글자와 700 굵기를 쓰지 않는다. 대화 상자의 600 굵기 글자 비율은 20% 이하다.
- 데스크톱 우클릭 메뉴에서 목록을 고르는 줄은 메뉴를 바꾸지 않고 옆에 목록을 연다. `Menu` 항목의 `submenu`에 `beside`를 받은 `Menu`를 넘긴다(`web/src/features/menu/submenu.tsx`). 관심종목 목록을 고르는 곳은 `watch/ListSubmenu`를 쓴다.
- 데스크톱의 우클릭 메뉴와 펼침 메뉴는 모두 `web/src/styles/context-menu.css`의 물방울 모양 하나다. 반경은 바깥 21px·줄 16px로 `--r-*` 단계의 예외이고, 배경은 뒤가 흐리게 비치는 `--menu-drop-bg`, 그림자는 `--shadow-context`, 줄은 34px·14px이며 묶음 사이에 `--menu-drop-edge` 1px 선을 둔다. 고른 줄에는 `--accent` 면이 미끄러져 오고, 되돌리기 어려운 동작은 가리킬 때만 `--menu-danger-bg` 면이 된다. 모든 줄에 아이콘을 두므로 줄을 더할 때 `MenuItem`의 `glyph`도 정한다. 고르면 바뀔 자리를 목록에 먼저 보일 때는 `MenuItem`의 `mark`와 `Menu`의 `onMark`를 쓴다(`watch/watchMenuPreview.ts`). 휴대폰에는 적용하지 않는다.
- 메뉴도 창 설정도 아닌 데스크톱 팝오버(`PopoverFrame`을 쓰는 것 모두)는 `web/src/styles/popover-drop.css`가 같은 배경·그림자·반경 21px·여는 움직임을 준다. 내용의 좌우 여백은 18px, `PopItem` 줄은 34px·반경 16px이고, 가리킨 줄은 `--accent-soft`, 고른 줄과 고른 조각은 `--accent` 면이다. 새 팝오버는 `Popover` 안에 `PopoverFrame`을 두면 이 모양이 된다. 툴팁은 `tooltip-drop.css`를, 대화 상자는 아래 항목을 따른다.
- 데스크톱의 대화 상자는 `DialogFrame`을 쓰면 `web/src/styles/dialog-drop.css`의 물방울 모양이 된다. 배경·그림자·반경 21px·여는 움직임은 팝오버와 같고, 화면 가운데에 열리며 뒤는 `--bg` 32%로 옅게 가린다. 머리·바닥에 선을 두지 않고 단추는 34px 알약이다. 위험한 동작은 `--menu-danger-bg`로 채운다. 찾기가 주된 창은 제목 대신 `.drop-search-head`의 찾기 칸을 맨 위에 두고 제목은 화면 낭독기에만 남긴다. 묶음이 많은 목록은 `overlay/CategoryNav`와 `useCategoryScroll`로 왼쪽 묶음·오른쪽 이어지는 목록을 만든다. 주문 확인의 보내기 단추만 매수 `--order-buy-bg`, 매도 `--order-sell-bg`를 쓰고 취소 주문은 `--accent`다. 시스템 설정과 종목 검색은 따로 모양을 갖고, 그림 크게 보기는 `plain`으로 빠진다. 휴대폰에는 이 모양을 적용하지 않는다.
- 도킹 탭과 떠 있는 창 탭의 ×는 창을 바로 닫지 않고 바로 아래에 `workspace/CloseTab`의 물방울(`features/workspace/closeTab.css`)을 맺는다. 물방울에는 `--menu-danger-bg` 단추 하나만 두고, 그 단추를 눌러야 닫힌다. 탭 우클릭 메뉴의 닫기는 다시 묻지 않는다. 방울이 떨어지고 터지는 움직임은 `--dur-drop-*`를 따르고 동작 줄이기 설정에서는 없다.
- 데스크톱의 로그인 팝오버, 드로잉 스타일 막대, 한 줄 도움말은 `web/src/styles/float-drop.css`가 같은 배경·그림자·반경 21px을 준다. 스타일 막대는 높이 42px에 단추 32px이고 여는 움직임이 없다. 드로잉 글자 입력은 테두리 대신 `--accent-soft` 면을 깐다. 한 줄 도움말은 최소 높이 42px에 닫기 단추 28px이고, 닫기 단추 말고는 누르기를 막지 않는다.
- 조건검색의 조건 추가와 종류 바꾸기(`screener/KindSearch`)는 480×440px 한 판이다. 왼쪽은 묶음, 오른쪽은 이어지는 목록이고, 고른 묶음은 지표 탭과 같은 `--accent` 알약이며 목록을 넘기면 따라온다. 찾는 글자에 맞는 조건이 없는 묶음은 누를 수 없다. 휴대폰은 아래에서 올라오는 목록을 그대로 쓴다.
- 호가주문 칸의 주문을 우클릭하면 `order/ChipMenu`가 칸에 붙어 한 건에 한 줄씩 열린다. 줄을 가리키면 칸이 취소한 뒤의 수량을 먼저 보인다. 호가창의 빈 곳에는 우클릭 메뉴가 없다.
- 데스크톱의 채팅 창은 `community/chat-drop.css`의 물방울 모양이다. 그림자·반경 21px·여는 움직임은 우클릭 메뉴와 같고, 말이 뒤 화면과 섞이지 않게 배경은 불투명한 `--overlay`다. 머리는 46px, 말풍선은 반경 16px에 이어서 한 말이 맞닿은 모서리만 6px, 입력 칸은 42px 알약, 보내기는 32px 동그란 단추다. 캡처할 곳을 고르는 덮개와 그림 다듬기는 `capture/capture.css`에 있고, 덮개 위 이름표와 아래 도구 줄도 같은 물방울 배경을 쓴다. 휴대폰에는 채팅 창 모양을 적용하지 않는다.
- 데스크톱의 시장·캘린더·히트맵·ETF·매매 복기·백테스트·운영 페이지와 코드 판(지표 코드·전략 코드)은 `web/src/styles/page-drop.css`가 조작부를 둥글게 한다. 적용 범위는 `[data-page-drop]`이고 페이지는 `PageFrame`의 `drop`으로 켠다. 단추·고르기 칸·칩은 28px, 탭은 34px, 입력 칸은 테두리 없는 `--accent-soft` 면이다. `--accent` 면은 고른 것과 보내거나 넣는 단추에만 쓰고, 등락색이나 경고색 글자가 있는 줄과 여러 개를 켜는 칩은 고르면 `--accent-soft` 면이다. 고른 면은 `overlay/PagePlate`의 `SlidingPlate`가 옮겨 간다. 시장 화면은 구획마다 고르기 칸이 있어 묶음 면 없이 고른 조각만 `--accent-soft` 면으로 나타낸다(`web/src/features/home/homeCalm.css`). 페이지의 주요 조작은 `pages/PageDrop`의 `PageFloat`에 넣으면 본문 아래 가운데 떠 있는 줄에 모이고, 휴대폰에서는 제자리에 남는다. 떠 있는 줄은 페이지마다 하나이고 코드 판에는 두지 않는다. 휴대폰에는 이 모양을 적용하지 않는다.
- 캘린더 페이지(`web/src/features/calendar-page/calendarPage.css`)는 일정을 종류 색의 방울로 그린다. 지름은 30·20·12px 세 단계로 중요도와 회사 크기를 나타내고, 칸에서 이웃한 방울은 SVG 필터로 맞붙는다. 고른 날은 반경 21px의 `--accent` 면이 미끄러져 가고, 그날의 방울이 560ms에 걸쳐 오른쪽 목록의 점으로 날아간다(`pourDrops.ts`). 종류를 바꾸면 420ms에 줄거나 다시 붙는다. 120ms 상한의 예외이고 동작 줄이기 설정에서는 바로 바뀐다.
- 창 설정 9종(차트 설정 탭, 호가주문, 10호가, 체결, 호가 미니 그리드, 지수 당일, 일별 투자자, 조건검색 열, 관심종목 열)은 `overlay/SettingsDrop`과 `web/src/styles/settings-drop.css`의 물방울 모양 하나다. 배경·그림자·반경·여는 움직임은 우클릭 메뉴와 같다. 폭은 412px이고 체결과 일별 투자자 340px, 지수 당일 444px, 관심종목 열 250px이다. 제목은 두지 않고(차트는 탭 머리를 둔다) `DropRow`로 왼쪽 58px 이름표와 조작부를 한 줄에 놓으며, 줄은 34px, 묶음 사이는 `DropDivider`다. 열 설정 두 개(관심종목, 조건검색)는 `nearOpener`로 여는 단추 바로 아래에 열린다. 나머지는 데스크톱에서 창 오른쪽, 자리가 없으면 왼쪽에 열려 창을 가리지 않고, 양쪽 모두 자리가 없을 때만 여는 단추 아래에 열린다. 휴대폰에서는 조작부가 44px이고 여는 단추 아래에 열린다. 차트의 지표 탭과 차트 설정 탭(`.ind-win`)은 412×560 한 판을 같이 써서 탭을 바꿔도 자리와 크기가 그대로다. 지표 탭은 왼쪽이 분류, 오른쪽이 목록이고 줄은 34px, 고른 분류는 `--accent` 알약이다. 유사 패턴 창의 찾을 모양·찾는 조건·저장한 모양도 같은 물방울이다. 조건은 이름표가 104px이고, 모양 타일은 반경 16px다. 그리기 설정(`.ui-popover[data-settings]`)은 폭 320px, 좌우 안쪽 여백 `--s4`, `--line-strong` 1px 테두리, `--shadow` 그림자, `::backdrop` `color-mix(in srgb, var(--bg) 32%, transparent)`를 쓴다. 메뉴·검색·도움말 팝오버는 투명 `::backdrop`과 `--shadow-s`를 유지한다.
- 조각 고르기(`ui/Segmented`)는 창 안과 뜨는 틀에서 `variant="plain"`이다. 창 안과 창 머리에서는 면 없이 고른 조각만 `--text` 색과 600 굵기로 나타내고, 뜨는 틀과 차트 설정 패널에서는 `--raised` 면과 600 굵기로 나타낸다. 어디서도 고리·그림자를 두지 않는다. 창 안과 창 머리에서 두 묶음이 나란히 붙으면 사이에 `--line` 색의 짧은 세로선을 둔다. 시장 창 부품(`market-window/parts`)의 `Segmented`는 항상 `plain`이다. 페이지나 대화 상자의 제목 옆에 놓는 조각 고르기는 `variant="bare"`이며, 묶음 면 없이 고른 조각만 `--accent-soft` 면과 600 굵기로 나타낸다.
- 데스크톱 종목 검색([`SearchDialog.tsx`](../../web/src/features/search/SearchDialog.tsx))은 대화 상자지만 `features/search/search-drop.css`로 우클릭 메뉴와 같은 배경·그림자·반경 21px·여는 움직임을 쓴다. 안에는 구분선을 두지 않고, 입력 칸과 고르기 칸은 40px 알약, 결과 줄은 36px·반경 16px이며 가리킨 줄은 `--accent-soft` 면이다. 뒤 바탕은 시스템 설정과 같은 옅은 가림이다.
- 종목 검색의 창 더하기 줄과 창 목록은 아이콘과 이름을 담은 알약(`--r-round`, `--hover` 면)으로 놓고, 고른 알약은 `--accent` 면과 `--accent-ink` 글자로 나타낸다([`WindowOption.tsx`](../../web/src/features/search/WindowOption.tsx)).
- 목록형 고른 줄(`PopItem` `selected`)은 `--accent-soft` 면과 600 굵기로 나타내고 확인 표시를 따로 두지 않는다. 역할은 `menuitemradio`(기본) · `radio` · `option` · `menuitem` 중에서 고른다.
- 켜고 끄는 항목이 둘 이상 이어지면 `PopToggles` 안에 `PopToggle`로 두 칸씩 놓는다. 켠 단추는 `--accent-soft` 면과 확인 표시로 나타낸다. 항목이 하나뿐이거나 설명·다른 조작이 붙은 줄은 `PopSwitchRow`다. 둘 다 역할은 `switch`다. `PopSwitchRow`는 이름표와 스위치가 같은 라벨에 묶인다. 창 설정 물방울에서는 `DropPills` 안에 `PopToggle`을 이어 놓고, 켠 알약은 `--accent-soft` 면과 `--text` 글자로 나타내며 점이나 확인 표시를 두지 않는다. 끈 알약은 가리켜도 면이 생기지 않는다. 선처럼 색·굵기가 딸린 항목은 알약 끝의 단추로 옆에 작은 물방울(`DropBud`)을 연다.
- 창 설정 물방울에서 하나를 고르는 자리는 `DropChoice`다. 고른 칸의 `--accent` 면이 미끄러져 옮겨 가고, 값을 직접 적는 칸은 그 자리에서 입력 칸으로 바뀌며 Enter로 정하고 Esc로 되돌린다. 옆 막대의 거래소는 제목과 확인 표시 없이 세 이름을 한 줄로 둔 물방울 알약이고, 고르면 면이 옮겨 간 뒤 닫힌다(`venue/VenuePicker.tsx`). 다른 팝오버의 조각 고르기는 `pop-seg-full`로 폭 전체를 쓰고, 묶음 전체를 켜고 끄는 스위치나 짧은 고르기는 `PopGroup`의 `aside`로 이름표 줄 오른쪽에 둔다.
- 창 모양을 바꾸는 설정은 판 안에 미리보기를 두지 않는다. 항목을 마우스로 가리키면 저장하지 않고 창이 먼저 그 모양으로 바뀌고, 벗어나거나 판을 닫으면 돌아온다(`stores/settingsPeek.ts`). 주문 경로·금액·계좌번호 가리기·소리와, 차트의 보는 범위나 봉 자료가 바뀌는 항목은 미리 바꾸지 않는다. 호가창(10호가·호가주문·일반주문·호가 미니 그리드) 설정은 모두 눌러야 바뀐다.
- 뜨는 화면의 단축키 표시는 `ui/Kbd` 하나로 그리고 테두리 없는 `--raised` 면을 쓴다.
- 유사 패턴 창(`web/src/features/similar/similar.css`)은 위에 겹쳐 보기, 아래에 사례 목록만 둔다. 겹쳐 보기의 높이는 창 높이가 아니라 화면 높이를 따라 110~200px이고, 기준은 `--line-strong` 회색 봉, 사례는 봉 색으로 그린다. 사례 줄은 34px이고 보고 있는 줄의 `--accent-soft` 알약이 우클릭 메뉴와 같은 시간(`--dur-drop-*`)으로 미끄러져 온다. 겹쳐 보기의 봉도 같은 시간으로 모양을 바꾸고, 동작 줄이기 설정에서는 둘 다 바로 바뀐다. 조건을 가리키면 빠질 줄만 투명도 0.28로 흐려진다.
- 데스크톱의 시스템 설정은 메뉴와 내용이 나란한 물방울 두 개다(`system-settings.css`의 `.sys-drops`). 배경·그림자·반경 21px·여는 움직임은 우클릭 메뉴와 같고, 메뉴 줄은 40px에 반경 16px, 고른 줄은 `--accent` 알약이 미끄러져 온다. 안에서는 `--r-s` 15px, `--r-m` 16px로 단추·입력 칸·줄을 둥글게 하고 키 모양만 8px을 쓴다. 하나를 고르는 자리는 `system-settings/SettingsChoice`다. 묶음 이름과 계정 머리는 휴대폰 목록에만 있고, 그 목록은 `시스템 설정` 이름표를 14px(`--fs-b`) 500 `--text-2`로 보인다. 오른쪽 갈래 제목은 17px 600이다.
- 시스템 설정과 계정 메뉴의 묶음은 상자 면과 구분선 없이 나눈다. 시스템 설정의 묶음은 `system-settings/SettingsGroup`으로 만든다. 제목(14px 600)은 왼쪽 120px 칸, 내용은 오른쪽 칸에 두고, 묶음 사이는 32px, 줄은 36px이다. 창 폭이 960px보다 좁으면 제목이 내용 위로 올라간다. 이름과 값이 짝인 줄은 `.sys-facts`로 값을 이름 옆에 둔다. 단축키 판(`hotkey-sheet.css`)도 제목은 왼쪽 칸, 키는 이름 옆에 두고, 조건 편집 창(`.sentence-part`)은 폭이 476px이라 제목 칸을 56px로 둔다. 계정 메뉴의 갈래는 아이콘·이름·단축키 한 줄이고, 색 면은 머리 아래의 지금 문제 카드(`.me-problem`)에만 둔다. 다크의 `--raised`는 `--overlay`보다 어두우므로 시스템 설정(`.sys-dialog`)과 금고 화면(`vault.css`)은 `--raised`를 `--overlay`보다 밝은 값으로 다시 정하고, 입력 칸은 `--hover` 면을 쓴다. 시세 수신 현황판은 카드 면을 지킨다.

## 목록 줄의 선

관심종목, 순위, 테마 리더보드, 고래 체결, 조건검색 목록의 선은 창 너비와 상관없이 `LIST_LINE_WIDTH`(64px, `web/src/layout/listMetrics.ts`)이고, 창이 좁을 때만 그보다 줄거나 빠진다. 가장 좁은 순위 창과 테마 창에서는 선을 남기고 종목 글자 원을 뺀다. 남는 너비는 종목명이 쓴다. 높이는 24px이고, 거래대금 막대가 함께 있는 조건검색은 32px이다.

## 공용 부품

| 종류 | 부품 (`web/src/features/`) |
| --- | --- |
| 버튼 | `.btn` `.btn-primary` `.btn-ghost` `.btn-line` `.btn-danger` `.icon-btn` `.tb-btn` |
| 고르기 | `ui/Segmented`(`default` `boxed` `plain` `bare`) `ui/Tabs` `ui/Chip` `ui/Switch` `menu/Select` |
| 창 안 줄 | `ui/WindowRows`(`WindowToolbar` `WindowSummary` `Figure` `TextButton`) `.win-card` `.win-tag` |
| 입력·표시 | `ui/Field` `ui/TextLimitCount`(한도의 90%부터 글자 수) `ui/Badge` `ui/Notice` `ui/Kbd` `data-age/DataAgeNote` |
| 열 머리 | `ui/ColHead` |
| 뜨는 틀 | `overlay/PopoverFrame` `PopSearchField` `PopGroup` `PopRow` `PopSwitchRow` `PopToggles` `PopToggle` `PopItem` |
| 뜨는 것 | `menu/Menu` `menu/RadioMenu` `overlay/Popover` `overlay/Tooltip` `overlay/Confirm` `dialog/DialogParts` |
| 빈 화면·불러오기·오류 | `overlay/State` |

## 감사 시험

| 시험 | 지키는 것 |
| --- | --- |
| `src/styles/scaleRules.test.ts` | 척도 밖 값이 영역별 기준 파일과 정확히 같다(늘면 회귀, 줄면 기준을 낮춘다). 기준 파일은 `src/styles/*.css`는 시트마다 `src/styles/scale-baseline/<시트 이름>.json`, `src/features/<기능>/`과 `src`의 다른 폴더는 그 폴더의 `scale-baseline.json`, `src` 바로 아래 파일은 `src/scale-baseline.json`이다. 손으로 고치지 않고 `cd web && WRITE_SCALE_BASELINE=1 pnpm exec vitest run src/styles/scaleBaseline.node.test.ts`로 다시 만든다(위반이 0이 된 영역의 파일은 지워진다) |
| `src/styles/tokens.test.ts` | 새 값, 대비 4.5:1, 색약 구분 |
| `src/styles/styleRules.test.ts` | 카드 없는 페이지의 세 제목 크기·굵기와 전용 글자 크기의 쓰임, 정의되지 않은 토큰, 밀도 표, 열 머리 모양, 글자 위계(창과 다섯 페이지), 뜨는 화면 `PopoverFrame`·`--overlay`·묶음 이름표 색 |
| `src/styles/selRing.test.ts` | 고른 표시에 밑줄·왼쪽 띠가 없다 |
| `src/styles/scrollbar.test.ts` | 스크롤바 모양이 `index.css` 한 곳에만 있다 |
| `src/styles/disabledStyle.test.ts` | 비활성은 투명도 대신 색 |
| `e2e/design-audit.spec.ts` | 작업 영역과 일곱 페이지 27개 탭·보기의 테두리 변·조작부 높이 가짓수·600 굵기 상한, 작업 영역 등락색 글자, 페이지 왼쪽 기준선 하나 |
| `e2e/cardless-page.spec.ts` | 카드 없는 페이지와 차트 작업 화면이 함께 쓰는 바탕과 둘레, 뼈대 화면과 홈의 바탕, 상자 없음, 제목 크기·굵기, 본문 폭, 목록과 내용 사이 세로선, 히트맵 크게 보기의 요약 줄 높이, 매매 복기와 백테스트의 옅은 면, 요청사항 두 제목의 높이 |
| `e2e/control-density.spec.ts` | 조작부 높이 고정과 밀도별 줄·여백 |
