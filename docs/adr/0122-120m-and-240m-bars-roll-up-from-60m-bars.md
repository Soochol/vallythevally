# 차트 120분·240분봉은 60분봉을 묶어 한국 시각 08시 기준으로 만든다

차트 분봉 주기에 120분(`120m`)과 240분(`240m`)을 더한다. 키움 REST 분봉 조회(`ka10080`, `ka11080`, `ka20005`)의 `tic_scope`는 1·3·5·10·15·30·45·60분만 받는다. 120이나 240을 보내면 키움 API 계약 밖의 요청이 된다.

## 정한 것

- **60분봉을 묶어 만든다.** `Period::rollup_source`(`crates/domain/src/period.rs`)가 `M120`과 `M240`의 원천 주기를 `M60`으로, `Quarter`의 원천 주기를 `Month`로 선언한다. 키움 요청 빌더 `tic_scope`(`crates/kiwoom-core/src/market/bars.rs`)와 키움 시장 공급원 `chart_page`(`crates/broker-io/src/kiwoom/market_source.rs`)는 지원하지 않는 주기를 거부해 `120`이나 `240`이 키움으로 나가지 못하게 막는다.
- **서버와 직결 엔진이 같은 묶기 규칙을 쓴다.** `BarService::fetch`(`crates/server/src/bars.rs`), 과거 날짜 이동 `older_pages`(`crates/server/src/jump_bars.rs`), 직결 엔진 `FetchState::Rollup`(`crates/direct-engine/src/engine/market_rest/bars.rs`)은 월봉을 분기봉으로 묶는 구조(ADR 0012)를 일반화해 60분봉을 `120m`·`240m`으로 묶는다. 시가는 첫 60분봉의 시가, 고가는 최고값, 저가는 최저값, 종가는 마지막 60분봉의 종가, 거래량은 합계다. 연속조회 경계에서 구간이 반쪽만 온 가장 오래된 봉은 다음 페이지가 이어질 때까지 보류해 불완전한 확정 봉을 내지 않는다.
- **봉 경계는 한국 시각 자정(장중 08시) 기준이다.** `Period::bucket`(`crates/domain/src/period.rs`)은 한국 시각 자정에서 주기 분 수로 나눈 구간을 쓴다. 장중 시작 시각은 120분봉이 08·10·12·14·16·18시, 240분봉이 08·12·16시다. 20:00에 끝나는 마지막 봉(120분 18시, 240분 16시)은 60분봉의 19시 봉과 같은 시각(`20:00:10`)에 확정된다. 웹 허브의 `bucketOf`(`web/src/feed/hubRoutes.ts`), 서버 미시 지표 집계 `bucket_start`(`crates/server/src/micro_series/aggregate.rs`), 웹 미시 지표 `bucketStartSec`(`web/src/chart/indicators/microFamily.ts`)도 UTC 나눗셈 대신 한국 시각 자정 기준을 따른다.
- **KRX 단독 조회의 첫 봉은 08시로 두고 08~09시가 비는 것을 받아들인다.** 통합·NXT(08:00 개장)와 KRX(09:00 개장)가 같은 구간 경계를 써야 거래소 전환과 십자선 연동에서 봉 시각이 어긋나지 않는다.
- **웹 실시간 1분봉 버퍼를 480분으로 늘린다.** `MinuteStore`(`web/src/feed/hubRoutes.ts`)와 `TradeMinutes`(`web/src/feed/direct/tradeMinutes.ts`)의 보관 폭(`MINUTES_KEPT`)을 480분으로 늘려 240분봉을 4시간 내내 실시간으로 받아도 앞부분의 시가·고가·저가·거래량이 떨어지지 않게 한다. 허브 스냅샷 상한(60분)에 걸려 앞부분이 잘린 채 뒤늦게 합류한 탭은 불완전한 구간을 판별해 REST 시드로 채운다.
- **한투와 저장 자료도 같은 경계로 답한다.** 한투 시세 공급원(`crates/server/src/kis/market_rest.rs`, `crates/broker-io/src/kis/minute_bars.rs`의 `build`, ADR 0040)은 1분봉을 `Period::bucket`으로 묶고, 저장 자료(`crates/server/src/saved_bars.rs`의 `SavedBars::minute_page`)는 닫힌 날 `60m.bin`을 읽어 `120m`·`240m`으로 접으며 당일 수집 1분봉도 `shared_reads::collected_minutes`(`crates/server/src/shared_reads.rs`)로 같은 경계에 묶는다.
- **차트에만 넣는다.** 스크리너(`ScreenPeriod`), 백테스트(`web/src/features/backtest-page/minute/limits.ts`의 `BACKTEST_MINUTE_PERIODS`, `crates/script/src/program.rs`의 `Period::MINUTES`), 수집기의 닫힌 날 분봉 파일(`ClosedMinutePeriod`)은 기존 7개 분봉(1·3·5·10·15·30·60분)을 유지한다.

## 받아들인 제약

- **조회 기간 한계.** 키움 분봉은 최근 1년까지만 내려준다. 240분봉은 하루 최대 3봉이라 긴 이동평균의 앞부분이 비어 보일 수 있다.
- **연속조회 페이지 수.** 60분봉을 묶으므로 같은 봉 수를 채우려면 120분봉은 2배, 240분봉은 4배의 원천 봉을 읽는다.

## 고려한 대안

- **1분봉을 묶어 120·240분봉 만들기.** 같은 기간을 채우려면 60분봉보다 60배 많은 연속조회가 필요해 키움 호출 한도와 응답 지연을 크게 늘린다.
- **09:00 기준으로 봉 경계 잡기.** KRX 단독에는 맞지만 통합·NXT 프리마켓(08:00~09:00) 체결이 앞선 날짜 끝이나 별도 조각 봉으로 밀려 경계가 불규칙해진다.
- **수집기에 120·240분 닫힌 날 이진 파일 추가.** 차트 저장 자료 폴백만 쓰는 주기라 기존 `60m.bin`을 읽어 접는 편이 수집기 저장 공간과 게시 부담을 늘리지 않는다.
