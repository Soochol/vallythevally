# 공용 읽기(shared-reads)

`tikk.trading`의 `api`가 로그인한 사용자에게 공용 자료를 내주는 길이다. 공용 자료는 수집 데몬이 만들고 서버는 읽기만 한다([ADR 0043](adr/0043-collector-makes-shared-data-and-the-server-only-reads-it.md)). 공용 읽기는 사용자 키를 쓰지 않는다. 증권사를 부르는 곳은 운영자 REST 키를 줬을 때의 시세 경로(`MarketReads`: 봉, 시세, 일 요약, 펀더멘털, 호가, 체결, 키움 테마)뿐이다.

## 구조

- **크레이트 `crates/shared-reads`**: HTTP 핸들러와 자기 상태(`Reads`)를 가진다. 기존 서버의 `AppState`를 쓰지 않는다. 상태는 다음뿐이다.
  - 공용 자료 판(`SharedData`), 종목 사전(`SymbolDirectory`), 키움 테마 카탈로그(`CatalogStore`, 공용 자료 `kiwoomThemes`)
  - 읽기 전용 재무 저장소(`Financials`, 켰을 때)
  - 증권사 없는 스크리너(켰을 때): 스크리너 저장소 **사본**과 `KiwoomHandle::absent()`, 늘 거절하는 시세 공급원 `NoBroker`로 세운다. 공개 모드(`from_shared_data_only`)로만 돌아 자동 재조회를 시작하지 않는다. 분봉 조건은 공용 자료의 오늘 1분봉(`MinuteBook`)과 닫힌 날 분봉 판(`minute-closed/<YYYYMMDD>/<주기>.bin`)만 읽어 증권사를 부르지 않으며, 확정 봉 기준으로 다중 사용자 결과를 재사용한다([ADR 0068](adr/0068-screener-minute-bars-from-collector-closed-editions-and-live-book.md)).
  - ETF 장부(켰을 때): 기존 서버가 모은 PDF·좌수 폴더를 30분마다 다시 읽는다(`EtfBook::read_folders`). 네이버·KRX는 부르지 않는다.
- **공용 자료만 읽는 계산**은 서버 크레이트의 `server::shared_reads`에 둔다. 순위(`find_ranking`, `SharedRanking::present`), 시장 개요 칸(`overview_*`), 종목 검색·조회(`search_in`, `symbol_in`)다. 운영자 서버의 순위·시장 개요 핸들러도 공용 자료 판을 먼저 읽고, 판에 없을 때만 증권사를 부른다. 형식 타입이 `shared-data` 크레이트에 있고 수집기와 공용 읽기 모두 그 타입을 직접 쓰기 때문이다.
- **읽는 판**은 기존 서버와 같다(`SharedData::poll_once`가 `DataKind`마다 한 번씩 읽는다): 순위, 장중 테마, VI 발동, 시장 개요, 종목 사전, 시세 스냅샷(스크리너·히트맵 보드), 키움 테마(히트맵 키움 출처), 1분봉(히트맵 흐름·스크리너 오늘 분봉), 장중 호가 칸(`quote-cell-live`, 스크리너 호가벽·호가총잔량 조건), 장중 표본(`market-samples`, 장중 수급·프로 카드). 닫힌 날 분봉 판(`minute-closed`)은 스크리너가 쓰는 주기만 지연 적재해 30분 유휴 시 해제한다.
- **ETF 핸들러**는 `EtfHost`(ETF 장부, 스크리너, 종목 사전)에 대해 일반화했다. 기존 서버의 `AppState`와 공용 읽기의 `EtfReads`가 함께 구현한다.
- **시장 개요 파생·프로·장중 수급**(`derived`·`pro`·`flow/intraday`) 핸들러는 `OverviewHost`(시계, 공용 자료 판, 종목 사전, 스크리너(없을 수 있음), `MarketOverview`의 이평선·공시·표본 캐시, 키움 테마 카탈로그, 스냅샷 저장소, 대체 증권사 표시)에 대해 일반화했다. 기존 서버의 `AppState`와 공용 읽기의 `Reads`가 함께 구현한다.
  - 증권사를 부르는 대체 경로와 서버가 모은 장중 표본은 host가 운영자 실시간 공급원(`operator_sources`: 지수 시세·NXT 거래대금·순위로 만드는 호가 장부)을 줄 때만 쓴다. `AppState`만 주고 `Reads`는 주지 않으므로, 공용 읽기(`server::shared_reads::overview_derived`·`overview_pro`·`overview_intraday_flow`)는 키움에 닿지 않는다.
  - 스크리너 사본이 없으면 이평선·일봉 입력이 빈 것으로 계산한다. 기존 서버에서 저장소가 비었을 때와 같다. 종목 목록은 종목 사전에서 만든다.
  - 장 마감 뒤에 보여 줄 마지막 값(거래소 비중, 시총 기여, 세션 DNA, 호가 장부, 장중 수급)은 `SnapshotStore`에 둔다. 기존 서버는 운영자 SQLite(`market_overview_snapshots`)에, 공용 읽기는 프로세스 메모리(`MemorySnapshots`)에 둔다. 디스크와 운영자 DB에 쓰지 않는다. 같은 지표·범위는 거래일이 같거나 새로울 때만 바꾸고, 5분 쓰로틀도 같다.
  - 공시 레이더는 `TIKK_API_FINANCIAL_DB`를 읽기 전용으로 연다(`Store::open_read_only`). 주지 않으면 공시 칸은 `not_prepared`다.
- **히트맵**은 계정의 `heatmap_themes` 문서를 쓴다. `api`가 `AccountDocuments`로 자기 문서 저장소를 넘기고, 세션 확인이 요청에 계정(`ReadAccount`)을 붙인다.
  - 문서가 없으면 빈 테마다.  - 문서는 읽을 때 기존 서버와 같은 규칙(`check_heatmap_themes`: 테마 100개, 테마마다 종목 60개 등)으로 검사한다. 어기면 `400`이다. 키움 출처(`source=kiwoom`)는 문서를 읽지 않는다.
- **스크리너 저장소 사본**: 스크리너 일봉 저장소는 DuckDB라 두 프로세스가 읽기·쓰기로 함께 열 수 없다([ADR 0040](adr/0040-the-public-listener-serves-browser-logins-and-shared-data-apart-from-the-operator-listener.md), [ADR 0075](adr/0075-screener-store-is-updated-by-the-collector-and-servers-only-read-the-copy.md)). 그래서 공용 읽기와 사본 모드(`VALLY_SCREENER_MODE=copy`)의 `vally-server`는 운영 저장소를 열지 않는다.
  - 운영 환경에서는 수집기 프로세스 `collector screener run`(`vally-screener.service`)이 `screener.duckdb`를 갱신하고, 갱신 성공·재조회 끝·`daily_micro` 적재 뒤마다 `COPY FROM DATABASE`로 `.staging` 사본을 만든 뒤 `.wal`이 남지 않았는지 확인하고 `sync_all`·`rename`·폴더 동기화를 거쳐 사본(`screener-copy.duckdb`)을 원자적으로 바꾼다(`Store::export_copy`). 쓰는 쪽은 자기보다 높은 스키마 판을 만나면 파일을 지우지 않고 오류로 멈추며, 이주 경로가 없는 옛 판은 `.old-v<판>`으로 이름을 바꿔 남긴다. `vally-server`가 `writer` 모드이고 `VALLY_SCREENER_COPY_PATH`를 줄 때도 같은 방식으로 내보낸다.
  - 공용 읽기와 사본 모드 서버는 그 사본을 읽기 전용으로 연다(`Store::open_read_only`). 파일이 없으면 열지 않는다. 스키마 판은 현재 판과 직전 판(`SCHEMA_VERSION - 1`)까지 허용해 서버 즉시 배포와 수집기 마감 뒤 교체 사이의 어긋남을 견딘다. 스키마를 올리거나 파일을 만들거나 지우지 않는다.
  - 열지 못하면 스크리너와 ETF만 끄고 나머지는 뜬다.
  - 1분마다 사본의 크기와 수정 시각을 보고 바뀌었으면 다시 여는 감시 루프(`server::screener::follow`)를 `vally-server`(`copy` 모드)와 공용 읽기가 함께 쓴다. 세대 번호가 올라 메모리 판과 ETF 캐시를 새로 만든다.
  - 읽기 전용 저장소는 재조회 표시, 불일치 지우기, 일일 미시 지표 넣기를 하지 않는다. 수정주가를 감지하면 `refetch_required`로 답한다. 수정주가 재조회와 `daily_micro` 적재는 쓰는 쪽(`collector screener run`)이 수행해 다음 사본에 싣는다.
  - 쓰는 쪽이 사본 옆에 원자적으로 쓰는 상태 파일(`screener-copy.status.json`)을 읽어 `GET /api/screener/status`의 `writer` 필드에 `ready`·`stale`·`updating`·`failed`·`not_running`(심장박동 2분 초과)을 싣는다.
  - 닫힌 날 분봉 판(`minute-closed/<YYYYMMDD>/<주기>.bin`)은 공용 자료 폴더의 읽기 전용 바이너리 파일이라 DuckDB 사본(`VALLY_SCREENER_COPY_PATH`)에 넣지 않고 두 프로세스가 함께 읽는다.
- **봉**(`BarService`, [ADR 0003](adr/0003-market-data-is-a-cache.md)의 메모리 캐시)은 운영자 키를 줬을 때만 켠다. 공급원은 `CollectedFirst`로 감싼 운영자 키움 REST다.
  - 오늘 날짜 주식·지수 분봉의 최신 쪽은 수집기 1분봉 파일(`minute/<관측일>/*.jsonl`)에서 만든다. 지수는 `instrument=index`와 거래소 없음(`venue` 생략)으로 찾는다. 1분봉을 그 주기의 봉 구간(`Period::trade_bucket`)으로 합치며 증권사를 부르지 않는다.
  - 수집 분봉은 장 시작부터 있을 때만 쓴다. 첫 분이 KRX·통합·지수는 09:00, NXT는 08:00 뒤면 수집기가 늦게 떴거나 그날 늦게 거래된 종목이라 그날 분봉을 키움에서 받는다. 확정 봉 없이 진행 중 봉만 있어도 키움에서 받는다(09:00대 첫 분에 캐시를 버리지 않으려고).
  - 수집 파일을 읽는 중(폴링이 잠금을 잡은 동안)이면 기다리지 않고 그 요청은 키움에서 받는다.
  - 그보다 과거(어제 이전)로 내려갈 때만 키움 최신 쪽부터 받아 오늘 봉을 버리고 잇는다. 키움 쪽이 오늘 봉만 담고 있으면 어제 이전 봉이 나올 때까지 연속조회를 최대 8쪽 따라간다. 그 뒤 연속조회는 키움 키 그대로 따라간다.
  - 수집 파일에 없는 종목·거래소·지수, 일·주·월·분기·년봉, 과거 날짜 바로가기는 처음부터 키움에서 받는다.
  - 수집 분봉 하나라도 봉 불변식(저가 ≤ 시가·종가 ≤ 고가, 양수 가격)을 어기면 그날 분봉 전체를 키움에서 받는다.
  - 종목 사전은 수집기 사전을 쓴다. 사전을 받으려고 키움을 부르지 않는다.
  - 07:45에 캐시를 비우고, 1분마다 10분 넘게 안 쓴 시리즈를 내린다. 실시간 구독이 없어 붙잡아 둔 시리즈는 없다.
- **운영자 키 시세 경로**(`server::shared_reads::MarketReads`)는 기존 서버 핸들러에서 공급원·종목 사전·시계만 받는 함수(`SourceReads`)로 뗀 것을 그대로 부른다. 그래서 응답이 같다.
  - `/api/quotes`는 공용 시세 스냅샷을 먼저 쓰고, 스냅샷에 없거나 오래된 종목만 운영자 키(ka10095)로 받는다. 받은 값은 짧게 캐시한다(`QuoteCache`).
  - 일 요약(ka10095), 펀더멘털(ka10001), 호가(ka10004), 체결(ka10003)은 운영자 키로 바로 받는다. 펀더멘털은 기존 서버와 달리 주문 가격 범위를 기억하지 않는다(주문은 사용자 PC 직결 엔진 몫).
  - 체결은 운영자 키 하나를 함께 쓰므로 한 요청이 받는 쪽 수를 3쪽(`SHARED_TRADE_PAGES`)으로 묶고, 같은 종목·질의는 5초 동안 같은 답을 준다. 질의는 기존 서버와 같은 규칙으로 먼저 검사해(`pages`가 틀리면 `400`) 정규화한 값(거래소, `limit`, 쪽 수, `min_amount`)만 캐시 열쇠로 쓴다. 모르는 질의 이름은 캐시를 나누지 않는다. 캐시는 512개에서 멈춘다. 기존 서버는 30쪽까지 받고 캐시가 없다.
  - 종목 사전은 수집기 사전만 쓴다. 사전이 아직 없으면 기다리지 않고 바로 `404 not_prepared`다(기존 서버는 10초 기다린 뒤 `503`).
  - 키움 테마(ka90001, ka90002)는 운영자 키움 REST로 받아 45초 캐시한다. 캐시는 기한이 지난 항목을 지우고 512개에서 멈춘다. 종목 목록(ka90002)은 같은 기간·거래소의 테마 목록에 있는 코드만 받고, 없으면 `404 not_found`다. 운영자 키 대신 합성 공급원을 넣은 시험에서는 `not_prepared`다.
  - 시세와 일 요약은 수집기 사전에 없는 종목을 운영자 키로 묻지 않는다. 시세는 그런 종목을 빼고 답하고, 일 요약은 `404 unknown_symbol`이다. 시세에서 운영자 키 조회가 실패해도 스냅샷에서 얻은 값이 있으면 그것만 답한다.
  - 운영자 키 경로의 오류는 `MarketReads::shown`에서 `ApiFailure::for_shared_users`로 다듬는다. 운영자 키 읽기(`OperatorReads`)는 `shown`을 거쳐야만 부를 수 있고 결과 오류 타입이 `SharedFailure`라, 새 읽기를 더해도 다듬기를 빠뜨릴 수 없다. 5xx 오류(키움 인증·연결, 프로토콜 중단 같은 내부 오류 포함)는 모두 `503 kiwoom_unavailable`, 고정 문구, 1~5초 뒤의 `retryAt`이 되고 사유는 목록 준비·요청 한도만 남긴다. 4xx는 그대로 두되 `manualActionRequired`는 언제나 `false`다. 그래서 운영자 설정 진단과 정지 배너가 사용자에게 가지 않는다.
  - 테마 종목 목록은 테마 코드·기간·거래소 형식을 먼저 검사해 틀리면 키움을 부르지 않고 `400`이다.
- **수집 저장소 읽기**(`server::shared_reads::CollectedReads`)는 기존 서버 핸들러를 그대로 쓴다. 핸들러는 `CollectedHost` 트레이트에 대한 제네릭이고(`routes_for`), 기존 서버는 `AppState`, 공용 읽기는 `CollectedReads`로 같은 함수를 부른다. 그래서 질의 검사와 응답이 같다.
  - 대상: 거래원(`brokers`, `brokers/days`), 시간외 마지막 잔량(`after-hours`), 이전 체결(`trades/older`), 프로그램매매 당일(`program-trades`), 미시 지표(`tick-cvd`, `program-series`, `tape-velocity`, `foreign-broker-series`, `volume-profile`), 신규 호가벽(`fresh-walls`), 미시 이벤트(`micro-events`), 시초 전(`premarket/*`), 호가 복기(`book-replay/*`), 관심종목 미시 열(`/api/watch/micro`), 투자자별 자료(`investor-net-shares`, `investor-days`, `foreign-holdings`).
  - 읽는 곳은 호가 자료 폴더(`TIKK_API_HOGA_DIR`: 마감한 날의 parquet 저장소), 보관소(`TIKK_API_HOGA_ARCHIVE_DIR`), 공용 자료 폴더(오늘의 종목별 흐름 `symbol-flow`)다. 호가 자료 폴더와 보관소가 없어도 오늘 흐름은 공용 폴더에서 읽는다. 호가 복기는 둘 다 없으면 기존 서버처럼 `404 not_found`, `access`는 `available: false`다.
  - 운영자 키가 있으면 수집 자료에 없는 부분(이전 체결 API, 프로그램매매 ka90008, 일별 프로그램)을 그 키로 받는다. 키가 없으면 증권사를 부르지 않는 공급원(`NoBroker`)을 써서 수집 자료만 답한다. 프로그램매매는 수집 자료도 없으면 `400`(공급원 미지원)이다. 투자자별 자료(ka10059·외국인 보유)는 운영자 개요 공급원이 있어야 해서 키가 없으면 경로가 없다.
  - 운영자 키 비용은 `SourceBudget::Shared`로 묶는다. 이전 체결 API는 한 요청 3쪽(`SHARED_SOURCE_PAGES`, 기존 30쪽), 프로그램매매는 `pages`를 검사만 하고 무시해 기본 3쪽과 당일 캐시를 쓴다. 당일 자료가 비어도 직전 거래일을 키움으로 거슬러 받지 않는다(기존 서버는 최대 5일). 당일 프로그램매매가 비었다는 답도 캐시해서, 장 전이나 거래가 없는 종목을 되풀이해 물어도 키움을 다시 부르지 않는다. 키움은 오늘부터 거슬러 받으므로 비용은 시작일이 오늘에서 얼마나 먼지로 정해진다. 그래서 투자자별 자료는 시작일이 오늘부터 366일(`SHARED_HISTORY_DAYS`) 전보다 이르면 `400`이고, 일별 프로그램 시계열은 시작일을 그 안으로 당긴다. 일별 프로그램 시계열은 수집기 사전에 있는 종목만 운영자 키로 받고, 사전에 없는 종목이나 운영자 키가 없을 때는 수집 자료로 답한다. 사전이 아직 없으면 `404 not_prepared`다.
  - 수집 저장소 부담도 묶는다. 공용 수집 저장소는 동시 조회 2개, 최근 파일 16개만 들고 있으므로 미시 지표의 조회 기간은 10일(`SHARED_COLLECTED_DAYS`, 기존 31일), 관심종목 미시 열은 한 번에 40종목(`SHARED_WATCH_SYMBOLS`, 기존 200종목)까지다. 넘으면 `400`이다. `from`·`to`는 0 이상 9999년 끝 이하의 Unix 초만 받는다.
  - 오류는 운영자 키 경로와 같은 경계를 지난다. 핸들러 반환 타입이 `H::Failure`이고 `ApiFailure`에서 그 타입으로 가는 길은 `CollectedHost::fail`뿐이라 가리기를 빠뜨릴 수 없다. 공용 쪽 `fail`은 `for_shared_users`다. 수집 파일을 읽지 못한 `500`도 `503 kiwoom_unavailable`과 고정 문구로 나간다.
  - 수집 저장소 캐시(`CollectedStore`)와 서비스(호가 복기, 호가벽, 미시 이벤트, 시초 전)는 `api` 프로세스 안에 따로 둔다. 기존 서버와 파일만 같이 읽는다.
- **분 호가**(`quote-totals`, `quote-depth`)는 운영자 키 없이 공용 자료 폴더의 분 호가 파일(`quote-minutes`)을 읽는다. 보관소(`TIKK_API_HOGA_ARCHIVE_DIR`)를 주면 공용 폴더에 그날 그 종목이 없을 때만 보관소 호가로 메운다([분 호가 조회 API](quote-minutes-api.md#읽기와-캐시)). 분 호가는 위 수집 저장소를 같이 쓴다(`CollectedReads::new_quote_cache`). 그래서 보관소 색인은 한 벌이고 다시 띄운 뒤 보관소 폴더를 한 번만 훑으며, 동시 조회 2개 한도도 함께 나눈다. 조회 기간 상한은 그대로 31일이다.
- **종목 사전**은 수집기의 공용 자료 `symbols`([종목 사전](collector-shared-data.md#종목-사전-symbols))로 만든다. 판이 바뀌면 사전을 바꾼다. 파일이 아직 없으면 사전이 필요한 경로는 `404 not_prepared`다.

## `api`에 붙이기

- `TIKK_API_SHARED_DIR`(절대 경로)이 있을 때만 켠다. 없으면 아래 경로는 `api`의 `404`다.
- `TIKK_API_SHARED_POLL_MILLIS`: 폴링 간격. 기본 1000, 1 이상.
- `TIKK_API_FINANCIAL_DB`(절대 경로, 선택): 재무 읽기 경로를 켠다.
- `TIKK_API_SCREENER_DB`(절대 경로, 선택): 스크리너 사본 경로다(`collector screener run --copy`와 `vally-server`의 `VALLY_SCREENER_COPY_PATH`와 같은 `/home/server/vally-data/server/screener-copy.duckdb`). 운영 저장소(`VALLY_SCREENER_DB_PATH`)를 주면 안 된다. 스크리너 실행·상태를 켠다. `TIKK_API_SCREENER_SNAPSHOT_STALE_SECS`(기본 120, 1 이상)는 장중 스냅샷 나이 한도다.
- `TIKK_API_ETF_PDF_DIR`·`TIKK_API_ETF_SHARES_DIR`(절대 경로, 함께, 선택): ETF 읽기를 켠다. 스크리너 저장소가 있어야 한다(이동평균 캐시).
- `TIKK_API_HOGA_DIR`(절대 경로, 선택): 기존 서버의 `VALLY_HOGA_DATA_DIR`. 수집 저장소 읽기가 마감한 날 자료를 읽는다. 읽기 전용으로 붙인다.
- `TIKK_API_HOGA_ARCHIVE_DIR`(절대 경로, 선택): 기존 서버의 `VALLY_HOGA_ARCHIVE_DIR`(보관소).
- `TIKK_API_KIWOOM_APP_KEY`·`TIKK_API_KIWOOM_APP_SECRET`(함께, 선택): 운영자 키움 REST 키. 봉 경로를 켠다. 값은 env 파일(권한 600)로 준다. 접속처는 실제 키움(`https://api.kiwoom.com`)으로 고정이다.
- `TIKK_API_QUERY_SOCKET`(절대 경로, 선택): 수집 데몬 조회 풀(`collector supervise --query-pool`)의 소켓(`<상태 소켓 폴더>/query.sock`). 주면 봉·바로가기·현재가·당일 요약·기본정보·호가·체결·이전 체결·프로그램매매·투자자별·외국인 보유·키움 테마 경로(`shared_reads::QUERY_PATHS`)를 그 소켓에 그대로 묻고 상태·머리글·본문을 돌려준다(hop-by-hop과 `Connection`에 적힌 머리글은 뺀다). 스크리너 프로세스 전용 내부 경로(`/internal/screener/*`)는 `QUERY_PATHS`에 들지 않아 `api`가 넘기지 않는다. `program-series`는 일 이상 주기만 조회 풀에 묻고, 조회 풀이 키움에서 받은 자료로 답했다는 표시(`x-tikk-answered-by-kiwoom`, 전하기 전에 뺀다)가 없거나 닿지 않으면 상태와 무관하게 이 서버의 일별 폴백(`TIKK_API_SCREENER_DB`의 daily_micro)으로 답한다. 분 단위는 이 서버의 수집 파일로 답한다. 소켓 연결은 다시 쓰고(쉬는 연결 16개까지), 다시 쓴 연결이 끊겨 있으면 새 연결로 한 번 더 묻는다. `Connection: close` 응답의 연결은 다시 쓰지 않는다. 수집 키 10개의 REST 차선이 답하고, 같은 시리즈를 동시에 묻는 요청은 조회 풀 안에서 합친다. 운영자 키(`TIKK_API_KIWOOM_APP_KEY`)와 함께 주면 설정 오류다. 소켓이 없거나 30초 안에 답하지 않으면 `503 kiwoom_unavailable`(`kiwoom_unreachable`, 3초 뒤 `retryAt`)이다.
- 당일 요약(`day-summary`)은 오늘 신선한 공용 스냅샷(`snapshot-*`, 장중 나이 한도 `TIKK_API_SCREENER_SNAPSHOT_STALE_SECS`)에 그 종목이 있으면 키움에 묻지 않고 스냅샷으로 답한다. 현재가(`/api/quotes`)는 전부터 그렇다.
- `TIKK_API_QUERY_PER_SECOND`(기본 20)·`TIKK_API_QUERY_BURST`(기본 120): 계정별 읽기 한도 가운데 시세 원천 묶음(`source`)의 초당 보충량과 몰아 받는 수를 바꾼다([계정별 읽기 한도](#계정별-읽기-한도)). 조회 풀로 넘기는 쪽에는 따로 계정 한도가 없다. 1 이상이어야 하고 `TIKK_API_QUERY_SOCKET` 없이 주면 설정 오류다.
- 위 선택값을 `TIKK_API_SHARED_DIR` 없이 주면 설정 오류다.
- 모든 경로는 `api` 세션이 있어야 한다. 세션이 없으면 `api`의 `401`이다.
- 응답과 오류 모양은 기존 서버와 같다(`{"error": {"code", ...}}`). 본문이 넘치면 `413 payload_too_large`, 없는 요청 방식은 `405 method_not_allowed`다. 응답에는 `Cache-Control: no-store`가 붙는다. 웹 창은 지금의 상대 경로(`/api/...`)를 그대로 쓴다.
- 종목 코드가 형식에 맞지 않으면 사전을 기다리지 않고 바로 `400`이다(기존 서버도 같다).
- 재무 경로는 종목 사전이 아직 없으면 `404 not_prepared`다(기존 서버는 `kiwoom_unavailable`).
- 시장 개요 파생·프로·장중 수급은 기존 서버의 공개 리스너와 같은 JSON이다. 다른 점은 이렇다.
  - 장 마감 뒤 대체 스냅샷이 `api` 프로세스 메모리에만 있다. `api`를 다시 띄우면 그날 처음 값을 다시 볼 때까지 비고, 그동안 해당 칸은 `not_prepared`다(장중 수급은 빈 `points`). 기존 서버는 SQLite에 남아 재시작 뒤에도 보이고, 장중 5분마다와 마감 시점에 배경에서도 저장한다(`run_snapshot_saver`). 공용 읽기는 요청이 왔을 때만 저장한다.
  - 공용 시장 개요 판 머리에 증권사 표시가 없으면 `source`는 `kiwoom`이다. 기존 서버는 고른 시장 공급원의 증권사다.
- `api`가 `server` 크레이트(`default-features = false`)에 의존하므로, 수집기처럼 실행 때 `libduckdb.so`가 있어야 한다. 배포 절차(PR 15)에 넣는다.

## 경로

| 경로 | 읽는 자료 |
|---|---|
| `GET /api/symbols?q=&market=&kind=`, `GET /api/symbols/{code}` | 종목 사전 |
| `GET /api/symbol-logos?symbols=` | 공용 자료의 로고 파일([종목 로고](symbol-logos.md)) |
| `POST /api/rankings` | 순위 판. 수집기가 미리 만든 조건과 쪽 수만 답하고 나머지는 `404 not_prepared`다. 본문 상한 4 KiB |
| `GET /api/market-overview/{index,sectors,flow,turnover,streaks}` | 시장 개요 판 |
| `GET /api/market-overview/themes`, `GET /api/market-overview/vi` | 장중 테마, VI 발동 판(오늘 관측일만) |
| `GET /api/market-overview/derived?scope=`, `GET /api/market-overview/pro?scope=` | 시세 스냅샷(KRX·NXT·통합), 시장 개요 판, 1분봉, 순위 판, 장중 테마, 키움 테마, 장중 표본, 스크리너 사본(켰을 때), 재무 저장소(켰을 때), 메모리 스냅샷 |
| `GET /api/market-overview/flow/intraday?market=` | 장중 표본, 메모리 스냅샷 |
| `GET /api/symbols/{code}/financials`, `GET /api/symbols/{code}/financial-source` | 재무 저장소(켰을 때만) |
| `GET /api/screener/status`, `POST /api/screener/run`, `POST /api/screener/live` | 스크리너 저장소 사본, 시세 스냅샷, 오늘 1분봉(`MinuteBook`), 닫힌 날 분봉 판(`minute-closed`)(켰을 때만). 본문 상한 64 KiB |
| `POST /api/patterns/similar` | 스크리너 사본의 일봉 판(켰을 때만). 본문 상한 64 KiB. 동시 4건·계정별 취소 레인·5초 한도는 `PatternService`, 계정별 요청 한도는 아래 `PatternSearch` 묶음이다 |
| `GET /api/heatmap/board`, `GET /api/heatmap/flow` | 계정의 `heatmap_themes` 문서, 시세 스냅샷, 1분봉 |
| `GET /api/quotes` | 공용 시세 스냅샷 먼저. 운영자 키가 있으면 스냅샷에 없는 종목만 키움 REST, 없으면 스냅샷에 있는 종목만 답한다(`OperatorMarket::SnapshotOnly`) |
| `GET /api/symbols/{code}/{day-summary,fundamentals,order-book,trades}`, `GET /api/kiwoom-themes`, `GET /api/kiwoom-themes/{code}` | 운영자 키움 REST(시세는 공용 스냅샷 먼저). 운영자 키를 줬을 때만 |
| `GET /api/symbols/{code}/quote-totals`, `quote-depth` | 공용 자료의 분 호가 파일. 없는 날은 보관소(줬을 때) |
| `GET /api/bars`, `GET /api/bars/jump` | 오늘 분봉은 수집기 1분봉, 나머지는 운영자 키움 REST와 메모리 캐시(운영자 키를 줬을 때만). 질의와 응답은 기존 서버와 같고 `seq`는 언제나 `null`이다. `/api/bars`는 상류 장애·닫힌 관문이면, 조회 풀 경로에서는 풀에 닿지 못하거나 풀이 상류 장애로 답하면 저장 자료(스크리너 사본 일봉, 닫힌 날 분봉 판)로 답한다(`source: "saved"`, [ADR 0078](adr/0078-kiwoom-upstream-down-is-a-gate-that-heals-itself.md)) |
| `GET /api/symbols/{code}/{brokers,brokers/days,after-hours,trades/older,program-trades,tick-cvd,program-series,tape-velocity,foreign-broker-series,volume-profile,fresh-walls,micro-events}`, `premarket/{days,compare}`, `book-replay/{days,meta,span,trades,program}`, `book-replay` | 호가 자료 폴더·보관소·공용 폴더의 수집 자료. 이전 체결·프로그램매매·일별 프로그램은 운영자 키(있을 때) |
| `GET /api/book-replay/{access,catalog}`, `GET /api/premarket/snapshot`, `GET /api/watch/micro` | 같은 수집 자료 |
| `GET /api/symbols/{code}/{investor-net-shares,investor-days,foreign-holdings}` | 운영자 키움 REST + 프로세스 공유 `InvestorDayCache`(운영자 키를 줬을 때만) |
| `POST /api/backtest/{run,verdict,candidates,trace,sweep,from-screen}`, `GET /api/backtest/vi` | 스크리너 사본의 `Edition`(복사 모드)과 프로세스 안 `BacktestService`가 직접 계산한다(`QueryForward`로 넘기지 않는다). 소유 차선은 `account:<계정>`이다. `vi`는 수집 파일(`CollectedReads`)을 읽는다. `sweep`은 NDJSON을 흘리고 연결이 끊기면 취소한다. 스크리너 사본을 켰을 때만 계산 경로가 있다 |
| `GET /api/etf/funds…`, `/api/etf/stocks/{code}`, `/api/etf/accumulation`, `/api/etf/flows` | ETF 장부(켰을 때만) |

## 계정별 읽기 한도

계정 한도는 `api`의 `read_limit.rs` 한 곳에서 건다. 계정과 묶음마다 토큰 버킷 하나다.

| 묶음 | 경로 | 초당·몰아 | 거절 사유 |
|---|---|---|---|
| `source` | `/api/bars`·`/api/bars/jump`·`/api/quotes`·`/api/kiwoom-themes`와 종목별 시세 읽기(`day-summary`·`fundamentals`·`order-book`·`trades`·`trades/older`·`program-trades`·`program-series`·`investor-net-shares`·`investor-days`·`foreign-holdings`) | 20·120(`TIKK_API_QUERY_PER_SECOND`·`TIKK_API_QUERY_BURST`) | `account_read_limit` |
| `shared` | 그 밖의 공용 읽기 | 30·150 | `account_read_limit` |
| `pattern_search` | `POST /api/patterns/similar` | 분당 8·4 | `rate_limited` |
| `backtest`, `backtest_sweep` | [백테스트 한도](#백테스트-한도) | 분당 20·8, 4·2 | `rate_limited` |

- `source`의 몰아 받는 수는 창 17개짜리 작업 공간을 탭 둘에서 열고 바로 새로 고쳐도 남는 크기다(한 번 열 때 27건, `crates/api/tests/read_limit.rs`).
- 넘으면 `429`와 `kiwoom_unavailable`·`retryAt`, `Retry-After`다. `account_read_limit`은 이 계정의 몫을 다 쓴 것이고, `rate_limited`로 오는 공용 혼잡(조회 풀의 증권사 한도·차선 식힘)과 다르다.
- `account_read_limit`의 `retryAt`은 거절마다 0·1·2초를 차례로 더해, 같이 거절된 요청이 같은 초에 다시 몰리지 않게 한다.
- 이 서버가 시세 원천에 묻지 않고 답한 성공 응답은 `source`에서 세지 않는다. 저장해 둔 일봉으로 답한 `/api/bars`와 수집 파일로 답하는 분 단위 `program-series`가 그렇다. 조회 풀이 자기 스냅숏·캐시로 답한 요청은 `api`가 구분하지 못해 센다.
- 거절 수는 [서비스 상태](public-operations.md#서비스-상태-get-v1opsstatus)의 `reads.rejections`에 묶음별로 남는다. 계정·묶음마다 분당 한 번 `계정 읽기 한도로 거절했습니다` 경고 로그를 남기며, 계정은 지문(해시 앞 8자리)으로만 적는다.

## 백테스트 한도

- 계정별(`read_limit.rs`): `run`·`verdict`·`candidates`·`trace`는 분당 20회·몰아 8회, `sweep`은 분당 4회·몰아 2회다. 넘으면 `429`와 `kiwoom_unavailable`·`rate_limited`·`retryAt`, `Retry-After`다. `from-screen`·`vi`는 공용 읽기 한도다.
- 계산 대기열(`BacktestService`): 동시 실행 2, 자리를 기다리는 요청은 8개까지다. 가득 차면 기다리지 않고 `503`과 `kiwoom_unavailable`·`rate_limited`·`retryAt`(5초 뒤)을 준다. 스윕은 시작할 때 같은 기준으로 거절한다.
- 단일 서버 공개 리스너의 사용량 집계는 `/api/backtest/*`를 `backtest` 묶음으로 센다.
- 전략 저장(`/api/strategies`)은 웹 어댑터가 `strategies` 문서(`/v1/documents/strategies/{id}`)로 바꾼다. 계정당 200개까지, 본문은 144 KiB까지다.

## 아직 없는 것

- 웹 공개 모드는 [계정별 읽기 한도](#계정별-읽기-한도)에 걸리면 `retryAt`까지 같은 요청을 다시 보내지 않는다(`RetryHold`). 응답 캐시와 같은 요청 합치기는 아직 없다. 체결·이전 체결·프로그램매매 쪽 수 상한과 캐시, 투자자별 일별 캐시(`InvestorDayCache`, 기간 366일 하한 포함)가 있고, 같은 요청이 동시에 오면 합치지 않는다. 외국인 보유(`foreign-holdings`)는 기간 상한만 있고 캐시가 없다. 이전 체결은 캐시가 없고, 연속조회 키가 만료되면 처음부터 다시 받아 한 요청이 4쪽까지 쓸 수 있다. 수집 파일을 읽지 못한 오류도 `503 kiwoom_unavailable`로 가려져 다시 시도하게 된다. 웹은 공개 모드에서 주문 창만 잠그고 나머지 창을 연다(14e-3). 공개 모드에는 `/api/ws`가 없으므로 `marketSocket.serveWithoutSocket`으로 연결을 연 상태로 두고, 시세 허브가 맡지 않는 구독을 REST 경로가 받는다(`web/src/session/restFeeds.ts`). 창 코드는 로컬과 같은 실시간 메시지를 받는다. 봉은 `/api/bars?limit=2`를 분봉 5초·일봉 이상 30초마다 읽어 `subscribed`·`bar`·`confirmed`·`reload`로 바꾸고, 호가는 `order-book`을 5초마다 `feed_book`(시간외 잔량이 있으면 `feed_after_hours`도)으로, 체결은 체결 창과 같은 `trades?limit=500&pages=1`을 3초마다 읽어 새 체결만 `feed_trades`로, 프로그램매매는 `program-trades`를 10초마다 새 시점만 `feed_program`으로, 거래원은 오늘 `brokers`를 `after` 커서로 5초마다 이어 읽어 새 스냅샷을 모두 `feed_brokers`로 보낸다(다시 처음부터 오면 `resync`). 변환은 `restFrames.ts`다. 체결·프로그램은 첫 조회로 기준(날짜·초·행 수)만 잡고, 날짜가 바뀌면 스스로 기준을 새로 잡는다. 첫 조회가 비었거나 전일 폴백이면 이후 당일 체결·시점을 처음부터 보낸다. 체결 창의 처음 받은 행을 가리지 않도록 첫 묶음에서는 기준 초에 새로 붙은 체결을 보내지 않는다. 일시 오류는 `feed_link`로 끊김과 회복을 알리고 15초 뒤 다시 묻는다. 없는 종목·잘못된 요청은 `sub_error`로 알리고 멈춘다. 숨은 탭에서는 첫 조회 뒤로 묻지 않는다. 미시 피드처럼 REST가 없는 종류는 구독 완료만 알린다. 웹은 미시 지표를 10일, 관심종목 미시를 40종목씩 나눠 묻고, 투자자별 자료는 서버 시각으로 오늘부터 365일 전까지만 묻는다(서버 하한 366일보다 하루 안쪽, `web/src/session/sharedLimits.ts`). 허브가 없을 때 체결 매트릭스는 종목마다 호가를 5초마다 읽으므로 12종목이면 운영자 키로 초당 2.4건이고, 호가 창 하나는 호가와 체결을 함께 읽어 초당 약 0.53건이다. 공개 모드 관심종목·히트맵 현재가는 처음 열 때 `/api/quotes`로 한 번만 읽고(`/api/heatmap/board`도 공개 모드에서는 열 때 한 번만 읽는다), 이후 갱신은 직결 엔진(`EngineFeed`)이나 시세 허브(`feed-hub`)의 거래소별 `quote` 채널(지수는 허브 `index` 우선, 부재·거절 시 직결 `index` 폴백)로만 받는다(`publicWatchRoute`, `MarketSocket.routeWatch`). 첫 `/api/quotes` 응답에서 빠졌거나 일시 실패해 값이 한 번도 없는 보이는 줄(`QuoteBook`의 `lease` 중 `quote === undefined`)만 `5초 → 15초 → 30초 → 60초` 간격(한 묶음 첫 1분 4회 이하, 이후 분당 1회 이하, `manualActionRequired`·영구 오류 제외, `retryAt` 준수)으로 다시 묻고, 값이 한 번이라도 있는 줄은 다시 묻지 않는다. 키 사용자의 직결 엔진이 끊기면 같은 거래소 줄이 허브 `quote` 채널로 넘어가고, 다시 붙으면 직결로 돌아온다. 직결 자리도 허브 몫도 받지 못한 줄은 되풀이 조회 없이 처음 받은 값에 머물며, 줄에는 표시하지 않고 상태 줄 칩의 종목 목록에 보인다. 호가주문창만 예외로, 키 사용자의 실시간 호가가 끊긴 동안 호가를 1초마다 조회한다([ADR 0100](adr/0100-realtime-stops-are-judged-once-and-shown-in-one-alert-button.md)).
- 호가 자료 폴더와 보관소는 `api`가 같은 PC에서 읽기 전용으로 붙인다고 본다. 다른 PC에서 돌면 복제가 필요하다(PR 15 배포).

- 봉 경로에서 운영자 키가 한도에 걸리거나 실패해도 사용자 키로 다시 읽지 않는다([ADR 0085](adr/0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md)). 상류 장애·닫힌 관문이면 저장 자료로 답한다([ADR 0078](adr/0078-kiwoom-upstream-down-is-a-gate-that-heals-itself.md)). 여러 운영자 키를 묶는 조회 풀(`PooledSource`)은 `MarketSource` 자리에 따로 꽂는다.
- 수집기가 장 시작 뒤 하루 중간에 다시 시작해 1분봉 파일에 빈 분이 생기면, 오늘 분봉에도 그만큼 빈 분이 생긴다. 거래가 없던 분과 구별하지 못한다.- 운영자 키 토큰을 파일에 남기지 않아 `api`를 다시 띄울 때마다 새 토큰을 받는다. 같은 키를 다른 프로세스가 쓰면 그쪽 토큰이 무효가 될 수 있으니 운영자 키는 `api` 전용으로 둔다.

- 종목 펀더멘털과 키움 테마는 지금 키움을 직접 부르므로 PR 14가 수집 쪽으로 옮긴다.
- 사본을 `api`가 도는 곳으로 옮기는 일(같은 PC가 아니면 복제)은 PR 15에서 정한다.
- 스크리너 실행에는 동시·계정별 한도가 아직 없다. 기존 공개 리스너는 동시 4, 계정당 분당 2회다. 개시 전에 판정 CPU를 지킬 한도가 필요하다.
- ETF 원자료는 아직 기존 서버가 모은다. 수집 데몬으로 옮기는 일은 PR 14 이후다.
- 계정별 요청 한도와 응답 캐시는 아직 없다. 공개 리스너의 `shared_guard`에 해당하는 것을 붙일지는 개시(P5) 전에 정한다.

## 시험

- `crates/shared-reads/tests/reads.rs`: 합성 공용 자료로 경로마다 답과 `not_prepared`를 본다. 시장 개요 파생·프로·장중 수급은 시계를 다음 날로 옮겨 메모리 스냅샷으로 답하는지, 공용 자료 폴더에 새 파일이 생기지 않는지도 본다.
- `crates/server/src/market_overview/snapshot_store.rs`: 메모리 스냅샷 저장소가 SQLite처럼 더 새로운 거래일만 남긴다.
- `crates/shared-reads/tests/reads.rs`의 봉 시험: 합성 공급원으로 오늘 주식·지수 분봉은 수집 파일에서 답하고 과거만 공급원에 가는지, 긴 분봉 합치기, 수집 파일에 없거나 깨졌거나 장 시작 뒤에 시작한 수집 분봉이면 공급원으로 넘어가는지, 공급원 쪽이 오늘 봉만 담았을 때 연속조회를 따라가는지, 일봉·다른 거래소·바로가기가 공급원에서 오는지 본다.
- `crates/shared-reads/tests/reads.rs`의 시세 시험: 시세는 스냅샷이 있으면 공급원을 부르지 않는지, 일 요약·호가가 공급원에서 오는지, 없는 종목·지수 거절, 키움 테마는 운영자 키움 REST가 없으면 `not_prepared`인지, 분 호가가 공용 폴더에서 답하는지, 공용 폴더에 없는 날·종목만 합성 보관소에서 메우는지, 깨진 보관소 날만 `notCollected`가 되는지, 분 호가가 다른 수집 읽기와 같은 보관소 색인을 쓰는지 본다.
- `crates/api/tests/shared_reads.rs`: 세션이 없으면 `401`, 있으면 공용 읽기가 답한다. 백테스트는 비로그인 `401`과 계정별 `429`를 본다.
- `crates/shared-reads/tests/backtest.rs`: 합성 사본으로 백테스트 경로가 계산하는지, 대기열 포화 `503`, 스윕 NDJSON 흘림과 취소를 본다.
- `crates/api/tests/settings.rs`: 운영자 키는 짝으로, 공용 자료 폴더와 함께만 받는다.
- `crates/collector/tests/shared_symbols.rs`: 종목 사전 일이 07:30 뒤 한 번 받고, 실패하면 5분 뒤 다시 받는다.
