# 화면 척도

`web/`의 모양은 아래 값과 부품으로만 만든다. 값은 [`web/src/styles/tokens.css`](../../web/src/styles/tokens.css)에 있다. 테마는 다크·화이트 두 개다.

## 쓸 수 있는 값

| 항목 | 토큰 | 값과 쓰임 |
| --- | --- | --- |
| 면 3단 | `--surface` `--raised` `--overlay` | 창 · 올린 면(버튼·고른 조각) · 뜨는 면. 차트 바탕 `--chart-bg`는 창 면과 같은 값이고, 창 면은 바탕 `--bg`보다 1.02~1.03:1만큼만 밝다([ADR 0089](../adr/0089-windows-share-one-surface-slightly-lighter-than-the-workspace.md)). |
| 선 3단 | `--line-subtle` `--line` `--line-strong` | 창 가장자리·열 머리 밑줄·표 묶음 경계(가로 격자 `--grid-h` 농도) · 입력과 뜨는 면 가장자리 · 고른 고리. 간격이나 굵기로 나뉘는 곳에는 선을 두지 않는다. |
| 글자색 3단 | `--text` `--text-2` `--text-3` | 제목·값 · 본문·보조 값 · 이름표·단위. 강조는 `--accent`(잉크). |
| 비활성 글자색 | `--text-off` | 누를 수 없는 조작부. 투명도로 흐리지 않는다. 읽어야 하는 잠긴 입력 묶음은 `--text-3`. |
| 뜻 색 | `--up` `--down` `--success` `--warning` `--danger` | 등락 방향과 상태에만. |
| 간격 | `--s0`~`--s6` | 2 · 4 · 8 · 12 · 16 · 24 · 32px |
| 조작부 높이 | `--ctl-s` `--ctl-m` `--ctl-l` | 24 · 28 · 36px, 터치 `--touch-min` 44px. 밀도는 목록 줄 높이를 바꾸고 조작부 높이는 바꾸지 않는다. 메뉴 줄 `--menu-row`는 조작 밀도를 따르며 처음 값(촘촘)에서 28px다. |
| 글자 크기 7단 | `--fs-xs` `s` `b` `m` `l` `h` `xl` | 11 이름표 · 12 보조 · 13 본문 · 14 강조 값 · 17 제목 · 20 큰 값 · 28 쪽 대표 값. 목록 줄은 `--fs-row` 계열. |
| 굵기 | 400 · 500 · 600 | 본문 · 값 · 제목과 고른 것과 현재가 |
| 반경 | `--r-s` `--r-m` `--r-l` | 4 조작부 · 6 뜨는 면 · 8 창. 알약(`--r-round`)은 칩·스위치와 종목 글자 원(`.symbol-mark`)만. |
| 그림자·고리 | `--shadow-s` `--shadow` `--ring-line` `--ring-strong` `--ring-focus` | 메뉴·풍선 · 대화상자 · 안쪽 선 |
| 겹침 순서 | `--z-sticky` `--z-rail` `--z-pop` `--z-dialog` `--z-toast` | 아래에서 위 순서 |
| 전환 | `--dur` `--dur-fast` | 120ms 이하 |

## 하지 말 것

- 색을 `#`·`rgb()`·색 이름으로 직접 쓰지 않는다.
- 비활성을 `opacity`로 나타내지 않는다.
- 숫자라는 이유로 색을 칠하지 않는다. 등락 방향이 없는 값은 글자색 3단이다.
- 배경 흐림(`backdrop-filter`)을 쓰지 않는다. 뜨는 면은 불투명하다.
- `--size-*`, 원시 px 간격, 700 이상 굵기, 숫자로 적은 `z-index`를 새로 쓰지 않는다. 간격 척도 밖의 Tailwind 숫자 단계(`gap-1.5`, `p-px`)와 간격에 쓰는 사용자 속성에 담은 px도 원시 px 간격이다.
- `--text-name`, `--text-price`는 남은 별칭이다. 새로 쓰지 않는다.
- 지운 별칭(`--glass*`, `--ctrl-xs`~`--ctrl-l`, `--ctl-xs`)을 다시 만들지 않는다. 조작부 높이는 `--ctl-*`, 뜨는 면은 `--overlay`다.
- 스타일 갈래(`data-style`)를 만들지 않는다.
- 고른 상태를 밑줄이나 왼쪽 띠로 나타내지 않는다. 고른 것은 면(`--accent-soft`, `--raised`)과 굵기로 나타낸다. 활성 창도 외곽선을 바꾸지 않는다.

## 공용 부품

| 종류 | 부품 (`web/src/features/`) |
| --- | --- |
| 버튼 | `.btn` `.btn-primary` `.btn-ghost` `.btn-line` `.btn-danger` `.icon-btn` `.tb-btn` |
| 고르기 | `ui/Segmented` `ui/Tabs` `ui/Chip` `ui/Switch` `menu/Select` |
| 입력·표시 | `ui/Field` `ui/Badge` `ui/Notice` `ui/Kbd` `data-age/DataAgeNote` |
| 열 머리 | `ui/ColHead` |
| 뜨는 것 | `menu/Menu` `menu/RadioMenu` `overlay/Popover` `overlay/Tooltip` `overlay/Confirm` `dialog/DialogParts` `toast/Toast` |
| 빈 화면·불러오기·오류 | `overlay/State` |

## 감사 시험

| 시험 | 지키는 것 |
| --- | --- |
| `src/styles/scaleRules.test.ts` | 척도 밖 값이 영역별 기준 파일과 정확히 같다(늘면 회귀, 줄면 기준을 낮춘다). 기준 파일은 `src/styles/*.css`는 시트마다 `src/styles/scale-baseline/<시트 이름>.json`, `src/features/<기능>/`과 `src`의 다른 폴더는 그 폴더의 `scale-baseline.json`, `src` 바로 아래 파일은 `src/scale-baseline.json`이다. 손으로 고치지 않고 `cd web && WRITE_SCALE_BASELINE=1 pnpm exec vitest run src/styles/scaleBaseline.node.test.ts`로 다시 만든다(위반이 0이 된 영역의 파일은 지워진다) |
| `src/styles/tokens.test.ts` | 새 값, 대비 4.5:1, 색약 구분 |
| `src/styles/styleRules.test.ts` | 정의되지 않은 토큰, 밀도 표, 열 머리 모양 |
| `src/styles/selRing.test.ts` | 고른 표시에 밑줄·왼쪽 띠가 없다 |
| `src/styles/disabledStyle.test.ts` | 비활성은 투명도 대신 색 |
| `e2e/design-audit.spec.ts` | 테두리 변·조작부 높이 가짓수·등락색 글자·600 굵기의 상한 |
| `e2e/control-density.spec.ts` | 조작부 높이 고정과 밀도별 줄·여백 |
