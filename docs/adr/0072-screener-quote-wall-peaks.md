# 스크리너 호가벽과 호가 총잔량 조건은 수집기 24바이트 호가 요약을 분봉 판 옆 열로 쓴다

스크리너에 분봉 호가벽 조건(`Condition::QuoteWall`)과 호가 총잔량 우위·전환 조건(`Condition::QuoteTotals`)을 더하려 한다. 차트가 쓰는 `quote-minutes/*.json.gz`를 스크리너 판정 때 읽으면 5분봉 10일 한 번에 1.9만 파일, 약 16GB JSON을 해석해야 해 수십 초가 걸린다. 수집기가 1분마다 피크와 총잔량을 한 레코드에 담은 24바이트 `QuoteCell`을 장중 피드와 닫힌 날 열 기반 sidecar로 게시하고, 서버가 필요한 열 묶음만 지연 적재하기로 정했다.

## 정한 것

- **24바이트 고정폭 통합 레코드 `QuoteCell`에 피크 4필드와 총잔량 2필드를 함께 담는다.** 피크는 `ask_price_won: u32`, `ask_qty: u32`, `bid_price_won: u32`, `bid_qty: u32`(16바이트), 총잔량은 `tot_ask: u32`, `tot_bid: u32`(8바이트, 포화 `u32`)로 구성한다. `ask_price_won == 0 && bid_price_won == 0`이면 그 봉에 호가 요약이 없다. 실측 최대 한쪽 10단 총잔량은 3,714만 주로 `u32::MAX`(42.9억)의 1% 미만이라 포화 `u32`로 충분하다. 상·하한가처럼 한쪽 총잔량만 0인 분도 다른 쪽 가격이 0이 아니므로 유효한 우위로 남는다. 거래소 기준은 스크리너 분봉([ADR 0068](0068-screener-minute-bars-from-collector-closed-editions-and-live-book.md))과 같은 KRX 사다리(`MinuteVenue::Krx`)로 고정한다.
- **곱 모노이드 접기(`fold_quote_cell`)로 1분 요약에서 7개 주기를 차트와 비트 단위로 같게 만든다.** 유효한 분은 단일가 호가가 아니고(`!single_price`) `!krx.close.is_empty()`인 분이다. 유효한 1분에서 피크는 `krx.price_max`의 매도 최대 잔량(동률 시 최저가)과 매수 최대 잔량(동률 시 최고가)을 뽑고, 총잔량은 `krx.close`의 매도·매수 10단 잔량 합(주식 수 기준)을 뽑는다. 7개 주기(`1m`·`3m`·`5m`·`10m`·`15m`·`30m`·`60m`)는 피크(최댓값과 동률 규칙)와 총잔량(봉 안 마지막 유효 값)의 곱 모노이드로 한 번에 접는다. 두 연산 모두 결합 법칙이 성립하므로 차트 `quoteDepth(priceMax, topLevels: 1)`과 `quoteTotals(shares)`를 비트 단위로 재현한다.
- **장중 피드는 `shared/quote-cell-live/<YYYYMMDD>/`에 쓰고 인계 경계 분을 서버가 같은 규칙으로 합친다.** 끝난 분(`minute < 960`)은 `shared/quote-cell-live/<YYYYMMDD>/<키>.jsonl`에 `FeedWriter`로 한 줄씩 덧붙인다. 줄 형식은 `{"s":"005930","m":541,"c":32450,"k":[ap,aq,bp,bq,ta,tb]}`이며 `c`는 `close_sec`다. 유효하지 않은 분도 `k`를 전부 0으로 둔 레코드로 써서, 같은 `(종목, 분)`이 두 키에 나뉜 인계 경계에서 서버가 `QuoteMinute::merged_with`와 같은 규칙(`merge_minute_quote_cell`)으로 합치게 한다. `close_sec`가 늦은 쪽이 유효성과 총잔량을 정하고, 둘 다 유효하면 피크는 최댓값과 동률 규칙으로 합친다. 진행 중인 분은 `shared/quote-cell-live/<YYYYMMDD>/<키>/_current.json`에 `CurrentQuoteCells`(`{"cells":{"<종목>":{"m":541,"c":32450,"k":[ap,aq,bp,bq,ta,tb]}}}`)로 덮어쓴다. 장중 폴더는 최근 7일만 보관한다.
- **닫힌 날은 열 기반 sidecar `shared/minute-closed/<YYYYMMDD>/<주기>.quote.bin`(`VQP1`)에 저장하고 열 묶음 단위로 지연 적재한다.** 32바이트 머리에 `column_mask: u16`(비트 0~5는 차례로 `ask_price_won`, `ask_qty`, `bid_price_won`, `bid_qty`, `tot_ask`, `tot_bid`)을 두고, `minutes: [u16]` 뒤에 각 열을 `[u32; bar_count]` 연속 배열로 분리 저장한다. 서버는 `QuoteColumnGroup`(피크 열 묶음 4열, 총잔량 열 묶음 2열) 단위로 `seek`과 `read_exact` 지연 적재를 해 조건식이 쓰는 묶음만 메모리에 올린다. 열이 없는 옛 파일은 해당 묶음을 없음으로 읽고, 이후 확장 열은 형식 버전을 올리지 않고 마스크로 구분한다. 마감 정리(`crates/collector/src/finalize/quotes.rs`)가 이미 메모리에 만든 `ClosedQuotes`에서 직접 게시하며, `crates/collector/src/shared/minute/archive.rs`의 `minute-closed/.lock` 배타 잠금과 주기별 보관 일수(1분 2일, 3분 6일, 5분 10일, 10분 20일, 15분 29일, 30분 56일, 60분 111일)를 연동한다. 과거분은 `collector quotes backfill-cells`로 `quote-minutes/*.json.gz`에서 멱등하게 보충한다.
- **Phase 2에서 두 호가 조건의 의미론을 각각 고정한다.**
  - `Condition::QuoteWall`은 매도벽과 매수벽을 대칭으로 지원한다. 같은 봉을 기본으로 두고 직전 봉 옵션을 둔다. 비교 연산은 `fresh_reach`(매도 `open < P <= high`, 매수 `open > P >= low`)를 기본으로 두고 `reach`와 `break` 옵션을 둔다. `source`는 `priceMax` 전용이다. 최소 벽 금액은 사용자가 설정하고 켜고 끌 수 있다. 2위 잔량을 더해 계산하는 벽 우위 필터는 제외한다. 피크 이력이 없는 과거 봉은 거짓으로 판정한다.
  - `Condition::QuoteTotals`는 KRX 10단 합 주식 수 기준으로 상태(`dominance`)와 전환(`flip`)을 판정한다. 전환은 같은 날 마지막 판정 가능 봉과 비교하고 날짜 경계를 넘지 않는다. 배수 필터는 상태에서 기본 꺼짐, 전환에서 기본 1.5배로 두고, `(tot_ask + tot_bid) × 봉 종가`로 근사한 최소 총잔량 금액 필터를 함께 둔다. 연속 유지(`streak`)는 v1에서 제외한다. 15:30 마감 동시호가 봉은 단일가 호가라 총잔량이 없어 거짓이다. 결과에서 차트를 열 때 KRX 거래소와 `shares` 단위로 열어 차트 기본 밀도 단위([ADR 0055](0055-quote-totals-show-density-over-a-fixed-band.md))에서 생기는 25.5% 방향 불일치 오해를 막는다.
- **수집 범위와 기존 원천 보관 정책은 그대로 둔다.** 수집 키는 증설하지 않고 화면에 별도 수집 표기도 두지 않는다. 수집기가 `0B`와 `0D`를 같은 종목에 함께 등록하므로 분봉 스크리너와 같은 1,900종목 집합(보통주·우선주 전일 거래대금 상위, [ADR 0026](0026-collector-supervisor-collects-common-and-preferred-stocks.md))을 그대로 쓴다. `quote-minutes/`와 parquet `store/` 보관 기한은 기존 정책을 유지한다.
- **Phase 2 서버 연동은 단일 피드 책과 지연 적재 열로 묶고 차트와 남는 차이 두 가지를 문서화한다.** `QuoteCellBook` 하나가 장중 피드 꼬리 읽기와 `_current.json`을 맡고, 두 조건이 단일 수위선(`DataVersion` 공유)과 단일 정체 경보를 함께 쓴다. `ClosedPeriodEdition`은 `QuoteColumnGroup` 단위로 지연 적재하며, `BarField`를 넓히지 않고 `Series`에 피크·총잔량 열을 따로 둔다. 차트와 남는 차이는 두 가지다. 첫째, 봉 안에 분 호가가 하나도 없을 때 차트는 직전 분 `close`를 잇지만 스크리너는 호가 없음(거짓)으로 둔다. 둘째, 차트 기본 설정은 통합 거래소이고 `quoteTotals` 기본 단위는 밀도지만 스크리너는 KRX와 주식 수 기준이다.

## 따져 본 다른 길

| 길 | 버린 까닭 |
|---|---|
| 차트의 `quote_bars` 경로를 온디맨드로 부른다 | 5분봉 10일 판정 한 번에 gzip JSON 1.9만 파일, 약 16GB를 해석해야 해 코어 하나로 약 50초 걸린다 |
| 서버가 닫힌 날 `quote-minutes/*.json.gz`를 읽어 캐시한다 | 첫 적재에 수십 초가 걸리고 10일 캐시만 약 19GB RAM을 쓰며 장중 읽기 경로도 무겁다 |
| `minute-closed/<주기>.bin` 형식에 호가 열을 직접 합친다 | 분봉 판 형식 버전을 올려야 하고 `0B`와 `0D`의 마감 시점이 달라 결합도가 커진다 |
| 1분 요약만 저장하고 서버 적재 때 N분봉으로 접는다 | 60분봉 111일 창을 올리려면 1분 레코드 1GB 이상을 매번 읽고 접어야 한다 |
| 8바이트 `quote-totals` 피드와 sidecar를 따로 분리한다(안 B) | 피드, 닫힌 판 파일, 초당 폴링, 수집기 쓰기 경로, 수위선과 정체 경보가 모두 두 배가 되고 같은 조건식 안에서 두 조건의 확정 봉이 엇갈릴 수 있다. 24바이트 통합에 열 묶음 지연 적재를 쓰면 총잔량만 쓸 때의 서버 RAM도 안 B와 같다 |
| 2위 잔량을 8바이트 더해 벽 우위 필터를 넣는다 | v1 범위 밖이며 모든 보관 주기 디스크를 늘린다. 나중에 필요하면 `column_mask` 비트를 늘려 형식 버전을 올리지 않고 추가할 수 있다 |
