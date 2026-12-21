# 시장 수급 일별 원장은 수집기가 5년치를 디스크에 쌓는다

시장 종합의 누적 순매수와 거래대금 추이에서 120거래일, 1년, 3년, 5년을 고를 수 있게 한다. 키움은 과거 날짜를 받아 주는 TR이 있다. 시장 전체 투자자 순매수(`ka10051`)는 하루에 한 번 불러야 하고, 프로그램 매매(`ka90010`)는 한 번에 약 100거래일, 지수 일봉(`ka20006`)은 한 번에 600거래일을 준다. 5년이면 시장마다 투자자 호출만 약 1,250건이라 화면을 열 때마다 서버가 부를 수 없다. 그래서 수집기가 과거를 한 번 되채워 디스크에 쌓고, 매일 그 전 거래일 하나만 더한다.

## 정한 것

- **[ADR 0003](0003-market-data-is-a-cache.md)의 명시적 예외**: 시장 전체 일별 수급(투자자 순매수, 프로그램 순매수, 거래대금)을 `<공용 자료>/market-flow-days/days.jsonl`에 한 줄에 한 시장·한 거래일로 남긴다. 각 줄은 `{day, market, investors?: {individual_eok, foreign_eok, institution_eok, institution_detail?: {available: ...} | "unavailable"}, program?: {arbitrage_eok, non_arbitrage_eok, total_eok}, trade_value_eok?}`이다(`crates/shared-data/src/flow_days.rs`). `institution_detail`은 키움 `ka10051` 종합 행의 기관 세부 아홉 칸(금융투자·투신·연기금등·사모펀드·보험·은행·기타금융·국가·기타법인)이 모두 읽힐 때 `available`로 저장하고, 키움이 세부를 주지 않는 날은 `"unavailable"`로 남긴다. 같은 날 줄은 빠진 부분만 채워 합치며, 이미 채운 `available` 세부는 `"unavailable"`이 덮어쓰지 않는다. 시장마다 최근 1,300거래일만 남긴다.
- **수집기 일 `market_flow_days`(16:20~20:00, 키움 키 또는 `"pool"`)**: 관측일의 첫 실행에서 `ka20006`과 `ka90010`을 전 거래일부터 과거로 걸어 거래대금과 프로그램을 채운다. 원장에 이미 있는 날에 닿았고 원장이 이미 1,300거래일을 채웠으면 멈춘다. 그 뒤 실행마다 투자자 순매수가 비었거나 `institution_detail`을 아직 확인하지 않은(기존 세부 없는 줄 포함) 날을 최근 날부터 20건씩 `ka10051`로 채운다(`crates/collector/src/shared/overview/flow_days.rs`). `"unavailable"`로 기록된 날은 다시 부르지 않는다. 실패한 날은 줄 맨 뒤로 보내 다른 날을 막지 않는다. 오늘(관측일)은 쓰지 않는다. 코스닥은 2021-12-17, 코스피는 2016-12-16보다 앞선 날을 부르지 않는다.
- **서버는 60일 카드 앞에 원장을 붙인다**: 20일·60일 카드는 `KiwoomOverview::investor_day`가 `ka10051`의 기관 세부 아홉 칸을 `MarketOverviewInvestorDay.institutionDetailEok`로 함께 싣는다(`crates/server/src/market_overview/kiwoom_overview.rs`, `cards.rs`). 60거래일보다 긴 기간(120일·1년·3년·5년)은 60일 카드(공용 자료 판 또는 서버가 직접 만든 판)를 받고, 그 첫날보다 앞선 원장 날(기관 세부 포함)을 앞에 붙여 기간 거래일 수(120, 250, 750, 1,250)만 남긴다. 최근 60일과 오늘 값은 원장을 쓰지 않는다. 원장은 `SharedData`가 파일 서명이 바뀐 때만 다시 읽는다.
- **원장이 비었을 때**: 원장이 없거나 아직 덜 찼으면 있는 날만큼만 돌려준다. 화면은 받은 날짜를 가로축에 그대로 그리고, 기관 세부 합계는 세부가 있는 날만 더해 날 수가 기간보다 적으면 `N/M일`을 함께 보인다(`web/src/features/market-page/flowFigures.ts`, `InstitutionRail.tsx`).

## 따져 본 다른 길

| 길 | 버린 까닭 |
|---|---|
| 서버가 요청마다 과거를 부른다 | 5년이면 시장마다 키움 호출 약 1,250건이라 화면이 수 분 걸리고 호출 한도를 다 쓴다 |
| 공용 자료 카드 판에 긴 기간 카드를 미리 만들어 싣는다 | 카드 판은 30초마다 다시 쓰고 서버가 통째로 읽는다. 1,250거래일 카드 여러 벌이 판을 수 MB로 키운다 |
| 시세 창고(`collector history`)의 SQLite에 표를 더한다 | 시세 창고는 종목·지수의 일봉·분봉 표이고 스키마 이전이 따른다. 시장 전체 수급 세 값은 작은 JSON Lines로 충분하고 [ADR 0073](0073-index-futures-day-ledger.md)의 선물 원장과 같은 방식으로 읽는다 |

## 결과

- 공용 자료 폴더에 `market-flow-days/days.jsonl`이 최대 2,600줄(약 900KB) 남는다.
- 일을 배정한 첫날 저녁에 5년 되채움이 끝난다(투자자 호출 약 2,500건, 30초마다 20건이면 약 1시간 남짓).
- 배정표에 `market_flow_days`가 없으면 긴 기간도 최근 60일만 보인다.
