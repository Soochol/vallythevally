# 스크리너 저장소는 수집기의 별도 프로세스가 갱신하고 서버들은 사본만 읽는다

- (2026-12-06 개정) 스크리너 저장소 쓰는 주체를 `vally-screener.service`로 전환하고 사본 모드 3거래일 무사를 확인하는 것이 운영자 서버 단계 B 정지의 전제 조건이다. [ADR 0087](0087-operators-use-the-front-door-with-read-only-ops-routes-and-ssh-admin-channel.md).

스크리너 일봉 저장소(`screener.duckdb`)는 사용자 키와 무관한 공용 KRX 일봉 사본이다([ADR 0010](0010-screener-reads-a-disk-daily-store.md)). 지금은 `vally-server`가 저장소를 읽기·쓰기로 열어 키움 링크 연결, 수동 요청, 실행 중 수정주가 감지 때 갱신하고 사본을 내보낸다. 서버 PC는 공용 서버이고 사용자 PC는 개인 엔진이 되므로([ADR 0045](0045-desktop-app-runs-a-personal-engine-and-the-server-keeps-login-and-shared-data.md)) 저장소 갱신과 사본 내보내기는 수집기 프로세스가 맡고 `vally-server`와 `tikk-api`는 둘 다 읽기 전용 사본(`screener-copy.duckdb`)만 따라 연다. [ADR 0043](0043-collector-makes-shared-data-and-the-server-only-reads-it.md)의 "공용 자료는 수집기가 만들고 서버는 읽는다"와 [ADR 0046](0046-financials-are-collected-by-the-collector-and-the-server-only-reads-them.md)의 재무 수집 선례를 스크리너 저장소에 적용한 결정이다. 플랜은 [`https://github.com/Soochol/vallythevally/blob/d3f6aca02bca62738092e5b483d9db6dd6cc6dde/docs/plans/screener-collector.md`](https://github.com/Soochol/vallythevally/blob/d3f6aca02bca62738092e5b483d9db6dd6cc6dde/docs/plans/screener-collector.md)이고, 이 ADR은 그 결정 E1~E8을 기록한다.

## 결정

- **갱신은 수집기 바이너리의 별도 프로세스 `collector screener run`이 한다(E1).** 유닛 `vally-screener.service`가 `PartOf=vally-collector.service`로 감독 데몬과 함께 멈추고 다시 뜬다([ADR 0046](0046-financials-are-collected-by-the-collector-and-the-server-only-reads-them.md) D3과 같은 배포 규칙). 수집 시간 안에는 `collector-install`이 새 바이너리와 유닛을 `.next`에 두고, 마감 뒤 `collector-restart`가 감독 데몬을 다시 띄우면 스크리너 프로세스도 새 판으로 뜬다. 갱신 로직은 `crates/server/src/screener/`에 그대로 두고 공급원 이음매(`ScreenerFeed`)만 떼어 `collector`가 구현한다(D2와 같은 원칙).
- **자체 키움·한투 키를 두지 않는다(E2).** 종목 목록은 공용 자료 `symbols` 판에서 읽고(`wire::screener_listing` 재사용), 최근 채우기는 공용 자료 `snapshot-krx` 마감 판(`closing: true`) 행을 우선 쓴다([ADR 0044](0044-screener-reads-the-shared-quote-snapshot.md)). 마감 판에 없는 종목의 최근 시세, 상장일 이력(`ka10081`), 관측일 달력과 지수 일봉은 감독 데몬의 조회 풀(`query.sock`, `--query-pool`)로 받는다. 일봉 이력에는 거래대금(`trde_prica`)이, 최근 시세에는 기준가(`base_pric`)와 거래일(`dt`)이 필요하고 키움 이어받기 키는 차선에 묶이므로, 조회 풀에 내부 경로 두 개(`GET /internal/screener/daily`·`POST /internal/screener/day-quotes`, `lane` 포함, `Priority::Background` 공유 몫)를 더한다. 두 경로는 `shared_reads::QUERY_PATHS`에 넣지 않아 `tikk-api`로 열리지 않는다. 한투 키, `financials.db`, `minute`, `symbol-flow`는 갱신 입력이 아니므로 읽지 않는다. [ADR 0047](0047-screener-today-summary-falls-back-to-kis-multi-price.md)의 "저장소 갱신은 키움만" 규칙을 조회 풀 수집 키로 지킨다.
- **쓰는 쪽은 하나다(E3).** `collector screener run`은 시작할 때 `<DB 경로>.writer.lock`(`server::instance::InstanceLock`)을 배타로 쥐고 못 쥐면 종료 코드 2(`RestartPreventExitStatus=2`)로 끝난다. 그다음 DuckDB를 읽기·쓰기로 열어 파일 잠금을 이중 방어로 둔다. `vally-server`는 `VALLY_SCREENER_MODE`로 갈린다.
  - `writer`(기본, 개발 PC·개인 엔진): 첫 갱신을 띄울 때 `.writer.lock`을 쥐고 프로세스가 끝날 때까지 놓지 않는다. 못 쥐면 갱신을 띄우지 않고 `writer_elsewhere`로 거절한다.
  - `copy`(운영 서버): `screener.duckdb`를 열지 않는다. `VALLY_SCREENER_COPY_PATH`만 읽기 전용으로 열고, 키움 링크 연결 시 `start_screener_update`, `/api/screener/update`·`/api/screener/cancel`, 실행 중 자동 재조회를 끈다. 수동 제어는 운영자가 `collector screener` CLI로 한다.
- **읽는 쪽은 사본 감시 루프로 무중단 추종한다(E4).** 쓰는 쪽은 갱신 성공, 재조회 완료, `daily_micro` 적재 뒤에만 `Store::export_copy`(`staging`에 `COPY FROM DATABASE`로 쓴 뒤 `rename`)로 사본을 원자적으로 바꾼다. 사본 크기·수정 시각을 60초마다 감시해 다시 여는 루프를 `server::screener`로 옮겨 `vally-server`(`copy` 모드)와 `tikk-api`(`shared-reads`)가 같은 코드를 쓴다. 두 프로세스는 읽기 전용 공유 잠금으로 같은 사본(`/home/server/vally-data/server/screener-copy.duckdb`)을 함께 읽는다. 사본이 없을 때 `copy` 모드는 스크리너만 `not_configured`로 두고 서버는 띄운다. 백테스트([ADR 0061](0061-backtest-reads-the-screener-memory-edition-and-results-are-a-cache.md))는 사본에서 올린 같은 메모리 판을 읽으므로 그대로 동작한다.
- **수정주가 감지와 재조회는 데몬이 맡는다(E5).** 장중 공용 `snapshot-krx` 판이 바뀔 때마다 데몬이 `engine::adjustments`로 기준가 30% 규칙을 대조해 걸린 종목을 `require_refetch`하고 `RefetchOnly`를 돌린다. 기존 한도(회당 20종목, 60초 쿨다운, 하루 3회 백오프)를 그대로 따른다. 읽는 쪽은 수정주가를 감지해도 저장소에 쓰지 않고 `refetch_required`만 답한다.
- **갱신 스케줄은 마감 판 즉시 실행을 중심으로 둔다(E6).** 데몬은 네 시점에 움직인다.
  1. 시작 시 `fill_lost_listing`과 `update_if_behind`를 확인한다.
  2. 관측일에 공용 `snapshot-krx`의 그날 마감 판(`closing: true`)이 보이면 즉시 `Normal` 갱신을 시작한다. `PartOf=vally-collector.service`로 마감 뒤 `collector-restart`가 데몬을 다시 띄워도 목표일 비교와 재조회 큐가 멱등하므로 다음 시작에서 이어서 끝낸다.
  3. 매일 07:50(07:45 종목 목록 갱신 뒤)에 한 번 더 확인한다.
  4. 공용 `daily_micro` 판 지문이 바뀌면 적재하고 사본을 내보낸다.
- **운영자는 CLI와 텔레그램으로 제어하고, 읽는 쪽 UI는 상태 파일로 상태를 보인다(E7).** `collector screener status|start [--full]|cancel|pause|resume`이 유닉스 소켓(`<state>/screener.sock`, 권한 600)으로 데몬과 통신한다. 갱신 실패, 관측일 21:00 목표일 미달, 내보내기 실패, 조회 풀 10분 이상 단절은 상태 전이 때 한 번 텔레그램으로 알리고, 비정상 종료는 유닛 `ExecStopPost`로 경보한다. 데몬은 사본 옆 `screener-copy.status.json`을 단계가 바뀔 때와 30초 심장박동마다 원자적으로 쓴다. 읽는 쪽 `GET /api/screener/status`는 이 파일을 읽어 `writer`(`ready`·`stale`·`updating`·`failed`·`not_running`, 심장박동 2분 초과 시 `not_running`)를 싣고, 사본 모드 웹 패널은 갱신 단추 자리에 이 상태를 표시한다.
- **읽는 쪽은 `SCHEMA_VERSION` 직전 판도 연다(E8).** `vally-server`는 배포 즉시 재시작되고 `collector`는 수집 시간 중 `.next`에 머물다 마감 뒤 교체되므로 두 바이너리 사이에 스키마 버전이 한 판 어긋나는 창이 생긴다. `SCHEMA_VERSION`을 올리는 변경은 읽는 쪽(`connect_read_only`)이 현재 판과 직전 판(`SCHEMA_VERSION - 1`)을 함께 열 수 있게 유지한다.

## Considered Options

- **감독 데몬의 자식으로 돌리기**: 데몬 상태 API와 경보를 그대로 쓸 수 있다. 그러나 스크리너 갱신은 휴장일 아침 확인, 수동 전체 재조회, 장중 수정주가 감시처럼 관측일 수집 창 밖에도 살아야 해 관측일마다 띄우고 거두는 자식 모델과 맞지 않는다. 데몬 코드와 줄 JSON 프로토콜이 커지고, DuckDB 대량 쓰기나 panic이 실시간 수집에 영향을 줄 수 있다.
- **별도 바이너리 `vally-screener`로 분리(안 B)**: `server-install`과 함께 즉시 배포되어 스키마 버전 어긋남 창이 없다. 하지만 새 크레이트와 DuckDB 링크가 한 벌 더 생겨 빌드 시간이 늘고, 배포 스크립트와 알림 경로를 따로 관리해야 한다. 키움 호출은 어차피 수집기 `query.sock`에 의존하므로 수집기와 같은 수명·배포 규칙을 쓰고 E8 규칙으로 스키마 창을 막는 편이 단순하다.
- **데몬에 자체 키움 앱키 두기**: 조회 풀 내부 경로가 필요 없다. 그러나 서버 운영자 키와 같은 키를 쓰면 `TokenFile::held` 토큰 재발급이 서로를 끊고, 별도 키를 두면 키·토큰 파일 관리와 한도 예산이 한 벌 더 늘어난다.
- **공개 `/api/bars` 응답에 거래대금을 추가하기**: 조회 풀 내부 경로 없이 기존 경로를 쓸 수 있다. 그러나 공개 HTTP 계약, TypeScript 생성 타입, 웹 차트 캐시까지 바뀌어 범위가 불필요하게 넓어진다.
- **사본 모드 서버에서 `/api/screener/update`를 소켓으로 중계하기**: 기존 웹 갱신 단추를 유지할 수 있다. 그러나 `vally-server` 은퇴 방향과 어긋나고 권한·오류 매핑 경로가 하나 더 남는다. 운영자는 `collector screener` CLI를 쓰고 화면은 상태만 보이는 쪽이 단순하다.
- **상태 파일 없이 저장 자료만으로 상태 표시하기**: `ADR 0046` D9처럼 파일이 하나 줄지만, 읽는 쪽이 갱신 중(`updating`)과 데몬 정지(`not_running`)를 구분하지 못한다.

## Consequences

- 사본 모드의 `vally-server`와 `tikk-api`에는 스크리너 수동 갱신·취소 단추가 없다. 운영자는 `collector screener` CLI로 제어한다.
- 스크리너 갱신 코드 수정은 감독 데몬과 같이 수집 시간에는 `.next`에 머물고 마감 뒤 적용된다.
- 감독 데몬의 `--query-pool`이 꺼져 있거나 조회 풀이 끊기면 데몬은 `feed_unavailable` 상태로 멈추고 10분 뒤 텔레그램 경보를 보낸다. 조회 풀은 운영 전제 조건이다.
- `SCHEMA_VERSION`을 올릴 때는 직전 판 호환 읽기를 함께 유지해야 하며, 두 판을 건너뛰는 연속 변경은 마감 뒤 수집기 교체 이후에 올린다.
- `export_copy`는 매번 `COPY FROM DATABASE` 전체 복사 후 `rename`이다. 증분 내보내기는 다루지 않고, 상태의 `lastExport.bytes`·`millis`로 실측한 뒤 필요하면 별도 작업으로 분리한다.
- 전환 중 갱신이 비는 창은 서버를 사본 모드로 바꾼 뒤 데몬을 켜기까지 몇 분이며 장 밖에 진행한다. 전환과 롤백 절차는 [서버 운영 문서](../server-operations.md#스크리너-수집-전환)에 둔다.
