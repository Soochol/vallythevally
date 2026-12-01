# 공용 읽기(shared-reads)

그린필드 멀티유저 구조([ADR 0060](adr/0060-multi-user-service-splits-three-planes-with-gateway-cells-and-a-separate-vault-origin.md))에서 `tikk.trading`의 `api`가 로그인한 사용자에게 공용 자료를 내주는 길이다. 공용 자료는 수집 데몬이 만들고 서버는 읽기만 한다([ADR 0043](adr/0043-collector-makes-shared-data-and-the-server-only-reads-it.md)). 공용 읽기는 증권사 키가 없고 증권사를 한 번도 부르지 않는다.

## 구조

- **크레이트 `crates/shared-reads`**: HTTP 핸들러와 자기 상태(`Reads`)를 가진다. 상태는 공용 자료 판(`SharedData`), 종목 사전(`SymbolDirectory`), 읽기 전용 재무 저장소(`Financials`)뿐이다. 기존 서버의 `AppState`를 쓰지 않는다.
- **공용 자료만 읽는 계산**은 서버 크레이트의 `server::shared_reads`에 둔다. 순위(`find_ranking`, `SharedRanking::present`), 시장 개요 칸(`overview_*`), 종목 검색·조회(`search_in`, `symbol_in`)다. 기존 서버의 운영자·공개 리스너 핸들러도 공용 자료 모드에서 같은 함수를 부른다. 그래서 두 길의 응답이 같다. 형식 타입이 서버 크레이트(`server::shared_data`)에 있고 수집기도 그 타입으로 쓰기 때문이다.
- **읽는 판**은 이 경로들이 쓰는 것뿐이다(순위, 장중 테마, VI 발동, 시장 개요, 종목 사전). 시세 스냅샷·1분봉·장중 표본은 읽지 않는다(`SharedData::poll_reads`).
- **종목 사전**은 수집기의 공용 자료 `symbols`([종목 사전](collector-shared-data.md#종목-사전-symbols))로 만든다. 판이 바뀌면 사전을 바꾼다. 파일이 아직 없으면 사전이 필요한 경로는 `404 not_prepared`다.

## `api`에 붙이기

- `TIKK_API_SHARED_DIR`(절대 경로)이 있을 때만 켠다. 없으면 아래 경로는 `api`의 `404`다.
- `TIKK_API_SHARED_POLL_MILLIS`: 폴링 간격. 기본 1000, 1 이상.
- `TIKK_API_FINANCIAL_DB`(절대 경로, 선택): 재무 읽기 경로를 켠다. `TIKK_API_SHARED_DIR` 없이 주면 설정 오류다.
- 모든 경로는 `api` 세션이 있어야 한다. 세션이 없으면 `api`의 `401`이다.
- 응답과 오류 모양은 기존 서버와 같다(`{"error": {"code", ...}}`). 본문이 넘치면 `413 payload_too_large`, 없는 요청 방식은 `405 method_not_allowed`다. 응답에는 `Cache-Control: no-store`가 붙는다. 웹 창은 지금의 상대 경로(`/api/...`)를 그대로 쓴다.
- 종목 코드가 형식에 맞지 않으면 사전을 기다리지 않고 바로 `400`이다(기존 서버도 같다).
- 재무 경로는 종목 사전이 아직 없으면 `404 not_prepared`다(기존 서버는 `kiwoom_unavailable`).
- `api`가 `server` 크레이트(`default-features = false`)에 의존하므로, 수집기처럼 실행 때 `libduckdb.so`가 있어야 한다. 배포 절차(PR 15)에 넣는다.

## 경로

| 경로 | 읽는 자료 |
|---|---|
| `GET /api/symbols?q=&market=&kind=`, `GET /api/symbols/{code}` | 종목 사전 |
| `POST /api/rankings` | 순위 판. 수집기가 미리 만든 조건과 쪽 수만 답하고 나머지는 `404 not_prepared`다. 본문 상한 4 KiB |
| `GET /api/market-overview/{index,sectors,flow,turnover,streaks}` | 시장 개요 판 |
| `GET /api/market-overview/themes`, `GET /api/market-overview/vi` | 장중 테마, VI 발동 판(오늘 관측일만) |
| `GET /api/symbols/{code}/financials`, `GET /api/symbols/{code}/financial-source` | 재무 저장소(켰을 때만) |

## 아직 없는 것

- 스크리너 실행·상태, 히트맵 보드·흐름(계정 문서 `heatmap_themes`), ETF는 PR 13b가 더한다.
- 시장 개요의 `derived`·`pro`·`flow/intraday`는 GET에서 DB에 쓰고 키움 폴백이 섞여 있어 PR 14 뒤로 미룬다(Q49).
- 종목 펀더멘털과 키움 테마는 지금 키움을 직접 부르므로 PR 14가 수집 쪽으로 옮긴다.
- 계정별 요청 한도와 응답 캐시는 아직 없다. 공개 리스너의 `shared_guard`에 해당하는 것을 붙일지는 개시(P5) 전에 정한다.

## 시험

- `crates/shared-reads/tests/reads.rs`: 합성 공용 자료로 경로마다 답과 `not_prepared`를 본다.
- `crates/api/tests/shared_reads.rs`: 세션이 없으면 `401`, 있으면 공용 읽기가 답한다.
- `crates/collector/tests/shared_symbols.rs`: 종목 사전 일이 07:30 뒤 한 번 받고, 실패하면 5분 뒤 다시 받는다.
