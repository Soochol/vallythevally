# 모든 사용자의 뉴스 조회는 공용 자료로서 정문과 수집기 조회 풀·단일 비행 TTL 캐시로 답한다

뉴스 목록(`GET /api/news`), 종목별 연속조회, 기사 본문(`GET /api/news/article`)은 모든 사용자가 같은 값을 보는 공용 자료다. 키움 키 유무와 상관없이 키 없는 사용자, 토스·한투 키 사용자, 키움 키 사용자 모두가 정문(`tikk-api`)에서 뉴스를 받고 키움 직결로 받지 않는다. 정문 서버는 키움에 직접 붙지 않으며, 여러 사용자의 동시·반복 요청이 운영자 키움 키 호출 수로 늘지 않아야 한다.

## 정한 것

- **뉴스는 모든 사용자에게 공용 정문 경로 하나로 제공한다.** `web/src/api/directMarketRoute.ts`의 `classifyMarketRequest`는 `/api/news`와 `/api/news/article`을 `front_door("shared_news")`로 분류한다. 직결 엔진(`crates/direct-engine`)의 뉴스 질의(`NewsList`·`NewsArticle`)와 웹의 직결 뉴스 호출 분기는 제거한다.
- **정문은 조회 소켓으로만 넘긴다.** `crates/shared-reads/src/operator_reads.rs`의 `QUERY_POOL_READS`에 `/api/news`와 `/api/news/article`을 넣어, `TIKK_API_QUERY_SOCKET`으로 수집기 `query` 자식에게 전달한다. `tikk-api`는 키움 키를 갖지 않고, 계정별 읽기 한도(`crates/api/src/read_limit.rs`)도 같은 표를 읽어 두 경로를 `ReadClass::Operator`로 분류한다.
- **수집기 `query` 자식의 `RestPool`이 키움 `ka07020`·`ka07021`을 부른다.** `crates/collector/src/query.rs`는 `OperatorMarket::Sources`의 `news`에 `Arc<RestPool>`을 넘기고, `crates/server/src/shared_reads.rs`의 `OperatorReads`가 `NewsPages`(`crates/server/src/news.rs`)로 호출한다. 로컬 서버(`vally-server`)도 `crates/server/src/http.rs`에 같은 라우트를 걸어 `AppState.rest`로 답한다.
- **키별 단일 비행 잠금과 상한이 있는 TTL 캐시를 둔다.** `NewsCache`(`crates/server/src/news.rs`)는 목록 키 `(date, symbol, cursor)`(상한 512)와 본문 키 `(date, seq, pressCode, categoryCode)`(상한 1024)마다 약한 참조(`Weak`) 기반 단일 비행 잠금을 두어 같은 키의 동시 요청을 상류 호출 한 번으로 합친다. 당일 이후 목록은 30초, 과거 날짜 목록은 600초(자정을 넘겨 전날에 받은 캐시는 1회 갱신), 본문은 24시간 동안 재사용하고 오류는 캐시하지 않는다.
- **응답 정규화는 `kiwoom-core`에 둔다.** `crates/kiwoom-core/src/market/news.rs`의 `is_valid_news_part`, `news_items_from_response`, `news_article_from_response`를 서버(`crates/server/src/news.rs`)와 수집기가 함께 쓴다.
- **예외: 등락 이유 기록 작업만 정기 제한 호출을 허용한다.** `JobName::MoveReasons`(`crates/collector/src/shared/move_reasons/`)는 거래일 09:00부터 20:00까지 1분마다 등락 이유를 기록한다. 정규장 뒤에도 거래되는 종목의 저녁 뉴스를 그날의 이유로 남기기 위해서다. 이 작업은 같은 `RestPool`에서 `Priority::Background`로 `ka07020`·`ka07021`을 불러 사용자의 `Priority::Screen` 뉴스 조회가 먼저 처리되게 하고, 목록과 본문을 합쳐 분당 10건을 넘지 않는다. 휴장일과 그 밖의 시각에는 뉴스를 부르지 않으며, 추출한 이유와 기사 메타데이터만 `move-reasons/YYYYMMDD.jsonl`에 남기고 기사 본문 전체는 저장하지 않는다. 사용자 화면용 `/api/news`·`/api/news/article`은 계속 주문형 단일 비행 TTL 캐시로만 답하고, 차트 뱃지와 지난 이력은 이 기록과 그 요약만 읽는다([ADR 0124](0124-move-reasons-are-shown-as-a-chart-badge-from-the-days-open-records.md)).

## 받아들인 위험

- **인메모리 캐시는 `query` 자식이 재시작되면 비워진다.** 재시작 직후 첫 요청은 키움을 다시 한 번 부르지만 단일 비행 잠금으로 동시 요청 폭증은 막는다.
- **연속조회 커서는 차선 교체 시 무효가 된다.** `RestPool`(`crates/rest-pool/src/source.rs`)은 커서에 차선 번호를 묶으므로 차선이 바뀌거나 빠지면 `PoolError::LaneLost`로 실패한다. 사용자는 목록 첫 페이지부터 다시 불러 복구한다.

## 고려한 대안

- **키움 키 사용자만 직결로 뉴스 받기.** 모든 사용자가 같은 값을 보는 공용 자료에 직결·정문 이중 경로와 키 준비 대기 상태(`settling`)가 생겨 복잡도만 늘고, 키 사용자마다 키움 뉴스 1초당 1건 한도를 따로 쓰게 되어 기각했다.
- **사용자 조회용 뉴스를 수집기 정기 스냅샷으로 전면 적재.** 종목별·과거 날짜·연속조회·기사 본문 조합이 넓어 사용자 조회 전체를 미리 긁는 방식은 기각했다. 등락 이유 기록만 거래일 09:00~20:00·분당 10건·`Priority::Background`·본문 미보관 조건의 좁은 예외로 둔다.
- **`tikk-api`가 직접 키움 REST를 호출.** 정문 프로세스가 운영자 키와 차선 상태를 나눠 갖게 되어 키 격리와 단일 조회 풀 원칙에 어긋난다.

## 이 ADR이 고치는 것

- [ADR 0090](0090-key-users-query-kiwoom-market-rest-directly-with-front-door-fallback.md)의 "모두가 같은 값을 봐야 하는 공용 자료" 목록에 뉴스(`/api/news`, `/api/news/article`)를 더한다.
