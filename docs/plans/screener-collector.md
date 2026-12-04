# 스크리너 저장소 갱신을 수집기로 옮기고 서버들은 사본만 읽는다 (screener-collector)

작성일 2026-12-04. 확정된 결정(Q1~Q7)과 구현 계획을 기록한다.

코드 사실의 기준은 `main` `4b2c6dfb`이다. 방향은 [ADR 0043](../adr/0043-collector-makes-shared-data-and-the-server-only-reads-it.md), [ADR 0045](../adr/0045-desktop-app-runs-a-personal-engine-and-the-server-keeps-login-and-shared-data.md), [ADR 0046](../adr/0046-financials-are-collected-by-the-collector-and-the-server-only-reads-them.md)을 따르고, 이 계획의 설계 결정은 [ADR 0075](../adr/0075-screener-store-is-updated-by-the-collector-and-servers-only-read-the-copy.md)에 기록한다.

## 요약

지금 `vally-server`는 `screener.duckdb`를 읽기·쓰기로 열고(`app.rs`), 키움 링크가 붙을 때(`kiwoom/link.rs`), 수동 요청(`/api/screener/update`), 실행 중 수정주가 감지(`screener/mod.rs`) 때만 갱신한다. 이 갱신과 사본 내보내기(`Store::export_copy`)를 수집기 별도 프로세스 `collector screener run`(`vally-screener.service`)으로 옮기고, `vally-server`와 `tikk-api`는 둘 다 `screener-copy.duckdb`만 읽기 전용으로 따라 연다.

## 코드 조사에서 확인한 제약 (C1~C15)

| # | 통념 | 실제 코드 | 설계 반영 |
|---|---|---|---|
| C1 | 스크리너 갱신이 키움·한투를 함께 쓴다 | 저장소 갱신은 키움만 부른다(`update.rs`: `ka10095`, `ka10081`, 코스피 지수 일봉). 한투는 실행 시 오늘 요약·달력 폴백뿐이며([ADR 0047](../adr/0047-screener-today-summary-falls-back-to-kis-multi-price.md)) 한투만 있으면 `unsupported_by_source`로 거절한다 | 데몬은 한투 키를 쓰지 않는다 |
| C2 | `financials.db`를 읽는다 | 스크리너 저장소는 `financials.db`를 읽지 않는다. 시가총액 조건은 종목 목록의 `listed_shares`(`ScreenerListing`)로 계산한다 | 갱신 입력에서 뺀다 |
| C3 | `minute`·`symbol-flow`가 갱신 입력이다 | 닫힌 분봉은 읽는 쪽이 실행 시 `DiskClosedMinuteProvider`로 읽는다. 갱신이 쓰는 공용 자료는 `daily_micro` parquet 적재(`Store::ingest_daily_micro`)뿐이다 | 데몬은 `daily_micro`만 적재한다 |
| C4 | `query.sock` 기존 `/api/bars`·`/api/quotes`만으로 충분하다 | `/api/bars`에는 거래대금(`trde_prica`, `DayBar.traded`)이 없고, `/api/quotes`에는 기준가(`base_pric`)·거래일(`dt`)이 없다 | 조회 풀에 내부 경로 두 개(`ka10081` 쪽, `ka10095` 묶음)를 더한다(PR Q1) |
| C5 | 이어받기 키를 아무 차선에서나 쓸 수 있다 | 키움 이어받기 키는 차선(토큰)에 묶인다(`RestPool::call_on`) | 내부 경로 요청·응답에 `lane`을 싣는다 |
| C6 | 서버에 매일 자동 갱신 스케줄이 있다 | 없다. 링크 연결, 수동 요청, 실행 중 감지 자동 재조회뿐이며 `daily_maintenance`는 07:45 종목 목록·캐시만 비운다 | 데몬이 마감 판·07:50·`daily_micro` 스케줄을 처음 갖는다 |
| C7 | 별도 잠금 없이도 안전하다 | DuckDB가 RW 프로세스를 하나로 제한하고, `vally-server`는 시작 시 무조건 RW로 열어 실패하면 `StartFailure`다 | `vally-server`에 `VALLY_SCREENER_MODE=copy`가 먼저 있어야 한다. `.writer.lock`(종료 코드 2)을 이중 방어와 진단용으로 둔다 |
| C8 | `vally-server`도 사본을 따라 읽을 수 있다 | `Screener::reopen_copy`는 있지만 60초 감시 루프는 `crates/shared-reads/src/lib.rs`에만 있다 | 루프를 `server::screener`로 옮겨 두 프로세스가 공유한다 |
| C9 | 읽는 쪽은 저장소에 쓰지 않는다 | 실행 경로와 링크 연결이 `require_refetch`, `clear_mismatches`, `ingest_daily_micro`, `fill_lost_listing`(읽기 전용 검사 없음)을 부른다 | 사본 모드에서는 링크의 `start_screener_update`를 끄고, 수정주가 감지는 데몬이 맡는다 |
| C10 | 사본이 증분 갱신된다 | `export_copy`는 매번 `COPY FROM DATABASE` 전체 복사 후 `rename`이다 | 갱신 성공·재조회 끝·`daily_micro` 적재 뒤에만 내보내고 크기·시간을 상태에 싣는다 |
| C11 | 사본 스키마는 아무 판이나 읽힌다 | `connect_read_only`는 `SCHEMA_VERSION`이 정확히 같을 때만 연다 | 읽는 쪽이 직전 판도 열 수 있게 허용해 배포 창을 견딘다(Q4) |
| C12 | 운영 서버 사본 경로를 확인해야 한다 | `vally-server.service` 본문에는 없으나 드롭인에 설정돼 있을 수 있다 | 운영 서버에서 `VALLY_SCREENER_COPY_PATH`와 `TIKK_API_SCREENER_DB` 모두 `/home/server/vally-data/server/screener-copy.duckdb`로 확인됨(Q2) |
| C13 | 조회 풀이 항상 켜져 있다 | `--query-pool`은 기본 꺼짐이다 | 운영 서버에 `--query-pool` 활성화 확인됨(Q6). 꺼져 있으면 데몬은 `feed_unavailable`로 대기한다 |
| C14 | 마감 뒤 언제든 중단 없이 갱신된다 | `PartOf=vally-collector.service`면 마감 뒤 `collector-restart`가 데몬을 다시 띄운다 | 갱신은 목표일 비교·재조회 큐로 멱등하게 이어진다 |
| C15 | 서버와 데몬이 같은 키로 토큰을 나눠 쓸 수 있다 | 서버가 `TokenFile::held`로 토큰을 쥐므로 같은 키를 쓰면 재발급이 서로를 끊는다 | 자체 키 안을 버리고 조회 풀을 쓴다 |

## 확정된 결정 (Q1~Q7, ADR 0075 E1~E8)

- **Q1 (E1) 실행 위치.** 안 A(`collector screener run`과 `vally-screener.service`, `PartOf=vally-collector.service`)를 택한다. 갱신 코드는 `crates/server/src/screener/`에 두고 `ScreenerFeed` 트레잇으로 공급원을 분리한다.
- **Q2 운영 사본 경로.** 운영 서버의 `VALLY_SCREENER_COPY_PATH`와 `TIKK_API_SCREENER_DB` 모두 `/home/server/vally-data/server/screener-copy.duckdb`임을 확인했다.
- **Q3 (E3·E7) 사본 모드 제어.** 사본 모드(`VALLY_SCREENER_MODE=copy`)에서는 `/api/screener/update`·`/api/screener/cancel`·링크 자동 갱신·실행 중 자동 재조회를 끄고 화면에 상태만 보인다. 수동 제어는 운영자가 `collector screener` CLI로 한다.
- **Q4 (E8) 스키마 버전 창.** `SCHEMA_VERSION`을 올리는 변경은 읽는 쪽(`connect_read_only`)이 직전 판(`SCHEMA_VERSION - 1`)도 열 수 있게 허용해 서버 즉시 배포와 수집기 마감 뒤 교체 사이를 견딘다.
- **Q5 (E7) 읽는 쪽 상태 출처.** 사본 옆 `screener-copy.status.json`(단계 전이 + 30초 심장박동, 원자적 쓰기)으로 `ready`·`stale`·`updating`·`failed`·`not_running`(심장박동 2분 초과)을 보인다.
- **Q6 (E2) 조회 풀 전제.** 운영 서버 감독 데몬에 `--query-pool`이 켜져 있음을 확인했다.
- **Q7 (E6) 관측일 갱신 시각.** 공용 `snapshot-krx`의 그날 마감 판(`closing: true`)이 보이면 즉시 `Normal` 갱신을 시작한다. 마감 뒤 `collector-restart`로 중단돼도 다음 시작의 `update_if_behind`가 이어서 끝낸다.

## 공급원 대응표

| 갱신 단계(`update.rs`) | 기존(`vally-server`) | 데몬(`collector screener run`) |
|---|---|---|
| 종목 목록 `screener_listing()` | 키움 `ka10099` | 공용 `symbols` 판에서 `SymbolsBody::directory()`와 `wire::screener_listing`으로 생성 |
| 관측일 달력 `fetch_calendar` | `BarService` | `query.sock` `GET /api/bars?symbol=코스피&period=day` |
| 달력 이력·지수 `store_index` | 키움 지수 일봉 | `query.sock` `GET /api/bars` 페이지(종가만 사용) |
| 최근 채우기 `recent` | 키움 `ka10095` 약 28회 | 공용 `snapshot-krx` 마감 판(`closing: true`) 행 우선, 판에 없는 종목만 `query.sock` `POST /internal/screener/day-quotes` |
| 이력 받기 `catch_up`·`whole_history`·`refetch`·`backfill` | 키움 `ka10081` | `query.sock` `GET /internal/screener/daily`(차선 고정, `Priority::Background`) |
| `daily_micro` 적재 | 공용 폴더 parquet | 동일 |
| 사본 내보내기 | `Store::export_copy` | 동일(데몬만 수행) |

## 프로세스·CLI·상태·경보 사양

- **명령.**
  - `collector screener run --db <파일> --copy <사본 파일> --data <수집 데이터 폴더> [--state <폴더>] [--telegram <파일>]`
  - `collector screener status [--json] [--state <폴더>]`
  - `collector screener start [--full] [--state <폴더>]`
  - `collector screener cancel|pause|resume [--state <폴더>]`
- **소켓.** `<state>/screener.sock`(권한 600). `query.sock`은 `<state>/query.sock`(감독 데몬 `QUERY_SOCKET_FILE_NAME`)에서 찾는다.
- **잠금.** `<--db>.writer.lock` 배타 잠금. 못 쥐면 종료 코드 2(`RestartPreventExitStatus=2`).
- **상태 JSON 필드.** `state`(`idle`·`updating{phase,done,total,full,origin}`·`failed{error}`·`paused`·`feed_unavailable`), `lastDay`, `needDay`, `refetch{pending,full}`, `lastExport{at,bytes,millis}`, `nextCheckAt`, `copyPath`, `heartbeatAt`.
- **사본 옆 상태 파일.** `<--copy>`의 확장자를 `.status.json`으로 바꾼 `screener-copy.status.json`(원자적 쓰기). 읽는 쪽 `ScreenerStatus.writer`가 `{ state: ready|stale|updating|failed|not_running, at }`를 돌려준다.
- **텔레그램 경보.** 상태 전이 때 한 번 보낸다. 대상은 갱신 실패(인증·한도·저장), 관측일 21:00 목표일 미달, 사본 내보내기 실패, 조회 풀 10분 이상 단절이다. 비정상 종료는 유닛 `ExecStopPost`로 경보한다.

## PR 분할과 트랙

| PR | 트랙 | 내용 | 크기 |
|---|---|---|---|
| D1 | `ops` | [ADR 0075](../adr/0075-screener-store-is-updated-by-the-collector-and-servers-only-read-the-copy.md), 이 플랜, `GLOSSARY.md`("스크리너 쓰는 쪽"·"스크리너 사본 모드") | 문서 |
| S1 | `core` | `screener/feed.rs`에 `ScreenerFeed` 트레잇과 `KiwoomFeed` 분리. `update.rs`가 이음매만 호출(동작 변화 없음) | 중 |
| S2 | `core` | `screener/writer.rs`(`.writer.lock`), `screener/follow.rs`(60초 사본 감시 루프, `shared-reads`에서 이동), `VALLY_SCREENER_MODE`, `app.rs`·`kiwoom/link.rs` 분기, 직전 `SCHEMA_VERSION` 허용(Q4) | 중 |
| Q1 | `sock` | 조회 풀 내부 경로 `GET /internal/screener/daily`·`POST /internal/screener/day-quotes`(`query/screener_answer.rs`·`query/screener_wire.rs`), `QUERY_PATHS` 비포함 | 소 |
| S3 | `core` | `crates/collector/src/screener/` 데몬, `QuerySocketFeed`, 공용 `symbols`·`snapshot-krx` 읽기, 수정주가 감시자, 내보내기, 소켓·상태 파일·텔레그램 | 대 |
| S4 | `core` | `ScreenerStatus.writer` 계약, 상태 파일 읽기, `ts-rs` 생성, 사본 모드 `ScreenerPanel.tsx` 상태 표시·단추 숨김 | 중 |
| D2 | `ops` | `deploy/systemd/vally-screener.service`, `deploy/collector-install`·`collector-restart` 반영, `docs/server-operations.md`·`docs/hoga-collector.md`·`docs/shared-reads.md` 갱신 | 소 |

의존 순서는 D1 뒤 D2, S1 뒤 S2, S2와 Q1 뒤 S3, S3 뒤 S4이며 D2는 S3 병합 뒤에 통합한다.

## 범위 밖

- `vally-server` 은퇴, 운영자 리스너·정문 전환 나머지(`subscribe_whales`, 백테스트·일지 뒷문 종료).
- 스크리너 조건식 판정, 메모리 판 구조, 백테스트([ADR 0061](../adr/0061-backtest-reads-the-screener-memory-edition-and-results-are-a-cache.md)) 변경.
- 증분 사본 내보내기(`COPY FROM DATABASE` 대체). 첫 주 `lastExport.millis`·`bytes` 실측 뒤 필요하면 별도 작업으로 뺀다.
- 한투 기반 저장소 갱신([ADR 0047](../adr/0047-screener-today-summary-falls-back-to-kis-multi-price.md)).
- 재무 수집([ADR 0046](../adr/0046-financials-are-collected-by-the-collector-and-the-server-only-reads-them.md))과 `financials.db`.
- 개발 PC·데스크톱 개인 엔진([ADR 0045](../adr/0045-desktop-app-runs-a-personal-engine-and-the-server-keeps-login-and-shared-data.md))의 스크리너(기본 `writer` 모드 유지).
- 운영자 리스너 시스템 설정 상태판에 데몬 상태 싣기(재무 D8과 같은 후속).

## 검증 기준

### 단위 (`cargo test -p server`, `-p collector`, 합성 transport·가짜 시계)

- **S1.** 기존 `update` 시험이 `KiwoomFeed`로 수정 없이 통과한다. 가짜 `ScreenerFeed`로 `recent`·`refetch`·`backfill`·`store_calendar`가 같은 `Write`를 내는지 대조한다.
- **S2.** `writer` 모드에서 다른 프로세스가 잠금을 쥐면 갱신이 `writer_elsewhere`로 거절된다. `copy` 모드에서 `screener.duckdb`를 열지 않고 사본 `rename` 뒤 다시 열어 `generation`이 오르며, 링크 연결이 `fill_lost_listing`을 부르지 않는다. 사본이 없으면 스크리너만 `not_configured`다. 직전 `SCHEMA_VERSION` 사본도 열린다.
- **Q1.** 합성 transport로 `ka10081` 두 쪽을 이어받기 키와 `lane`으로 받고, 다른 차선으로 이어받기를 주면 거절한다. `day-quotes` 101종목 요청을 거절한다. `/internal/screener/*`가 `QUERY_PATHS`에 없음을 고정한다.
- **S3.** 스냅샷 마감 판 행이 `ka10095` 행과 같은 `Write::Extend`를 만들고 판에 없는 종목만 `day-quotes`로 간다. 감시자가 30% 규칙 종목을 `require_refetch`하고 한도(20종목·60초·하루 3회)를 지킨다. 잠금 실패 시 종료 코드 2, 소켓 권한 600, 상태 파일 원자적 쓰기, 가짜 시계로 마감 판 감지부터 갱신과 내보내기까지 한 사이클을 확인한다.
- **S4.** `ScreenerStatus.writer` 직렬화와 `ts-rs` 생성 일치, 상태 파일 심장박동 2분 초과 시 `not_running`을 확인한다.

### 통합·E2E

- `crates/collector/tests/screener_daemon.rs`: 임시 폴더에 공용 `symbols`·`snapshot-krx` 판을 쓰고 합성 키움을 단 조회 풀 자식을 `query.sock`으로 띄운 뒤 `collector screener run`을 실행해 사본 생성과 `shared-reads`(`Reads`)의 재열기·`lastDay` 표시, 두 번째 `collector screener run`의 종료 코드 2를 확인한다.
- `crates/shared-reads/tests/reads.rs`: 옮긴 감시 루프로 기존 사본 시험이 통과한다.
- E2E(S4): `python3 scripts/web.py check`와 `screener.spec.ts`, `screener-refetch.spec.ts`, `screener-live.spec.ts`, `market-source.spec.ts`, `backtest-from-screen.spec.ts` 및 사본 모드 상태 표시 spec을 통과한다.

## 전환 절차 요약

명령까지 포함한 절차는 [서버 운영 문서](../server-operations.md#스크리너-수집-전환)에 둔다.

1. 전제 확인: 조회 풀 차선 건강(`collector status`), `snapshot-krx` 판 갱신, `VALLY_SCREENER_COPY_PATH`·`TIKK_API_SCREENER_DB` 일치(`/home/server/vally-data/server/screener-copy.duckdb`).
2. `orch deploy`로 서버와 수집기 배포(수집 시간이면 마감 뒤 `.next` 교체 대기).
3. 전환 전 `/api/screener/status`와 고정 조건식 3개의 `/api/screener/run` 결과를 `~/screener-before/`에 저장.
4. 장 마감 뒤 그날 갱신이 끝나고 사본이 최신인지 확인한 다음, `vally-server` 드롭인에 `VALLY_SCREENER_MODE=copy`를 넣고 재시작(RW 잠금 해제, `tikk-api` 무중단).
5. `vally-screener.service` 설치·활성화 후 `collector screener status`의 `idle`·`lastDay` 일치 확인.
6. `collector screener start`로 1회 실행해 `lastExport.at` 갱신과 60초 내 두 서버의 사본 재열기 로그 확인.
7. `~/screener-before/`와 `status.lastDay`·조건식 결과 행 대조.
8. 다음 관측일 마감 판 뒤 자동 갱신, 텔레그램 무경보, 웹 `ready` 표시, 첫 주 `lastExport.millis`·`bytes` 및 `/api/bars` p95 확인.

되돌리기는 `vally-screener.service`를 비활성화하고 `vally-server` 드롭인에서 `VALLY_SCREENER_MODE=copy`를 뺀 뒤 재시작한다. 같은 `screener.duckdb`를 쓰므로 자료는 갈라지지 않는다.
