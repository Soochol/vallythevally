# 시장 종합 서버 경로 `GET /api/market-overview/*`

시장 종합 페이지(`/market`)가 읽는 서버 경로다. 키움 TR 7개(`ka20003` 전업종지수, `ka20005` 업종 분봉, `ka20006` 업종 일봉, `ka10051` 업종별 투자자 순매수, `ka90005`·`ka90010` 프로그램매매, `ka10131` 기관·외국인 연속 매매)와 서버가 쌓은 장중 표본을 한 칸씩 내준다. 인증정보를 읽거나 실제 키움을 부르지 않고 합성 transport로 시험한다(`crates/server/tests/market_overview.rs`). 장중 표본의 저장 결정은 [ADR 0034](adr/0034-intraday-market-samples-are-stored-for-the-day.md)에 있다.

거래대금·등락률 순위는 `POST /api/rankings`([순위 경로](kiwoom-rankings-api.md))를 쓴다. 지수 분봉(`ka20005`)과 일봉(`ka20006`)의 봉 자체는 기존 `GET /api/bars`가 지수 종목 코드(`001`, `101`)로 준다. 이 문서의 경로는 그 봉이 주지 않는 것만 낸다.

## 인자

| 인자 | 값 | 뜻 |
|---|---|---|
| `market` | `kospi`, `kosdaq` | 단일 시장 경로(`index`, `sectors`, `flow`, `flow/intraday`, `turnover`, `streaks`)에서 필수 |
| `scope` | `all`, `kospi`, `kosdaq` | 범위 경로(`derived`, `vi`, `pro`)에서 사용. 없으면 `all` |
| `period` | `5`, `20`, `60`, `120`, `1y`, `3y`, `5y` | 기간. 숫자는 거래일 수이고 `1y`·`3y`·`5y`는 250·750·1,250거래일이다. 없으면 `20`. `flow`와 `turnover`만 쓰고, 다른 경로는 받아도 무시한다 |

그 밖의 값은 `400 bad_request`이고 키움을 부르지 않는다.

## 응답의 공통 모양

모든 응답에 `context`가 있다.

| 필드 | 뜻 |
|---|---|
| `market` | 요청한 시장 |
| `phase` | 응답을 만든 때의 장 상태. `closed`(주말이거나 08:00 전·20:00 뒤), `preMarket`(08:00~09:00), `regular`(09:00~15:30), `afterMarket`(15:30~20:00). 휴장일 달력이 없어 평일은 시각으로만 가른다 |
| `receivedAt` | 이 응답 뒤에 있는 키움 응답을 받은 가장 늦은 Unix 초. 키움 응답이 하나도 없으면 `null`. 누적선은 가장 늦은 표본을 받은 시각이다 |

페이지의 신선도 한 줄은 `phase`와 `receivedAt`을 쓴다.

한 칸 안의 구역은 `MarketOverviewPart`다. 구역마다 따로 성공하거나 실패하고, 구역 하나가 실패해도 HTTP 상태는 `200`이고 다른 구역은 그대로 온다.

```json
{ "status": "ok", "value": { } }
{ "status": "failed", "error": { "code": "kiwoom_unavailable", "message": "…", "reason": "not_connected", "retryAt": null, "manualActionRequired": false } }
```

`error`는 다른 경로의 오류 본문(`ApiErrorBody`)과 같다. 키움에 연결돼 있지 않으면 모든 구역이 `reason: not_connected`로 실패한다.

## 경로

| 경로 | 칸 | 키움 호출 |
|---|---|---|
| `/api/market-overview/index` | 지수 | `ka20003`, `ka10051` 1건씩(`ka10051`은 60초 캐시) |
| `/api/market-overview/sectors` | 업종 지도 | `ka20003`, `ka10051` 1건씩 |
| `/api/market-overview/flow` | 누적 순매수: 20일·60일 | `ka20006` 1건, 거래일마다 `ka10051`, `ka90010` 1건 |
| `/api/market-overview/flow/intraday` | 누적 순매수: 오늘 | 없음(장중 표본) |
| `/api/market-overview/turnover` | 거래대금 추이 | `ka20006` 1건 |
| `/api/market-overview/credit` | 신용융자 잔고 | 없음(수집기의 신용 원장) |
| `/api/market-overview/streaks` | 폰 홈의 연속 매매(시장 종합은 읽지 않음) | `ka10131` 2건 |
| `/api/market-overview/derived` | 등락 종목 · 이동평균선 위 종목(`attribution`은 화면이 읽지 않음) | 없음(공용 스냅샷·일봉 저장소 파생) |
| `/api/market-overview/themes` | 장중 키움 테마 | `ka90001`(공용 자료 우선) |
| `/api/market-overview/vi` | 화면이 읽지 않음 | `ka10054`(공용 자료 우선) |
| `/api/market-overview/pro` | 순환 지도 · 주요 공시 · 업종 패널(`sessionDna`는 화면이 읽지 않고 `brokerBook`은 폰 홈이 읽음) | 없음(공용 자료·일봉·장중 표본·재무 DB 파생) |

화면이 기다리는 호출은 `Priority::Screen`이다. 같은 키움 요청이 동시에 오면 키움 쪽 대기열이 하나로 합친다.

### `index`

`index`와 `investors` 두 구역을 병렬로 채운다.

- `index`: `level`은 지수, `changeRate`는 퍼센트(부호 있음), `tradeValueEok`은 억원이다. `breadth`는 종합지수 행의 상승·보합·하락 종목 수와 상한가·하한가 수다. `volatility`는 코스피 응답에 있는 VKOSPI(업종 코드 `603`)이고 없으면 `null`이다. 응답에 종합지수 행(`001`, `101`)이 없으면 `index`가 프로토콜 오류로 실패한다.
- `investors`: 당일 시장 전체 누적 순매수(`individualEok`, `foreignEok`, `institutionEok`, 억원 정수)다. 키움은 `ka10051`(`base_dt`는 07:45 KST 경계의 `observation_day`), 한투는 `FHPTJ04030000`에서 읽는다.
  - `status: "ok", value: { ... }`: 당일 수급을 정상 수신한 상태다. `(broker, market)`별 60초 TTL 인메모리 캐시에 저장하며, 07:45 관측일 전환이나 시세 공급원 변경 시 비운다.
  - `status: "ok", value: null`: 증권사 응답은 정상이나 종합 행이 비어 있는 상태(장전·휴장일)다. 개장 직후 바로 반영되도록 캐시하지 않는다.
  - `status: "failed", error: ...`: 수급 TR 호출 실패. 캐시하지 않으며 `index` 구역은 그대로 온다.
  - 구버전 공용 자료 호환을 위해 JSON에서는 선택 필드(`investors?`)다. 구버전 스냅샷에 없으면 필드 자체가 생략된다.

### `sectors`

- `sectors`: `ka20003`의 업종 행 가운데 업종 분류 표(`sector_taxonomy`)의 실제 업종(코스피 21개·코스닥 21개)과 업종의 일부(코스피 `024` 증권·`025` 보험)만 남긴다. 종합지수, VKOSPI, 크기별·제조·전략·소속부 등 묶음 지수와 표에 없는 코드는 제외한다. 각 행은 `level`, `changeRate`, `tradeValueEok`, `partOf`(상위 업종 코드 또는 `null`, `024`·`025`는 `"021"`)를 담는다.
- `flows`: `ka10051`의 행 가운데 시장 종합(`wholeMarket: true`)과 위 분류 표에 속하는 업종·업종의 일부 행만 남긴다. `individualEok`, `foreignEok`, `institutionEok`은 억원이다.

수집기가 미리 만든 공용 자료 판을 읽을 때도 같은 분류 거름을 적용해 배포 전 판에 남아 있던 묶음 지수를 빼고 `partOf`를 채운다. 두 구역을 `code`로 잇는다. 한쪽이 실패해도 다른 쪽은 온다.

### `flow`

- `investors`: 기간의 거래일마다 개인·외국인·기관 순매수(억원)를 오래된 날부터 준다. 거래일은 `ka20006`이 정하고, 날마다 `ka10051`을 `base_dt`로 불러 종합 행을 읽는다. 거래일 중 하나라도 실패하면 구역 전체가 실패한다. 오늘보다 앞선 날은 그 관측일 동안 서버 메모리에 두므로 다시 부르지 않는다. 처음 부르는 60일은 키움 호출 60건(차례로, 초당 4건 한도)이다.
- `program`: `ka90010`의 가장 최근 `period`개 거래일의 프로그램 순매수(억원). `arbitrageEok`(차익), `nonArbitrageEok`(비차익), `totalEok`(전체).
- 60거래일보다 긴 기간(`120`, `1y`, `3y`, `5y`)은 60일 카드를 만든 뒤 그 첫날보다 앞선 날을 수집기의 시장 수급 원장(`market-flow-days/days.jsonl`, [ADR 0104](adr/0104-market-flow-days-are-kept-five-years-by-the-collector.md))에서 붙인다. 원장에 투자자나 프로그램 값이 없는 날은 그 구역에서 빠지고, 60일 카드의 구역이 실패면 그 구역은 실패 그대로다. `futures`는 붙인 거래일로 다시 맞춘다. 원장이 없으면 60일만 온다.
- `futures`: 코스피200 지수선물 기간 순매수(`MarketOverviewPart<MarketOverviewFuturesFlow>`, 구버전 판 호환을 위한 선택 필드). 자체 일별 원장(`market-futures-days/days.jsonl`, [ADR 0073](adr/0073-index-futures-day-ledger.md))에서 기간 거래일과 일치하는 확정 일만 돌려준다(`index: "kospi200"`, `days`: `{date, individualEok, foreignEok, institutionEok, individualContracts?, foreignContracts?, institutionContracts?}`, `coverageDays`). 오늘 장중 잠정치는 포함하지 않는다. 원장은 공용 자료 모드면 공용 자료 폴더에서 읽는다. 아니면 `<VALLY_HOGA_DATA_DIR>/shared`의 수집기 원장을 먼저 읽고(서버의 한투 보조 공급원이 필요 없다), 그 원장이 없을 때만 한투 보조 공급원이 있는 서버가 자기 상태 폴더의 원장을 읽는다. 읽을 원장이 없으면 `failed(unsupported_by_source)`다. 원장 파일은 있으나 아직 비어 있으면 `ok({index: "kospi200", days: [], coverageDays: 0})`다.

외국인은 키움이 `내국인대우외국인`을 따로 주므로 그 값은 합치지 않는다. `foreignEok`은 키움의 외국인 열이다.

### 공용 자료에서 답하기

`VALLY_SHARED_DATA_DIR`이 있으면([공용 자료](collector-shared-data.md)) 여섯 칸 모두 수집 데몬이 쓴 `market-overview/<관측일>.json` 판에서 답한다. 키움을 부르지 않고 `context`·칸 값은 판의 것 그대로다. `context.receivedAt`은 판이 그 칸을 받은 시각이다. 칸 안의 실패는 지금과 같은 `MarketOverviewPart`의 `failed`이고 그 부분만 실패다. 판이 없거나 그 칸이 판에 없으면 `404 not_prepared`다(키움으로 되돌아가지 않는다). 변수가 없으면 지금처럼 키움을 부른다.

`flow/intraday`는 공용 자료 폴더의 `market-samples/<관측일>.jsonl`에서 만든다. 서버는 그 파일이 바뀐 때만 다시 읽고 쓰다 끊긴 마지막 줄은 건너뛴다. 이때 서버의 장중 표본 샘플러(`market_overview::start`)는 돌지 않는다. 지난 관측일 파일은 쓰지 않는다. 종목 투자자 경로(`investors.rs`)는 바뀌지 않는다.

### `flow/intraday`

오늘(관측일)의 누적선이다. 키움을 부르지 않고 서버가 1분마다 쌓은 표본에서 만든다. `points`는 분 시작 시각(`at`, Unix 초) 순이고, 값은 그날 처음부터의 누적이다. 분마다 `individualEok`, `foreignEok`, `institutionEok`(`ka10051`)과 `programEok`(`ka90005` 전체, 억원)가 있다. 한투 보조 공급원으로 코스피200 지수선물 표본이 쌓여 있으면 같은 분의 점에 선택 필드 `futuresIndividualEok`, `futuresForeignEok`, `futuresInstitutionEok`(억원)과 `futuresIndividualContracts`, `futuresForeignContracts`, `futuresInstitutionContracts`(계약)가 합쳐진다. `08:45~08:59`와 `15:31~16:10`에는 현물 필드가 `null`이고 선물 필드만 채워진 점이 생긴다. 그 분에 한 TR이 실패했으면 그 TR의 값만 `null`이다. 현물 표본은 정규장에만 쌓이므로 표본이 없으면 `points`는 빈 배열이다. 장이 끝난 뒤에도 그날 표본은 다음 관측일 07:45까지 남는다.

### `turnover`

`days`: 기간의 거래일별 거래대금(`tradeValueEok`, 억원)을 오래된 날부터. `ka20006`의 `trde_prica`(백만원)에서 바꾼다. 60거래일보다 긴 기간은 `flow`와 같이 원장의 `trade_value_eok`를 앞에 붙인다.

### `credit`

`{market, period, days}`이다. `days`는 날짜별 신용거래융자 잔고(`balanceEok`, 억원 정수)를 오래된 날부터 기간 거래일 수에 하루를 더한 만큼 준다. 앞의 하루는 화면이 기간 증감의 기준으로 쓴다. 키움을 부르지 않고 감독 데몬이 쌓은 신용 원장(`market-credit-days/days.jsonl`, [ADR 0105](adr/0105-credit-balance-comes-from-kofia-public-data-in-the-daemon-morning.md))만 읽으며, 공개 서버도 같은 함수로 답한다. 원장에 그 시장의 날이 없으면 `404 not_prepared`다. 금융투자협회가 거래일보다 이틀쯤 늦게 올리므로 마지막 날은 대개 오늘보다 앞선다.

### `streaks`

`buying`(순매수 연속)과 `selling`(순매도 연속) 구역, 구역마다 `foreign`과 `institution` 목록이다. 키움 순서를 그대로 두고, 그 주체의 `days`가 방향과 맞는 행만 남긴다(순매수 연속은 양수, 순매도 연속은 음수. 키움은 방향 필터로 종목을 고르지만 두 주체 값을 한 행에 함께 주므로 반대 부호가 섞인다). ETF·ETN은 뺀다. `days`는 부호가 방향이고, `netEok`은 연속 기간의 순매매 금액이다. `period`는 받지 않는다. 앱 종목 목록을 아직 받지 못했으면 두 구역이 `reason: symbol_list_loading`으로 실패한다.

### `derived`

`scope`(`all`, `kospi`, `kosdaq`) 기준의 파생 시장 지표 네 구역을 `MarketOverviewPart`로 따로 담는다. 외부 증권사 호출 없이 공용 자료 스냅샷(`SnapshotCombined`, `SnapshotKrx`, `SnapshotNxt`)과 일봉 저장소에서 계산한다.

- `histogram`: 9구간 등락률 분포(`label`, `count`, `sharePct`).
- `venueShare`: KRX·NXT 거래대금(억원)과 비중(`krxRatioPct`, `nxtRatioPct`).
- `attribution`: 지수 기여 상위·하위 종목(`topPositive`, `topNegative`, `points`, `changeRate`, `capDeltaEok`)과 상위 2종목 집중도(`topTwoConcentrationPct`). `scope=all`은 코스피 기준으로 계산한다.
- `maThrust`: 5·20·60·200일 이동평균선 상회 종목 비율(`above5Pct` 등)과 최근 20거래일 `above20Pct` 추이(`history20d`).

### `themes`

장중 키움 테마(`ka90001`) 등락률 목록을 `themes` 구역으로 돌려준다. 공용 자료(`themes-intraday/<관측일>.json`)가 켜져 있으면 파일에서 읽고, 없으면 키움 REST를 부른다. 각 행은 `code`, `name`, `stockCount`, `changeRate`, `periodReturn`, `rising`, `falling`, `leaders`를 담는다.

### `vi`

`scope`(`all`, `kospi`, `kosdaq`)로 거른 당일 변동성완화장치(VI) 발동 종목(`ka10054`)을 `events` 구역으로 돌려준다. 공용 자료(`vi-events/<관측일>.json`)가 켜져 있으면 파일에서 읽는다. 각 행은 `code`, `name`, `market`, `direction`(`up`·`down`), `triggeredAt`, `releasedAt`, `triggerPrice`, `staticVi`, `dynamicVi`, `dispersionRate`를 담는다.

### `pro`

`scope`(`all`, `kospi`, `kosdaq`) 기준의 프로 인텔리전스 네 구역을 각각 독립된 `MarketOverviewPart`로 돌려준다. 외부 증권사 API를 추가로 부르지 않고 공용 자료(스냅샷·순위·테마·장중 표본), 일봉 저장소, 재무 DB 공시에서 계산한다. 구역 하나에 원천 자료가 없으면 그 구역만 `not_prepared`로 실패하고 나머지는 정상 반환된다.

- `rrg`: 테마(`themes`)와 업종(`sectors`)의 Relative Rotation Graph 궤적(`asOf`, 각 항목의 `code`, `name`, `quadrant`(`leading`·`weakening`·`lagging`·`improving`), `changeRate`, `memberCount`, 최근 5거래일 `points`(`date`, `rsRatio`, `rsMomentum`)). 기준선 `(100, 100)` 중심의 z-정규화 궤적이며 서버가 자르지 않고 전체 테마와 분류 표의 추적 업종을 중심 거리→등락률 절댓값→코드 순으로 내려준다. 업종 궤적은 시세 창고(`history/history.db`)의 최근 20거래일 업종 일봉 종가를 해당 시장 종합 지수(`001`·`101`)와 견줘 테마와 같은 `rrg_trajectory_of`로 계산하고, 당일 값은 시장 개요 판(`index`·`sectors`의 `level`)을 얹는다. 창고는 일봉 봉인일이 바뀔 때만 메모리로 다시 읽고, 창고가 없거나 유효 종가가 15거래일 미만인 업종은 뺀다. `scope=all`일 때는 업종 이름 앞에 시장(`코스피 `·`코스닥 `)을 붙이고 코드는 그대로 둔다.
- `sessionDna`: 관측일(`day`), 현재 진행 구간(`activeWindow`: `nxtPre`·`krxOpen`·`krxMid`·`krxClose`·`nxtMain`·`nxtLate` 또는 `null`), KRX·NXT 합산 거래대금(`krxTradeValueEok`, `nxtTradeValueEok`), 08:00–20:00 KST 6구간(`windows`)별 외국인·기관·개인·프로그램 순매수 증감(`*DeltaEok`)과 현물 표본 수(`sampleCount`). `scope`가 `all`·`kospi`이고 코스피200 지수선물 표본이 있으면 각 구간에 선택 필드 `futures`(`individualDeltaEok`, `foreignDeltaEok`, `institutionDeltaEok`, `sampleCount`, `traded`)를 함께 돌려준다. `nxtPre`는 `08:45–09:00`, `krxOpen`은 `09:00–09:30`, `krxMid`는 `09:30–14:30`, `krxClose`는 `14:30–16:10` 구간을 차분하며, `nxtMain`·`nxtLate`는 `traded: false`다. `scope=all`에서도 선물은 한 번만 센다. `scope=kosdaq`이거나 선물 표본이 없으면 `futures`를 생략한다.
- `brokerBook`: 공용 순위(호가잔량·외국인 순매수·프로그램 순매수)에서 집계한 전체 매수/매도 잔량(`totalBidRemaining`, `totalAskRemaining`), 매수 압력 비중(`buyPressurePct`), 매수/매도 압력 상위 종목(`topBuyPressure`, `topSellPressure`), 외국인·프로그램 순매수 상위 종목(`foreignLeaders`, `programLeaders`).
- `disclosures`: 재무 DB의 OpenDART 공시를 키워드 4유형(`contract` 수주·계약, `shareholder` 주주환원, `earnings` 실적, `capital` 증자·CB)으로 분류하고 당일 등락률(`changeRate`)을 조인한 목록(`totalMatched`, `counts`, `items` 최대 30건).

## 단위와 키움 요청의 함정

같은 이름의 열이 TR마다 다르다. 서버가 TR별로 읽어 응답에서는 한 단위로 맞춘다.

| TR | 열 | 키움 단위 | 응답 |
|---|---|---|---|
| `ka20003` | `cur_prc`, `flu_rt` | 소수점 있음(`+6613.59`, `-0.67`) | 그대로 |
| `ka20003`, `ka20006`, `ka90005`, `ka90010`, `ka10131` | 금액 | 백만원 | 억원(나누기 100) |
| `ka10051` | `cur_prc`, `flu_rt` | 소수점 빠진 100배 정수 | 100으로 나눔 |
| `ka10051` | `*_netprps` | 억원 정수(`amt_qty_tp=0`) | 그대로 |

- 키움은 음수를 마이너스 둘로 줄 때가 있다(`--528475`). 첫 부호를 방향으로 읽는다.
- 시장 코드가 TR마다 다르다. 코스닥은 `ka20003`·`ka10051`이 `mrkt_tp=1`, 프로그램매매가 `P10102`, `ka10131`이 `101`이다. 모르는 `ka10131` 코드는 거절되지 않고 코스피로 답하므로 서버는 화면 인자(`kospi`·`kosdaq`)만 받고 코드로 바꾼다.
- `ka90005`·`ka90010`의 `kospi200`·`basis` 열은 TR과 시장에 따라 믿을 수 없어 읽지 않는다.
- `ka10131`은 `dt=1`로 부른다. 연속 일수는 기간 인자와 무관하다.
- `ka20006` 한 쪽은 600거래일이다. 기간 최대 60일에는 한 쪽이면 된다.

## 시세 공급원 경계와 한투 구현

이 경로의 응답은 시세 경계(`crates/broker-io/src/market_source/overview.rs`)의 중립 타입에서 만든다. 키움 호출과 해석은 `market_overview/kiwoom_overview.rs`, 한투 호출과 해석은 `kis/overview.rs`가 맡는다. 어느 쪽이 받는지는 `MarketOverview::choose`로 정하고, 정하지 않으면 키움이다. 금액은 경계에서 억원으로 맞춘다.

| 칸 | 키움 | 한투 |
|---|---|---|
| `index` | `ka20003`·`ka10051` | `FHPUP02100000`(변동성 지수 없음)·`FHPTJ04030000` |
| `sectors` | `ka20003`·`ka10051` | `FHPUP02140000`에서 네 자리 업종 코드를 공통 세 자리 코드로 바꾸고 묶음·미등록 코드를 먼저 뺀 뒤 종합과 남은 업종마다 `FHPTJ04030000`(배경 우선순위) |
| `flow` | `ka20006`·`ka10051`·`ka90010` | `FHKUP03500100`·`FHPTJ04040000`·`FHPPG04600001` |
| `flow/intraday` 표본 | `ka10051`·`ka90005` | `FHPTJ04030000`·`FHPPG04600101` |
| `turnover` | `ka20006` | `FHKUP03500100` |
| `streaks` | `ka10131` | 없음. 요청을 보내지 않고 `unsupported_by_source`로 답한다 |
| 지수선물 수급(보조 공급원) | 없음 | `FHPTJ04030000`(`K2I`/`F001`, 08:45~16:10) + 자체 일별 원장(ADR 0073) |

한투 `FHPTJ04030000`은 `FID_INPUT_ISCD`에 시장 구분(코스피 `KSP`, 코스닥 `KSQ`), `FID_INPUT_ISCD_2`에 업종 코드(종합 `0001`·`1001`)를 넣는다. 시장 구분 자리에 지수 코드를 넣으면 오류 없이 순매수가 모두 `0`인 행이 온다.

한투의 시간별 프로그램매매는 차익·비차익 열이 없다. 그래서 한투가 쌓은 표본의 프로그램 줄에는 `arbitrage_million_won`·`non_arbitrage_million_won`이 없고 `total_million_won`만 있다. 키움 줄은 세 열이 그대로 있다.
