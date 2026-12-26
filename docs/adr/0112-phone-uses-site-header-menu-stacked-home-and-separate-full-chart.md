# 휴대폰은 한 줄 머리글, 아래쪽 ☰ 메뉴 판, 화면별 하단 메뉴, 통합 종목 화면을 쓴다

> **일부 대체됨:** `☰` 메뉴 판, 화면별 하단 메뉴(종목 화면은 남는다), 시장 하단 메뉴는 [ADR 0151](0151-phone-moves-with-five-fixed-bottom-tabs-and-a-view-name-row.md)의 하단 고정 다섯 칸과 위 이름 줄로 대체되었다.

[ADR 0081](0081-phone-shell-separates-from-desktop-workspace-and-discovers-screens-by-convention.md)은 휴대폰 셸에 화면 이동용 하단 탭 4개(홈·관심·탐색·내 것)와 단일 종목 허브 구조를 두었다. 이후 사이트 머리와 전체 화면 메뉴, 분리된 전체 차트로 옮겼으나, 사이트 머리 아래에 화면 제목 줄이 한 번 더 쌓이고, 화면 위쪽의 보기 탭과 전체 차트 전환 단추가 세로 공간을 나눴으며, 메뉴 단추가 화면 위쪽에 모여 한 손으로 누르기 어려웠다. 휴대폰 웹의 이동 구조를 한 줄 머리글, 아래쪽 ☰ 메뉴 판, 화면별 하단 메뉴, 통합 종목 화면으로 정리한다.

## 결정

- **모든 사이트 화면은 한 줄 48px 머리글(`PhoneShellHeader`)을 쓴다.** `PhoneShellHeader`(`web/src/features/phone-shell/PhoneShellHeader.tsx`)는 왼쪽 위 `☰` 메뉴 단추, 제목(시장은 **tikk** 로고, 관심종목은 목록 고르기 단추, 종목은 종목 고르기 자리, 그 밖의 화면은 메뉴 이름과 같은 한 줄 제목), 선택적 상태 표시, 오른쪽 끝 화면 동작과 알림·돋보기(`🔍`) 검색 단추를 한 줄에 둔다. 머리글에서 아바타 단추와 종목 화면 뒤로 단추를 빼고, 본문 안의 중복 제목을 없앤다.
- **☰ 단추는 아래쪽 묶음 메뉴 판(`PhoneMenuSheet`)을 연다.** `PhoneMenuSheet`(`web/src/features/phone-shell/PhoneMenuSheet.tsx`)는 화면 아래쪽에 붙어 열리는 대화상자다. 항목은 `web/src/features/phone-shell/menuModel.ts` 한 표에서 관리하며 `내 화면`(마지막 본 `종목` 띠 + 시장·관심종목·매매 복기), `시장 자료`(히트맵·순위·시장 수급·ETF·스크리너), `그 밖`(커뮤니티·백테스트·계정 · 설정, 공개 모드 운영자에게만 `운영`) 세 묶음의 3열 타일과 아래 `다크 테마` 스위치로 구성한다. 지금 열려 있는 화면은 `--accent-soft` 면과 글자 굵기 600으로 나타낸다.
- **화면 안 보기 전환은 화면별 하단 메뉴(`PhoneBottomBar`)로 내린다.** `PhoneBottomBar`(`web/src/features/phone-shell/PhoneBottomBar.tsx`)는 2~5칸을 받는 화면별 하단 탭 줄이다. 하단 메뉴는 현재 화면 안의 보기만 바꾸고 다른 화면으로 이동하지 않는다. 맨 왼쪽 칸이 기본이며, 화면 위쪽에 있던 구획 탭을 대체한다. 고른 칸은 `--raised` 면과 글자 굵기 600으로 표시하고 밑줄이나 왼쪽 띠를 쓰지 않는다. 화면을 떠났다가 돌아오면 마지막에 보던 칸을 복원하되, 관심종목의 `편집` 탭은 이탈 시 `목록`으로 돌아간다.
  - 종목 화면(`web/src/features/phone-stock/`): 4칸(`차트`·`호가`·`수급`·`정보`)
  - 관심종목 화면(`web/src/features/phone-watch/`): 4칸(`목록`·`표`·`지도`·`편집`)
  - 순위 화면(`web/src/features/phone-rank/`): 5칸(`거래대금`·`상승`·`하락`·`고래`·`프로그램`)
- **시장은 홈과 시장 종합을 하단 메뉴 네 칸으로 잇는다.** `PhoneMarketBar`(`web/src/features/phone-shell/PhoneMarketBar.tsx`)는 `오늘`·`수급`·`업종 · 테마`·`등락 · 공시`다. `오늘`은 홈(`/?screen=home`)이고 나머지 세 칸은 `/market`의 보기다. 칸을 바꾸면 주소를 바꾸되 방문 기록은 쌓지 않아, 뒤로 가면 시장에 들어오기 전 화면으로 간다. ☰ 메뉴의 `시장`과 로고는 늘 `오늘`을 연다. 메뉴에 이름이 비슷한 두 화면을 따로 두면 어디에 무엇이 있는지 알기 어렵다.
- **`오늘`은 구획을 세로로 쌓는다.** 홈(`web/src/features/phone-home/`)은 위에서 아래로 주요 지수(코스피·코스닥 나란히 배치), 내 관심(로그인 상태, 최대 5줄, 종목에서 달라진 수급 교차 신호를 보조 줄에 합쳐 표시), 선택한 지수의 오늘 흐름·주체별 순매수, 업종 지도, 순위 미리보기 순서로 구획을 쌓고, 구획마다 대응 화면으로 연결한다. 보이지 않는 구획은 실시간 구독을 끊는다.
- **종목 화면은 4칸 하단 메뉴(`차트`·`호가`·`수급`·`정보`) 하나로 통합한다.** 분리된 전체 차트 화면(`?screen=chart&code=`)과 종목 화면 아래 3단 행동 막대(`StockActionBar`)를 없애고, 종목 화면(`web/src/features/phone-stock/`)이 `PhoneBottomBar`로 차트·호가·수급·정보 네 보기를 전환한다. 옛 `?screen=chart&code=` 주소는 `web/src/features/phone-shell/routes.ts`에서 종목 화면의 `차트` 탭(`?screen=stock&code=...&section=chart`)으로 해석한다.
- **탐색 화면을 없애고 순위 화면으로 대체하며 옛 주소는 대응 화면으로 이어 준다.** `web/src/features/phone-shell/routes.ts`는 `?screen=` 주소 체계를 기본으로 쓰되, 옛 `?screen=explore`, `?tab=explore` 주소는 순위 화면(`?screen=rank`)으로, `?tab=home`, `?tab=watch`, `?tab=me`, `?symbol=`, `?screen=chart&code=` 주소는 각각 홈·관심종목·계정 · 설정·종목 화면(`차트` 탭 포함)으로 해석한다.
- **ADR 0081의 셸 분리·탐색·보기 전용·구독 중단 규칙은 유지한다.** PC 작업 영역(`stores/layout.ts`)과 분리된 폰 고유 상태(`web/src/features/phone-shell/phoneState.ts`), `import.meta.glob("../phone-*/screen.tsx")` 이름 규약 기반 화면 탐색(`web/src/features/phone-shell/registry.ts`), 휴대폰 종목 화면 보기 전용 원칙(주문 단추 없음), 비활성 화면과 숨김(`visibilitychange`) 5초 뒤 실시간 구독을 끊는 규칙(`web/src/features/phone-shell/usePhoneVisibility.ts`)은 그대로 유지한다.

## Considered Options

- **화면 이동용 고정 하단 탭 4개를 유지하기.** 메뉴와 이동 경로가 둘로 겹치고 모든 화면의 아래 56px을 고정으로 차지한다. 화면 이동은 아래쪽 `☰` 메뉴 판 하나로 모으고, 하단 공간은 각 화면의 보기 전환(`PhoneBottomBar`)에만 쓴다.
- **종목 페이지와 전체 차트 화면을 분리 유지하기.** 차트를 넓게 보려면 별도 화면으로 드나들어야 하고 아래 행동 막대와 위 구획 탭이 공간을 나눠 쓴다. 차트를 종목 화면의 기본 하단 탭으로 통합해 한 화면 안에서 바로 전환한다.
- **종목 페이지 주소를 `/symbols/:code` 경로로 옮기기.** 공유 링크는 읽기 쉬워지지만 `web/src/features/page-rail/pages.ts`와 서버 라우팅, [ADR 0033](0033-pages-live-outside-the-workspace.md)의 페이지 주소 규칙을 함께 바꿔야 한다. 기존 `?screen=stock&code=` 쿼리 주소를 유지한다.

## Consequences

- 머리글이 48px 한 줄로 줄고 본문의 중복 제목이 사라져 세로 콘텐츠 공간이 늘어난다.
- `PhoneMenuSheet`가 아래쪽 묶음 타일과 마지막 본 `종목` 띠를 제공해 한 손으로 화면을 바꾸고 직전 종목으로 돌아가기 쉬워진다.
- `PhoneBottomBar`는 화면 안 보기만 바꾸므로 `☰` 메뉴와 역할이 겹치지 않고, 위쪽 보기 탭이 아래로 내려와 전체 점유 높이는 크게 늘지 않는다.
- 기존 `?tab=`·`?screen=explore`·`?symbol=`·`?screen=chart&code=` 북마크와 링크는 깨지지 않고 대응 화면으로 열린다.

## 대체한 것

- [ADR 0081](0081-phone-shell-separates-from-desktop-workspace-and-discovers-screens-by-convention.md)의 화면 이동용 하단 탭 4개(`PhoneBottomNav`)와 단일 종목 허브 이동 구조 결정을 한 줄 머리글(`PhoneShellHeader`), 아래쪽 묶음 메뉴 판(`PhoneMenuSheet`), 화면별 보기 전환 하단 메뉴(`PhoneBottomBar`), 5칸 통합 종목 화면으로 대체한다. PC 작업 영역과의 상태 분리(`phoneState.ts`), `import.meta.glob("../phone-*/screen.tsx")` 이름 규약 탐색, 휴대폰 종목 화면 보기 전용 원칙, `usePhoneVisibility` 숨김·비활성 구독 중단 규칙은 그대로 유지한다.
