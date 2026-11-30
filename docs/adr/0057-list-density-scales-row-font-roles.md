# 목록 밀도가 행 글자 역할도 함께 정한다

[ADR 0054](0054-zoom-scales-density-spaces-and-ladder-spacing-may-follow.md)는 화면 전체 크기를 줌에, 줄 사이를 목록 밀도에 맡기며 "글자 크기는 바꾸지 않는다"고 정했다. 그러나 실제로는 10호가창·호가주문창만 밀도에 따라 `--mw-row-fs`와 `--mw-card-fs`를 바꾸고, CSS 목록 7종은 `--list-fs` 13px 고정이며, 관심종목과 스크리너 TSX는 Tailwind `text-b`·`text-xs`를 직접 써서 창마다 글자 크기가 어긋났다. 같은 기본 "촘촘"에서도 호가는 12px, 목록은 13px였고, 거래대금 같은 숫자 열도 순위·스캐너는 13px, 스크리너·관심종목은 11px였다.

이 결정은 ADR 0054의 "글자 크기는 바꾸지 않는다"를 대체한다. 화면 전체 크기는 계속 줌이 맡고, 창 머리·컬럼 머리·컨트롤은 고정 토큰을 유지한다.

## 정한 것

- **목록 밀도 7단계가 줄 높이와 행 글자 역할 셋을 함께 정한다.** 단계별 값은 `web/src/styles/tokens.css`의 `--fs-row-1…7`·`--fs-row-sub-1…7` 표 한 곳에 둔다.
  - `--fs-row` (주 글자: 종목 이름·가격·숫자 열·호가 사다리): 11·12·13·13·14·14·14px
  - `--fs-row-sub` (보조 글자: 등락률 배지·호가 정보 카드·사다리 체결 수량): 11·11·11·11·12·12·12px
  - `--fs-row-note` (구분 줄·장전 일자 행: `.tr-gap`, `.pg-gap`, `.pm-day-row`): 11px 고정
- **숫자 열은 `--fs-row`, 등락률 배지만 `--fs-row-sub`다.** 관심종목·스크리너·순위·스캐너의 숫자 열이 같은 크기로 정렬된다.
- **호가 간격도 같은 단계 표를 읽는다.** `.bk`·`.od`의 7단계 블록이 `--fs-row-1…7`과 `--fs-row-sub-1…7`을 직접 읽어 2단계(초촘촘)는 12px, 3단계(촘촘)는 13px로 목록과 맞춘다. 호가 간격을 직접 고른 창은 전역 `data-density`에 끌려가지 않는다.
- **모바일 하한을 유지한다.** 모바일 미디어쿼리(`width < 48rem` 또는 가로 좁은 거친 포인터)에서는 `--fs-row`를 14px 이상, `--fs-row-sub`를 12px로 묶고, 목록 행은 56px 하한, 호가 행은 44px(`--touch-min`)을 유지한다.
- **관심종목·스크리너 TSX도 역할 유틸리티만 쓴다.** `index.css` `@theme`에 `--text-row`·`--text-row-sub`·`--text-row-note`를 두고, 행 컴포넌트(`WatchRow.tsx`, `QuoteCells.tsx`, `listRow.tsx`, `ResultTable.tsx`)는 `text-row*`만 허용한다. 행 안 조작부 높이는 `--row-ctl-h: min(var(--ctl-xs), calc(var(--row-h) - var(--size-2)))`를 쓴다.
- **히트맵 리스트도 같은 밀도·글자 역할 토큰을 따른다.** `.hm-list-row` 높이는 `max(var(--size-22), var(--row-h-sm))`(22·22·22·24·28·30·32px, 모바일 48px 하한), `.hm-list-name`·`.hm-list-price`·`.hm-list-rate`는 `--fs-row`, `.hm-list-traded`는 `--fs-row-sub`를 쓰며 `WINDOW_ROW_SELECTORS`로 고정한다. 테마 머리·툴바·컨트롤은 고정 토큰을 유지한다.
- **정적 규칙으로 표 정합을 고정하고 `--list-fs`를 없앤다.** `styleRules.test.ts`가 `tokens.css`·`market-window.css`·`DENSITY_SCALE`의 px 일치, 모든 단계의 `주 글자 ≤ 줄 높이 × 0.8`, CSS 창 행 규칙, TSX 행 규칙, 정의되지 않은 토큰 0건을 검증한다.

## 따져 본 다른 길

| 길 | 버린 까닭 |
|---|---|
| 밀도와 별도의 "목록 글자 크기" 축을 둔다 | 조합이 49가지로 늘고 16px 줄에 14px 글자처럼 넘치는 조합이 생긴다. 줌과 겹쳐 크기 축이 셋이 된다 |
| 단계마다 `--list-fs` 단일 값만 바꾼다 | 행 안 위계(이름·가격·숫자 대 등락률 배지·구분 줄)가 사라져 창마다 예외가 다시 생긴다 |
| 숫자 열을 모두 `--fs-row-sub`로 내린다 | 순위·스캐너 숫자 열이 기본에서 13→11px로 줄어 가독성이 떨어진다 |
