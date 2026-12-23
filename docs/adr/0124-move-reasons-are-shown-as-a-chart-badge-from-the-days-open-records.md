# 등락 이유는 그날 열려 있는 기록을 차트 뱃지로 보인다

수집기 `MoveReasonsJob`(`crates/collector/src/shared/move_reasons/`)은 장중 1분마다 등락 이유를 `move-reasons/YYYYMMDD.jsonl`에 쌓는다. 이 기록을 며칠 모은 뒤에 화면을 정하는 대신, 바로 PC 차트에 보이고 장중에 화면을 보며 규칙의 맞음과 늦음을 확인한다.

## 정한 것

- **공개 경로는 한 종목의 그날 열린 이유만 답한다.** `GET /api/symbols/{code}/move-reason`(`crates/server/src/move_reasons.rs`)은 서버 시계의 오늘 기록 파일을 처음부터 다시 읽어 `reason_opened` 뒤 `reason_closed`가 오지 않은 이유만 `MoveReasons`(`crates/browser-contract/src/move_reasons.rs`)로 낸다. 오늘 파일이 없으면 빈 답이다. 정문(`CollectedReads`, `crates/server/src/shared_reads.rs`)과 로컬 서버(`crates/server/src/http.rs`)가 같은 경로를 건다. 웹은 `front_door("shared_news")`로 보낸다(`web/src/api/directMarketRoute.ts`).
- **기록 형식은 `shared-data`가 가진다.** 수집기와 서버가 같은 타입으로 읽고 쓰도록 `MoveReasonEvent`와 `events_path`·`read_events`를 `crates/shared-data/src/move_reasons.rs`에 둔다.
- **파일이 바뀔 때만 다시 읽는다.** 서버는 마지막으로 읽은 파일의 경로와 크기·수정 시각·inode(`shared_data::file_stamp`)가 같으면 이전 결과를 쓴다. 수집기는 1분에 한 번 줄을 더하므로 많은 사용자가 차트를 열어도 파일 읽기는 분당 한 번 남짓이다.
- **카드는 기사 본문이 아니라 기록에 있는 것만 보인다.** 뉴스 이유는 뽑은 이유 문구, 언론사, 기사 시각, 기사 제목을 보이고 기사 식별자와 본문은 내지 않는다. 테마 이유는 테마 이름과 출처, 함께 움직인 종목 수, 테마 평균, 같은 방향으로 크게 움직인 종목을 보인다.
- **뉴스 이유는 직전 거래일 정규장 마감 뒤에 나온 기사만 쓴다.** 종목별 뉴스 목록에는 몇 주 전 기사도 섞여 오고, 그 기사가 이유로 붙으면 그 종목의 새 기사를 더 찾지 않는다. 마감 시각은 거래일 달력에서 얻으므로 연휴 뒤에도 연휴 동안의 기사를 쓴다(`previous_market_close`, `crates/collector/src/shared/move_reasons/mod.rs`).
- **까닭이 남지 않는 제목은 이유로 쓰지 않는다.** "장중 2%대 강세"처럼 움직임만 말하는 제목은 버리고, 까닭이 앞 절에 있으면 그 절을 쓴다. "대상"처럼 일상어와 같은 종목명은 종목을 늘어놓은 자리이거나 종목코드가 붙었을 때만 종목으로 본다(`crates/collector/src/shared/move_reasons/rules.rs`, `text.rs`).
- **이유가 열린 날보다 앞선 날의 기사에는 날짜를, 테마 글에서 온 이유에는 테마 이름을 붙인다.** 카드는 `12/21 17:20`처럼 보이고, 문구는 카드와 홈 목록에서 `오세훈 테마 · …`처럼 시작한다(`web/src/features/move-reason/moveReasonModel.ts`).
- **웹은 장중 1분마다 다시 묻는다.** `moveReasonQuery`(`web/src/session/moveReasons.ts`)는 `refetchWhileMarketOpen`으로 장중에만 1분마다 다시 받는다. 지수 차트와 과거 날짜로 옮긴 차트에는 뱃지를 붙이지 않는다(`web/src/features/grid/ChartCell.tsx`).

## 받아들인 위험

- **뱃지는 기록 작업이 켜져 있어야 나온다.** `move_reasons` 작업이 수집기 공용 배정(`collector-shared.json`)에 없으면 기록 파일이 없어 뱃지도 없다.
- **테마 카드의 숫자는 이유가 열린 때의 값이다.** 기록은 이유가 처음 열린 분의 테마 집계만 남기므로, 카드의 종목 수와 평균은 그 시각 값이고 지금 값이 아니다. 카드에 `HH:MM부터`를 붙여 기준 시각을 보인다.
- **휴대폰과 홈 목록에는 아직 없다.** 휴대폰 차트는 범례 가격 줄을 숨기므로 뱃지도 보이지 않는다.

## 고려한 대안

- **5거래일 관찰 뒤 공개.** 기록을 모아 보고서로만 보면 화면에서 이유가 언제 붙고 언제 떨어지는지 체감하기 어렵다. 장중에 바로 보면서 규칙을 고치는 쪽을 골랐다.
- **수집기가 종목별 현재 이유 파일을 따로 쓰기.** 쓰는 쪽과 읽는 쪽이 같은 사건 기록을 다시 접으면 되므로 파일을 하나 더 두지 않았다.
