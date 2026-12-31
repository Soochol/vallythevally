# 등락 이유는 그날 열려 있는 기록을 차트 뱃지로 보이고 지난 날은 종목별 요약으로 답한다

수집기 `MoveReasonsJob`(`crates/collector/src/shared/move_reasons/`)은 거래일 09:00부터 20:00까지 1분마다 등락 이유를 `move-reasons/YYYYMMDD.jsonl`에 쌓는다. 이 기록을 며칠 모은 뒤에 화면을 정하는 대신, 바로 PC 차트에 보이고 장중에 화면을 보며 규칙의 맞음과 늦음을 확인한다.

## 정한 것

- **뱃지 경로는 한 종목의 그날 열린 이유만 답한다.** `GET /api/symbols/{code}/move-reason`(`crates/server/src/move_reasons.rs`)은 서버 시계의 오늘 기록 파일을 처음부터 다시 읽어 `reason_opened` 뒤 `reason_closed`가 오지 않은 이유만 `MoveReasons`(`crates/browser-contract/src/move_reasons.rs`)로 낸다. 오늘 파일이 없으면 빈 답이다. 정문(`CollectedReads`, `crates/server/src/shared_reads.rs`)과 로컬 서버(`crates/server/src/http.rs`)가 같은 경로를 건다. 웹은 `front_door("shared_news")`로 보낸다(`web/src/api/directMarketRoute.ts`).
- **기록 형식은 `shared-data`가 가진다.** 수집기와 서버가 같은 타입으로 읽고 쓰도록 `MoveReasonEvent`와 `events_path`·`read_events`를 `crates/shared-data/src/move_reasons.rs`에 둔다.
- **파일이 바뀔 때만 다시 읽는다.** 서버는 마지막으로 읽은 파일의 경로와 크기·수정 시각·inode(`shared_data::file_stamp`)가 같으면 이전 결과를 쓴다. 수집기는 1분에 한 번 줄을 더하므로 많은 사용자가 차트를 열어도 파일 읽기는 분당 한 번 남짓이다.
- **카드는 기사 본문이 아니라 기록에 있는 것만 보인다.** 뉴스 이유는 뽑은 이유 문구, 언론사, 기사 시각, 기사 제목을 보이고 기사 식별자와 본문은 내지 않는다. 테마 이유는 테마 이름과 출처, 함께 움직인 종목 수, 테마 평균, 같은 방향으로 크게 움직인 종목을 보인다.
- **정규장 뒤에 체결이 없는 종목은 판단에서 뺀다.** 정규장 마감 1분 뒤부터는 마감 뒤 체결이 최근 30분 안에 없는 종목을 멈춘 것으로 본다. 멈춘 종목은 이유를 새로 붙이지도 떼지도 않고, 테마 집계와 뉴스 조회 대상에도 넣지 않는다(`SessionQuotes::split`, `crates/collector/src/shared/move_reasons/model.rs`). 이미 붙은 이유는 그대로 보이되 `trading_paused`와 `trading_resumed`를 남겨 마지막 체결(마감 뒤 체결이 없으면 정규장 마감)부터 다시 체결될 때까지를 유지 시간에서 뺀다. NXT 거래 여부로 가르지 않는 것은 NXT에서 거래되지 않는 종목도 KRX 시간외에 체결되기 때문이다.
- **하루치는 종목별 이력 파일에 한 줄로 요약한다.** 20:00 기록 뒤에 그날 원본을 종목마다 `move-reason-history/<종목코드>.jsonl`의 한 줄로 줄인다(`crates/collector/src/shared/move_reasons/history.rs`). 같은 기사와 같은 테마는 하나로 합쳐 처음 붙은 시각과 유지 시간의 합을 남기고, 방향마다 최대 등락률을 남긴다. 원본은 3% 미만의 등락률을 이유가 붙은 동안에만 남기므로, 하루 내내 3%에 닿지 않은 종목의 최대 등락률은 이유가 붙은 동안의 값이다. 대표 이유는 뉴스가 먼저이고 뉴스가 없으면 가장 오래 유지된 테마다. 요약을 마친 날은 `summarized-days.json`에 적고, 빠진 날이 있으면 다음 거래일 09:00 전에 채운다. 원본은 지우지 않으므로 `collector move-reasons-summarize`로 언제든 다시 만들 수 있다.
- **이력 경로는 그 종목 파일 하나만 읽는다.** `GET /api/symbols/{code}/move-reasons/history`(`crates/server/src/move_reasons/history.rs`)는 오늘보다 앞선 날을 최근 날짜부터 답한다. 읽기 조건은 뱃지 경로와 같다.
- **온전하지 않은 문구는 이력을 답할 때 기사 제목으로 바꾼다.** "등 희토류株"처럼 잘린 문구를 저장할 때 고치지 않고 답할 때 가려, 판정 규칙을 고치면 이미 저장한 날에도 적용된다. 인포스탁 글은 제목이 "오전 특징 종목"처럼 종목과 상관없어 문구를 그대로 둔다.
- **뉴스 이유는 직전 거래일 정규장 마감 뒤에 나온 기사만 쓴다.** 종목별 뉴스 목록에는 몇 주 전 기사도 섞여 오고, 그 기사가 이유로 붙으면 그 종목의 새 기사를 더 찾지 않는다. 마감 시각은 거래일 달력에서 얻으므로 연휴 뒤에도 연휴 동안의 기사를 쓴다(`previous_market_close`, `crates/collector/src/shared/move_reasons/mod.rs`).
- **까닭이 남지 않는 제목은 이유로 쓰지 않는다.** "장중 2%대 강세"처럼 움직임만 말하는 제목은 버리고, 까닭이 앞 절에 있으면 그 절을 쓴다. "대상"처럼 일상어와 같은 종목명은 종목을 늘어놓은 자리이거나 종목코드가 붙었을 때만 종목으로 본다(`crates/collector/src/shared/move_reasons/rules.rs`, `text.rs`).
- **이유가 열린 날보다 앞선 날의 기사에는 날짜를, 테마 글에서 온 이유에는 테마 이름을 붙인다.** 카드는 `12/21 17:20`처럼 보이고, 문구는 카드와 홈 목록에서 `오세훈 테마 · …`처럼 시작한다(`web/src/features/move-reason/moveReasonModel.ts`).
- **웹은 장중 1분마다 다시 묻는다.** `moveReasonQuery`(`web/src/session/moveReasons.ts`)는 `refetchWhileMarketOpen`으로 장중에만 1분마다 다시 받는다. 등락 이유는 보통주만 기록하므로 뱃지도 보통주 차트에만 붙인다(`web/src/features/grid/ChartCell.tsx`).
- **뱃지와 카드는 차트가 보는 날의 이유를 보인다.** 과거 날짜로 옮긴 차트는 이력에 남은 그날 이유를 보인다(`web/src/features/move-reason/useShownReasons.ts`). 하루에 오름과 내림이 모두 있으면 최대 등락률의 크기가 더 큰 쪽을 보이고, 같으면 오름이다(`dominantMove`, `web/src/features/move-reason/moveReasonModel.ts`).
- **뱃지는 이름이 하나이고 이유가 없어도 남는다.** 이름은 "왜 움직였지?"이고 방향은 색으로 알리며, 보는 날의 이유가 없으면 회색이다(`web/src/features/move-reason/MoveReasonBadge.tsx`). 이유가 없는 날에도 지난 이유를 여는 자리가 같고, 이유가 붙거나 떨어져도 옆의 가격이 밀리지 않는다. 카드는 그날 줄을 "없음"으로 비우고 지난 날짜만 보여, 지난 이유를 오늘 이유로 읽지 않게 한다. 회색 뱃지는 지난 이유가 있는지 알리지 않는다. 알리려면 차트를 열 때마다 이력을 물어야 한다.
- **지난 이유는 이유 카드에서 이어 본다.** 카드는 보는 날의 이유 아래에 지난 날 목록을 두고 30일치씩 이어 받는다. 날짜를 누르면 차트가 그날로 간다(`web/src/features/move-reason/MoveReasonCardPopover.tsx`, `MoveReasonHistoryList.tsx`).
- **시장 화면의 "오늘의 테마"는 이유를 제목으로 쓴다.** 보여 줄 날의 주도섹터가 있으면 히트맵과 같은 문장이 제목이고, 없으면 같은 기사나 같은 이유로 오른 종목을 하나로 묶어 그 이유를 제목으로 쓴다. 내린 테마에는 같은 쪽으로 움직인 종목의 이유 가운데 거래대금이 가장 많이 모인 것을 쓴다(`buildThemeAgenda`, `web/src/features/home/themeStories.ts`). 테마 이유는 "오늘의 테마" 자체와 같은 말이고 공시는 한 회사의 일이라 제목으로 쓰지 않는다. `GET /api/move-reasons`에 `kind=news&day=latest`로 물어, 휴장일과 다음 거래일 08:00 전에는 마지막 거래일의 기록을 받는다(`shown_trading_day`, `crates/server/src/calendar.rs`). 기사에서 온 문구는 화면에서 끊긴 낱말과 "강세" 같은 끝말을 다듬는다(`tidyReason`, `web/src/features/home/reasonText.ts`).

## 받아들인 위험

- **뱃지는 기록 작업이 켜져 있어야 이유를 보인다.** `move_reasons` 작업이 수집기 공용 배정(`collector-shared.json`)에 없으면 기록 파일이 없어 뱃지가 늘 회색이다.
- **새 기록 이벤트를 모르는 실행 파일은 그날 원본을 읽지 못한다.** `read_events`는 모르는 이벤트가 있으면 파일 전체를 실패로 본다. 서버만 옛 버전으로 되돌리면 그날의 뱃지 경로가 오류를 낸다.
- **저녁에는 거래되는 종목의 테마 이유가 떨어질 수 있다.** 체결되는 종목만 집계하므로, 같은 테마에서 함께 체결되는 종목이 모자라면 가격이 그대로여도 테마 이유가 끝나고 뱃지가 회색이 된다. 멈춘 종목의 이유는 그대로 남는다.
- **테마 카드의 숫자는 이유가 열린 때의 값이다.** 기록은 이유가 처음 열린 분의 테마 집계만 남기므로, 카드의 종목 수와 평균은 그 시각 값이고 지금 값이 아니다. 카드에 `HH:MM부터`를 붙여 기준 시각을 보인다.

## 고려한 대안

- **5거래일 관찰 뒤 공개.** 기록을 모아 보고서로만 보면 화면에서 이유가 언제 붙고 언제 떨어지는지 체감하기 어렵다. 장중에 바로 보면서 규칙을 고치는 쪽을 골랐다.
- **수집기가 종목별 현재 이유 파일을 따로 쓰기.** 쓰는 쪽과 읽는 쪽이 같은 사건 기록을 다시 접으면 되므로 파일을 하나 더 두지 않았다.
- **이력을 조회할 때 날짜별 원본을 읽기.** 원본은 하루 수 MB이고 대부분이 분마다 남기는 등락률이라, 한 종목의 30일을 답하려면 100MB가 넘는 파일을 읽어야 한다.
- **요약한 날을 종목 파일에서 알아내기.** 이유가 하나도 없던 날은 어느 파일에도 줄이 없어 빠진 날과 구별되지 않고, 매번 원본을 다시 읽게 된다.
