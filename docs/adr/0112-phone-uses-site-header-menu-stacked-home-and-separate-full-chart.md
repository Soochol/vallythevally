# 휴대폰은 사이트 머리와 ☰ 메뉴, 세로 홈, 분리된 전체 차트를 쓴다

[ADR 0081](0081-phone-shell-separates-from-desktop-workspace-and-discovers-screens-by-convention.md)은 휴대폰 셸에 하단 탭 4개(홈·관심·탐색·내 것)와 단일 종목 허브 구조를 두었다. 페이지가 늘면서 탐색과 내 것 안에 화면이 흩어졌고, 데스크톱 사이트 메뉴와 목록이 따로 놀았다. 종목 허브는 차트와 구획 탭, 행동 막대를 한 화면에 담아 세로로 차트만 넓게 보기 어려웠다. 휴대폰 웹의 이동 구조를 사이트 머리, ☰ 전체 화면 메뉴, 세로 구획 홈, 종목 페이지와 분리된 전체 차트로 바꾼다.

## 결정

- **하단 탭을 없애고 모든 사이트 페이지가 한 사이트 머리를 쓴다.** `PhoneBottomNav`를 제거한다. 홈, 관심종목, 시장 종합, 히트맵, ETF, 스크리너, 수급, 매매 복기, 백테스트, 운영, **계정 · 설정**, 종목 페이지처럼 사이트 안에 놓이는 모든 화면은 `PhoneShellHeader`(`web/src/features/phone-shell/PhoneShellHeader.tsx`)의 한 가지 머리(`☰ · tikk · 🔍 · 아바타`)를 공유한다. 로고 **tikk**는 홈을 열고, 돋보기(`🔍`)는 종목 검색을 열며, 아바타는 **계정 · 설정** 화면(`web/src/features/phone-me/`)을 연다.
- **☰ 단추는 `page-rail/pages.ts` 기반 전체 화면 메뉴(`PhoneMenuSheet`)를 연다.** `PhoneMenuSheet`(`web/src/features/phone-shell/`)는 화면 전체를 덮는 메뉴 판이다. `web/src/features/page-rail/pages.ts`에서 차트·시장 종합·히트맵·ETF·매매 복기·백테스트를 읽고, 운영자 계정에만 `isPageShown` 규칙대로 운영을 더한다. 여기에 휴대폰 전용 화면인 관심종목·스크리너·수급, 다크 테마 스위치, **계정 · 설정** 항목을 함께 둔다. 지금 열려 있는 페이지와 화면 줄은 `--accent-soft` 면과 글자 굵기 600으로 구분한다.
- **홈은 구획을 세로로 쌓고 구획마다 대응 화면으로 연결한다.** 홈(`web/src/features/phone-home/`)은 위에서 아래로 내 관심(로그인 상태, 최대 5줄), 시장 요약, 주체별 순매수, 업종 지도, 내 종목에서 달라진 것, 순위 순서로 구획을 쌓는다. 하단 탭을 없앤 대신 로그인 사용자의 관심종목을 홈 맨 위에 두고, 구획마다 제목과 **모두 보기 ›** 링크가 해당 화면이나 페이지를 연다. 보이지 않는 구획은 실시간 구독을 끊는다.
- **종목 허브를 종목 페이지와 전체 차트로 나눈다.**
  - **종목 페이지**(`?screen=stock&code=`, `web/src/features/phone-stock/`)는 사이트 머리 아래에 차트, 가로 구획 탭(호가·체결·수급·정보), 아래 행동 막대(관심·복기·가격 알림선), **전체 차트** 단추를 둔다.
  - **전체 차트**(`?screen=chart&code=`)는 사이트 머리와 행동 막대 없이 차트 도구 막대(`☰ · 종목 · 주기 · 지표 · 그리기 · ✕`)와 차트만 채운다. 닫기(`✕`) 단추나 브라우저 뒤로 가기로 종목 페이지로 돌아간다. 드로잉은 왼쪽 세로 드로잉 막대를 새로 두지 않고 기존 휴대폰 그리기 단추를 그대로 쓴다.
- **옛 주소는 대응 화면으로 이어 준다.** `web/src/features/phone-shell/routes.ts`는 `?screen=` 주소 체계를 기본으로 쓰되, 옛 `?tab=home`, `?tab=watch`, `?tab=explore`, `?tab=me`와 `?symbol=` 주소도 각각 홈·관심종목·탐색·**계정 · 설정**·종목 페이지로 해석한다.
- **ADR 0081의 셸 분리·탐색·보기 전용·구독 중단 규칙은 유지한다.** PC 작업 영역(`stores/layout.ts`)과 분리된 폰 고유 상태(`web/src/features/phone-shell/phoneState.ts`), `import.meta.glob("../phone-*/screen.tsx")` 이름 규약 기반 화면 탐색(`web/src/features/phone-shell/registry.ts`), 휴대폰 종목 화면 보기 전용 원칙(주문 단추 없음), 비활성 화면과 숨김(`visibilitychange`) 5초 뒤 실시간 구독을 끊는 규칙(`web/src/features/phone-shell/usePhoneVisibility.ts`)은 그대로 유지한다.
- **커뮤니티 항목은 이 결정 범위에서 미룬다.** `☰` 메뉴의 커뮤니티, 홈의 커뮤니티 인기 구획, 종목 페이지의 커뮤니티 탭, 홈 공지 띠는 게시판·커뮤니티 작업에서 따로 다룬다.

## Considered Options

- **하단 탭 4개를 남기고 ☰ 메뉴를 함께 두기.** 관심종목과 탐색에 한 번 눌러 닿는 장점이 있지만, ☰ 메뉴와 이동 경로가 둘로 겹치고 화면 아래 56px을 늘 차지한다. 로그인 사용자의 관심종목은 홈 맨 위 구획으로 메우고 하단 탭은 없앤다.
- **종목 페이지 주소를 `/symbols/:code` 경로로 옮기기.** 공유 링크는 읽기 쉬워지지만 `web/src/features/page-rail/pages.ts`와 서버 라우팅, [ADR 0033](0033-pages-live-outside-the-workspace.md)의 페이지 주소 규칙을 함께 바꿔야 한다. 기존 `?screen=stock&code=` 쿼리 주소를 유지한다.
- **전체 차트 왼쪽에 세로 드로잉 도구 막대를 두기.** 데스크톱 차트 화면과 닮지만 240px에서 390px 사이의 휴대폰 화면 폭에서 차트 영역을 크게 가린다. 도구 막대의 기존 휴대폰 그리기 단추를 그대로 쓴다.

## Consequences

- `PhoneBottomNav`가 제거되고 모든 사이트 페이지가 `PhoneShellHeader`와 `PhoneMenuSheet`를 통해 데스크톱 `page-rail/pages.ts`와 같은 페이지 목록을 공유한다.
- 하단 탭을 한 번 눌러 열던 관심종목·스크리너·**계정 · 설정**은 홈 구획이나 `☰` 메뉴를 거쳐 두 번 눌러 닿는다. 대신 화면 세로 공간이 늘고 종목 페이지와 전체 차트가 각 목적에 맞게 나뉜다.
- 기존 `?tab=`·`?symbol=` 북마크와 링크는 깨지지 않고 새 화면으로 열린다.

## 대체한 것

- [ADR 0081](0081-phone-shell-separates-from-desktop-workspace-and-discovers-screens-by-convention.md)의 하단 탭 4개(`PhoneBottomNav`)와 단일 종목 허브 이동 구조 결정을 이 ADR의 사이트 머리, `☰` 전체 화면 메뉴(`PhoneMenuSheet`), 세로 구획 홈, 종목 페이지와 전체 차트 분리 구조로 대체한다. PC 작업 영역과의 상태 분리(`phoneState.ts`), `import.meta.glob("../phone-*/screen.tsx")` 이름 규약 탐색, 휴대폰 종목 화면 보기 전용 원칙, `usePhoneVisibility` 숨김·비활성 구독 중단 규칙은 그대로 유지한다.
