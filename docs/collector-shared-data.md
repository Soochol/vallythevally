# 공용 자료 파일

수집 데몬이 공용 자료를 파일로 쓰고 `vally-server`가 읽는다. 결정은 [ADR 0043](adr/0043-collector-makes-shared-data-and-the-server-only-reads-it.md)에 있다. 형식 타입과 쓰기 함수는 `shared-data` 크레이트(`crates/shared-data/src/`)에 있고, 수집기는 그 타입으로 쓴다.

## 서버 설정

| 변수 | 뜻 |
|---|---|
| `VALLY_SHARED_DATA_DIR` | 자료 폴더. 절대 경로여야 한다. 없으면 서버는 공용 자료 폴링을 켜지 않고, 수집 거래원 당일 흐름은 `<VALLY_HOGA_DATA_DIR>/shared`를 쓴다. |
| `VALLY_SHARED_DATA_POLL_MILLIS` | 폴링 간격. 기본 1000. 1 이상의 정수. |
| `VALLY_SCREENER_SNAPSHOT_STALE_SECS` | 장중 스크리너가 받아들이는 스냅샷 나이 한도(초). 기본 120. 1 이상의 정수. 넘으면 실행이 `stale_data`로 실패한다. |

서버는 간격마다 종류 폴더에서 관측일이 가장 늦은 파일을 `stat`으로 보고, 지난번과 바뀐 파일만 블로킹 스레드에서 읽어 메모리 판을 바꿔 끼운다. 요청은 메모리 판만 읽는다. 읽지 못한 파일(깨짐, 모르는 형식 버전, 폴더와 다른 종류)은 이전 판을 두고 종류별 오류 수를 센다. 같은 파일 버전은 오류를 한 번만 센다.

## 파일 형식

한 파일 자료는 `{"header": {...}, "body": {...}}` JSON 하나다. 덧붙이는 자료는 JSONL이고 첫 줄이 머리(`header` 객체 자체), 이후 한 줄에 항목 하나다.

머리 칸(camelCase):

| 칸 | 뜻 |
|---|---|
| `formatVersion` | 형식 버전. 지금 1. 읽는 쪽은 아는 버전만 읽는다. |
| `kind` | 자료 종류(닫힌 열거형). |
| `observationDate` | 관측일 `YYYYMMDD`. |
| `asOf` | 자료의 기준 시각, Unix 초. 판의 나이는 지금 − `asOf`다. |
| `writtenAt` | 쓴 시각, Unix 초. |
| `sources` | 받은 키 이름과 증권사(`kiwoom`·`kis`) 목록. |

## 쓰는 규칙

- 한 파일 자료(`write_snapshot`): 같은 폴더의 임시 파일(`.<이름>.tmp-<pid>`)에 쓰고 `fsync` 뒤 rename한다. 읽는 쪽은 `<YYYYMMDD>.json`만 본다.
- 수집기가 쓰는 JSONL(덧붙이는 자료, `usage/`, 사건 기록)에는 빈 줄을 쓰지 않는다. 줄마다 줄바꿈 하나로 끝난다.
- 덧붙이는 자료(`FeedWriter`): 한 줄을 한 번의 쓰기로 보낸다. 다시 열 때 줄바꿈 없이 끝난 꼬리는 잘라 낸다. 읽는 쪽은 지난번 위치부터 읽고 줄바꿈이 없는 마지막 줄은 다음에 읽는다. 관측일 파일이 바뀌면 처음부터 읽는다. 파일이 줄었어도 처음부터 읽는다.

## 키 배정표

데몬이 어느 `rest` 키가 어느 일을 받을지 정하는 설정 파일이다(`collector supervise --shared-config <경로>`, 기본 `~/.config/vally/collector-shared.json`). 데몬은 뜰 때와 매일 07:35 계획 때 읽는다. 읽지 못하거나 검사에 걸리면 직전에 읽은 배정(직전 사본은 `<--data>/plan/shared-assignment.last.json`)을 쓰고 상태 API에 `stage_failed` 경보를 낸다. 바뀐 배정은 다음 관측일 자식부터 쓴다. 장중에는 읽지 않는다.

공용 자료 일이 꺼져 있으면 상태 API의 `shared_jobs`가 `{"state": "off", "reason": …}`로 그 이유를 보인다(`crates/collector/src/supervise/status.rs`). 아래 셋은 설정을 빠뜨린 것이므로 경고한다. 데몬이 뜨자마자 로그에 한 줄을 남기고, 꺼져 있는 동안 상태 API `alerts`에 `shared_jobs_off` 한 줄을 둔다(경보 200개 상한에 밀리지 않는다). 텔레그램은 관측일 계획 시각(07:35. 그 뒤에 뜬 데몬은 아침 판단 직후)의 판정에서 처음 꺼졌을 때 한 번 보낸다. 밤에 뜬 데몬의 판정은 텔레그램으로 보내지 않아 야간 지연 경고로 미뤄지지 않고, 다음 관측일 계획 때 경로와 이유가 담긴 경고로 나간다. 날이 바뀌거나 데몬이 다시 떠도 같은 경고를 다시 보내지 않는다. 실제로 켜지면 복구 알림을 한 번 보내고, `jobs`를 비워 일부러 끄면 알림 없이 경고를 정리한다.

| `reason` | 뜻 | 경고 |
|---|---|---|
| `no_file` | 파일이 없다 | `--shared-config`로 경로를 준 때만. systemd 유닛(`vally-collector.service`)은 늘 준다. 기본 경로를 쓰는 손 실행은 지금처럼 조용히 끈다 |
| `unusable` | 읽지 못했거나 검사에 걸렸고 직전 배정도 없다 | 늘 |
| `no_rest_keys` | 파일은 있으나 키 목록에 활성 `rest` 키가 없어 배정할 수 없다(키 목록 형식 버전 1에는 `rest` 키가 없다) | 늘 |
| `no_jobs` | 파일의 `jobs`가 비어 있다. 일부러 끈 것으로 본다 | 없음 |

배포 검사도 같은 판정을 쓴다. `collector shared-check --keys <키 목록> [--shared-config <경로>] [--state <폴더>]`가 배정표와 키 목록을 읽고 켜졌으면 `공용 자료 일 켜짐: 일 N개`, 꺼졌으면 `공용 자료 일 꺼짐(<reason>): …` 한 줄을 낸다. 경고할 때만 종료 코드 1이고, 직전 사본은 읽지도 쓰지도 않는다. `collector-restart --check`(설치 단계가 부르는 판정)는 판정 줄 뒤에 이것을 불러 경고를 stderr에 한 줄로 남긴다. 판정 결과와 종료 코드는 바꾸지 않는다. 실시간 수집의 배포를 공용 자료 설정 때문에 막지 않기 위해서다. 경로는 유닛과 같은 `VALLY_KEYS`·`VALLY_SHARED_CONFIG`·`VALLY_STATE`(기본 `~/.config/vally/collector-keys.json`, `~/.config/vally/collector-shared.json`, `~/.local/state/vallythevally/collector`)다.

```json
{"version": 1,
 "keys": {"rest-01": {"total_per_second": 5}},
 "jobs": {"probe": {"keys": ["rest-01", "rest-02"], "period_secs": 30, "options": {"calls_per_tr": 4}}}}
```

- `jobs`의 이름은 닫힌 열거형이다(`crates/collector/src/shared/mod.rs`의 `JobName`). 지금은 시험용 `probe`와 `snapshot`, `kiwoom_themes`, `overview`, `intraday_samples`, `market_flow_days`, `rankings`다. 뒤 작업이 자기 일을 한 줄씩 더한다.
- 일마다 `keys`(순서가 우선순위), `period_secs`(1 이상, 없으면 일의 기본값. `rankings`는 10), `options`(일이 정하는 선택값, 없으면 일의 기본값)를 둔다. `keys`의 키는 모두 활성 `rest` 키여야 하고 그 일이 받는 증권사여야 한다. 같은 키를 두 번 적을 수 없다.
- 같은 일에 키가 여럿이면 일이 나눌 단위를 키 수로 나눠 그 키들이 동시에 부른다. 키 `i`가 단위 `u`를 `u % 키 수 == i`일 때 맡는다. 키 하나가 멈추면(재시작 한도, 8050 등) 남은 키들이 몫을 다시 나눠 갖는다. 마지막 키까지 멈추면 그 일은 서고 상태 API에 경보가 난다.
- `keys.<이름>.total_per_second`(선택)를 적으면 그 키의 `KiwoomRest` 합계 창을 그 값으로 켜서 모든 TR의 1초 전송 합계가 그 값을 넘지 않게 한다. 적지 않으면 TR별 창(5)만 지킨다.
- 모르는 칸, 모르는 일 이름, `rest`가 아닌 키, 키 목록에 없는 키, 0인 주기·한도, 일이 받지 않는 선택값은 읽기 오류다.
- 데몬은 배정표에 든 `rest` 키마다 공용 자료 자식(`collector shared --child`) 하나를 띄운다. 어느 일에도 든 적 없는 `rest` 키는 띄우지 않는다.
- `keys`에 `"pool"`만 적으면 그 일은 조회 풀(`collector supervise --query-pool`이 띄운 `collector query --child`)에서 키움 수집 키의 차선들로 돈다([ADR 0043](adr/0043-collector-makes-shared-data-and-the-server-only-reads-it.md)). 조각은 하나이고 `rest` 키와 섞어 적을 수 없다. 키움을 받는 일은 모두 받는다(키움을 받지 않는 일에 적으면 읽기 오류다). 순위의 연속조회는 다음 키를 준 차선에서만 잇는다. 데몬은 07:55에 그날 일을 조회 풀에 넘긴다. 그날 배정에 `"pool"` 일이 없으면 빈 배정을 넘겨 전날 일을 멈춘다. `--query-pool`이 꺼져 있으면 그 일은 돌지 않고 `stage_failed` 경보가 난다. 자료 머리말의 키 이름은 `query-pool`이다. 조회 풀이 받는 원천의 상태는 `query.sock` 응답 머리말 `x-tikk-source-health: kiwoom=<up|suspect|outage|probing|recovering>`로 알린다. 상태를 모르는 동안은 머리말이 없고, 읽는 쪽은 없음을 모름으로 본다.

```json
{"version": 1,
 "jobs": {"snapshot": {"keys": ["pool"]},
          "rankings": {"keys": ["rest-01"]}}}
```

## 키별 TR 사용량

공용 자료 자식과 데몬의 REST(예비 키가 아침 목록·마감 뒤 대조에 쓰는 세션)가 1분마다 키·TR별 사용량을 `<--data>/usage/<YYYYMMDD>.jsonl`에 한 줄씩 덧붙인다. 날짜는 그 1분이 시작한 KST 날짜다. 한 줄은 한 번의 쓰기로 가고 빈 줄은 쓰지 않는다. 자식은 1분이 끝나면(키움 REST의 1분 카운터가 닫힐 때) 사건 `usage`로 데몬에 알리고, 파일은 데몬이 쓴다. 보낸 것이 없는 분은 쓰지 않는다. 일을 바꾸는 중이라 끝나지 못한 1분은 남지 않는다.

TR 줄:

```json
{"v":1,"at":"2026-11-18T09:01:00+09:00","key":"rest-01","broker":"kiwoom","scope":"tr","tr":"ka10095","sent":12,"rate_limited":1,"resent":1,"max_wait_ms":1050,"max_per_second":5}
```

키 줄(그 분에 TR 줄이 하나라도 있으면 한 줄):

```json
{"v":1,"at":"2026-11-18T09:01:00+09:00","key":"rest-01","broker":"kiwoom","scope":"key","max_per_second":7}
```

- `sent`는 보낸 요청 수(다시 보낸 것 포함), `rate_limited`는 제한 응답(429 등)을 받은 수, `resent`는 제한 응답 뒤 다시 보낸 수, `max_wait_ms`는 TR 창이 비기를 기다린 가장 긴 시간, `max_per_second`는 최근 1초(창 길이 1.05초) 전송 수의 최댓값이다.
- 키 줄의 `max_per_second`는 모든 TR(토큰 발급 제외)의 최근 1초 전송 합계의 최댓값이다. 합계 창이 꺼져 있어도 센다.
- **한도 확인**: ADR 0035의 미확인 사항("초당 5회"가 키 하나의 TR 합계인지)은 `total_per_second` 없이 한 키에 TR이 다른 일 둘을 함께 배정한 관측일 하루의 줄로 가린다.
  - 키 줄 `max_per_second`가 5를 넘은 분에 TR마다 `max_per_second`가 5 이하인데 `rate_limited`가 나면 합계 한도다. 그때는 `rest` 키마다 `total_per_second: 5`를 켜고 일을 키마다 하나씩 둔다.
  - 키 줄이 5를 넘었는데 `rate_limited`가 0이면 TR이 독립이다. 한 키에 TR이 다른 일 여럿을 둘 수 있다.
  - `crates/collector/src/shared/usage.rs`의 `judge_limit`이 이 규칙이다. 확인하기 전에는 `total_per_second: 5`를 켠 배정으로 돈다.

## 오늘 시세 스냅샷 (`snapshot`)

전 종목 오늘 시세를 거래소마다 한 판씩 받아 최신 하나만 덮어쓴다.

- 시각: 관측일 08:00부터 KST :00·:30에 한 판씩 받는다. 20:00 이전 마지막 판은 19:59:30이다. 20:00 뒤 20:00:30에 한 번 더 받아 마감 시세(`closing: true`)로 두고, 다음 관측일 첫 판까지 그대로 둔다. 일은 데몬이 관측일 자식에게 배정할 때만 돌아서 휴장일·주말에는 받지 않는다. 새 관측일의 첫 판을 쓴 뒤 지난 관측일 파일을 지운다.
- 대상: 그날 데몬이 받은 `ka10099`의 모든 행(ETF·ETN 포함, 서버 종목 목록과 같은 분류). 데몬이 아침 목록을 받을 때 `<--data>/listing/<YYYYMMDD>.json`에 종목 코드와 NXT 거래 여부(`nxtEnable == "Y"`)를 남기고 최근 3일 것만 둔다. 일은 그날 파일을 읽고, 없으면 가장 가까운 이전 날 것을 읽는다. 이전 날 것을 쓰는 동안에도 판마다 그날 파일이 생겼는지 보고, 생기면 그 목록으로 바꾼다. 둘 다 없으면 호출 없이 실패한다. 이 파일은 공용 자료 폴더가 데이터 폴더 바로 아래 `shared`일 때(기본값) 찾는다.
- 호출: 거래소마다 `ka10095`(100종목 묶음, 통합은 `_AL`, NXT는 `_NX` 접미사, NXT는 NXT 거래 종목만)와 코스피·코스닥 종합지수 `ka20003` 각 1회. 호출 수는 판마다 (종목 수 ÷ 100 올림) × 2 + (NXT 종목 수 ÷ 100 올림) + 2다(거래소 셋 기준).
- 키가 여럿이면 거래소 순서로 늘어놓은 묶음(지수 둘은 맨 끝)을 번호 `u`가 `u % 키 수 == 슬라이스`인 키가 맡는다. 키는 서로 다른 프로세스라 각자 `<공용 자료 폴더>/snapshot-parts/<날짜>.<판 시각>.<슬라이스>-<키 수>.json`에 조각을 쓰고, 마지막 조각을 쓴 키가 조각을 모아 거래소별 파일을 쓴다. 두 키가 동시에 모아도 같은 내용이다.
- 한 묶음이라도 실패하면 그 키는 조각을 쓰지 않아 그 판은 만들어지지 않고 이전 판이 남는다. 모든 거래소·키의 응답을 합쳐 읽히는 행이 하나도 없거나(조각을 모으는 키가 판정하고 이전 판을 둔다) ka20003 응답에 종합지수 행이 없는 것도 실패다. 그날 목록 파일을 읽지 못하면 이미 읽은 목록으로 계속 돈다. 일의 `failures()`와 일 통계의 마지막 오류에 남는다. 정상 응답에서 일부 종목 행이 빠지거나 읽히지 않으면 본문 `missing`에 센다.
- 선택값: `options.venues`(기본 `["krx","combined","nxt"]`)로 받을 거래소를 고른다. 모르는 칸·중복·빈 목록은 읽기 오류다.
- 본문(`SnapshotBody`): `closing`, `requested`(요청한 종목 수), `missing`, `stocks`(종목 행), `indices`(종합지수 행. 세 파일에 같다). 종목 행은 `code`, `day`(응답 날짜), `currentWon`, `baseWon`, `openWon`, `highWon`, `lowWon`, `volume`, `tradedMillionWon`, `tradedAt`(체결 시각, Unix 초. 없으면 null)이고 가격은 원 단위 양수다. 머리 `asOf`는 마지막 조각을 마친 시각이다.

## 폴더 배치

`<VALLY_SHARED_DATA_DIR>/<종류 폴더>/<관측일>.<확장자>`다. 뒤 작업이 자기 줄을 더한다.

| 종류 | 폴더 | 한 파일(`.json`) | 덧붙임(`.jsonl`) | 본문 |
|---|---|---|---|---|
| `probe` (시험용) | `probe/` | `probe/<YYYYMMDD>.json` | `probe/<YYYYMMDD>.jsonl` | `ProbeBody`, `ProbeItem` |
| `snapshotKrx` | `snapshot-krx/` | `snapshot-krx/<YYYYMMDD>.json` | | `SnapshotBody` |
| `snapshotCombined` | `snapshot-combined/` | `snapshot-combined/<YYYYMMDD>.json` | | `SnapshotBody` |
| `snapshotNxt` | `snapshot-nxt/` | `snapshot-nxt/<YYYYMMDD>.json` | | `SnapshotBody` |
| `minute` (1분봉) | `minute/<YYYYMMDD>/` | | `minute/<YYYYMMDD>/<키 이름>.jsonl` | `MinuteBar` |
| `minuteClosed` (닫힌 분봉) | `minute-closed/<YYYYMMDD>/` | `minute-closed/<YYYYMMDD>/<주기>.bin`, `<주기>.quote.bin` | | `ClosedDayBars`, `ClosedDayQuotes` |
| `quoteMinutes` (분 호가) | `quote-minutes/<YYYYMMDD>/`, `quote-minutes-live/<YYYYMMDD>/` | `quote-minutes/<YYYYMMDD>/<종목>.json.gz`, `quote-minutes-live/<YYYYMMDD>/<키 이름>/_current.json` | `quote-minutes-live/<YYYYMMDD>/<키 이름>/<종목>.jsonl`, `_gaps.jsonl` | `ClosedQuotes`, `CurrentQuotes`, `QuoteMinute` |
| `quoteCellLive` (장중 호가 요약) | `quote-cell-live/<YYYYMMDD>/` | `quote-cell-live/<YYYYMMDD>/<키 이름>/_current.json` | `quote-cell-live/<YYYYMMDD>/<키 이름>.jsonl` | `CurrentQuoteCells`, `QuoteCellFeedLine` |
| `tradeMinute` (1분 체결) | `trade-minute/<YYYYMMDD>/` | | `trade-minute/<YYYYMMDD>/<키 이름>/<종목코드>.jsonl` | `TradeMinuteLine` |
| 고래 체결 (`whales`) | `whales/<YYYYMMDD>/` | | `whales/<YYYYMMDD>/<키 이름>.jsonl` | `WhaleLogRecord` |
| 종목 흐름 (`symbol-flow`) | `symbol-flow/<YYYYMMDD>/` | | `symbol-flow/<YYYYMMDD>/<타입>/<종목코드>/<키 이름>.flow`, `links/<키 이름>.jsonl` | `FlowDescription`, `FlowRow` |
| `marketOverview` | `market-overview/` | `market-overview/<YYYYMMDD>.json` | | `OverviewBody`, `MadeCard` |
| `kiwoomThemes` | `kiwoom-themes/` | `kiwoom-themes/<YYYYMMDD>.json` | | `ThemesBody`, `ThemeEntry` |
| `symbols` (종목 사전) | `symbols/` | `symbols/<YYYYMMDD>.json` | | `SymbolsBody`, `ListedRow` |

날짜별 자료가 아닌 종목 로고는 `symbol-logos/`에 따로 둔다(`crates/collector/src/logo/`).

## 종목 사전 (`symbols`)

공용 자료 일 `symbols`(키움 `rest` 키)가 관측일마다 07:30 뒤 한 번 키움 `ka10099`(거래소·코스닥)로 전체 종목 행을 받아 `symbols/<YYYYMMDD>.json`에 쓴다. 본문은 행을 원문 글자 그대로 담는다(`ListedRow`: `code`, `name`, `marketCode`, `companyClassName`, `nxtEnable`, `regDay`, `auditInfo`, `state`, `listCount`. `state` 열이 없는 파일은 빈 글자로 읽는다). 읽는 쪽은 `server::symbols::directory_of_body`로 서버와 같은 분류(`domain::classify`)를 거쳐 종목 사전을 만든다. 서버의 키움 종목 목록도 같은 함수(`directory_of`)를 쓴다. 오늘 파일이 있으면 다시 받지 않고, 받지 못하면 5분 뒤 다시 묻는다. 연속조회가 쪽 한도에서 잘렸거나 가장 최근 파일보다 3%를 넘게 줄었으면(종목 목록 파일과 같은 기준) 쓰지 않고 5분 뒤 다시 묻는다. 증권사 키 없이 종목 검색·조회를 하는 공용 읽기(`crates/shared-reads/`)가 이 파일을 쓴다.

## 1분봉

`collect` 자식이 받은 실시간 `0B`(종목 체결)와 `0J`(업종 지수)로 1분봉을 만들어 5초마다 `<공용 자료 폴더>/minute/<YYYYMMDD>/<키 이름>.jsonl`에 덧붙인다. 데몬은 자식을 `collect --child --key <이름> --data <폴더> --shared <공용 자료 폴더>`로 띄운다. `--shared`가 없으면 집계하지 않는다. 형식과 합치기 함수는 `crates/shared-data/src/minute.rs`, 집계는 `crates/collector/src/shared/minute/`에 있다.

줄(camelCase, 첫 줄은 `kind: "minute"` 머리):

```json
{"symbol":"005930","instrument":"stock","venue":"krx","minute":540,"open":70000.0,"high":71000.0,"low":69900.0,"close":69900.0,"volume":14,"value":980850,"trades":4,"firstSec":32401,"lastSec":32459}
```

- `instrument`는 `stock`·`index`다. 종목 `symbol`은 등록 글자에서 `_AL`을 뗀 코드, 지수는 업종 코드(`001` 등)다. `venue`는 종목만 갖고 `krx`·`nxt`·`combined`(통합)다. 지수 줄에는 `venue`가 없다.
- `minute`는 KST 자정부터의 분(09:00 → 540)이고 체결 시각 `f20`(HHMMSS)으로 정한다. 날짜는 받은 시각의 KST 날짜다.
- 종목 체결은 `f10`(현재가, 부호 뗌), `f15`(체결량, 부호 뗌)로 센다. `volume`은 체결량의 합, `value`는 체결가 × 체결량의 합, `trades`는 체결 수다. `f15`가 0인 항목은 체결이 아니라 건너뛴다. 거래소는 `f9081`(`KRX`·`NXT`)로 가르고 통합 봉은 둘과 거래소를 알 수 없는 체결을 모두 합친다.
- 지수는 `f10`을 가격으로, `f15`를 거래량으로 센다. `value`는 `f14`(누적거래대금)가 직전 체결보다 늘어난 만큼의 합이다. 자식을 다시 띄운 뒤 첫 체결의 증가분과 `f14`가 없는 체결은 0으로 센다.
- `open`은 `firstSec`가 가장 이른 체결, `close`는 `lastSec`가 가장 늦은 체결의 값이다. 같은 초에는 `open`은 먼저, `close`는 나중에 온 체결이다. `firstSec`·`lastSec`는 KST 자정부터의 초다.
- 같은 (종목, 거래소, 분)의 뒤 줄이 앞 줄을 대신한다. 5초마다 그 사이 바뀐 봉(진행 중인 봉 포함)만 덧붙고, 바뀐 것이 없으면 아무것도 쓰지 않는다. 줄은 분, 종목, 거래소 순으로 쓴다.
- 자식이 다시 뜨면 그날 파일을 읽어 가장 늦은 분에서 5분 안의 봉부터 이어 센다. 그보다 5분 넘게 늦게 온 체결은 세지 않고 `too_late`로 센다.
- 인계로 종목이 다른 키로 옮겨 가면 새 키의 파일에 그때부터 쌓인다. 두 파일에 나뉜 같은 분은 `MinuteBar::merged_with`로 합친다. 받는 쪽을 이른 쪽으로 보고, 시가는 `firstSec`가 더 이른 쪽, 종가는 `lastSec`가 더 늦은(같으면 인수로 받은 뒤쪽) 쪽, 고가·저가는 극값, 양·대금·체결 수는 합이다. 키가 다른 봉은 합치지 않는다(`None`).
- 집계는 원문 쓰기와 다른 작업에서 돈다. 세션은 `0B`·`0J`를 담은 프레임을 가득 차지 않은 큐(16,384개)에 `try_send`로만 넘기고, 큐가 차면 그 프레임을 집계 쪽이 버리고 `dropped`로 센다. 원문 쓰기는 늦어지지 않는다. 누계(`ticks`, `lines`, `dropped`, `skipped`, `unreadable`, `too_late`, `store_errors`)는 1분마다 로그 `분봉 집계 누계`로 남는다(`unreadable`은 프레임이 JSON이 아니거나 `data`가 배열이 아닐 때, `skipped`는 `data` 안 개별 항목·필드 오류나 항목 규칙 불일치로 건너뛸 때 1씩 오른다). 파일에 쓰지 못하면 바뀐 봉을 그대로 두고 다음 5초에 다시 쓴다. 집계의 오류는 세션을 멈추지 않는다.
- 하루 파일 크기는 진행 중인 봉이 5초마다 한 줄씩 다시 쓰이므로 체결이 잦은 종목일수록 크다. 읽는 쪽은 지난번 위치부터 읽고 같은 키의 뒤 줄을 앞 줄 대신 쓴다.

## 닫힌 분봉 (`minuteClosed`)

장 마감 뒤 그날의 `minute/<YYYYMMDD>/*.jsonl`을 주기별 이진 판으로 접어 `<공용 자료 폴더>/minute-closed/<YYYYMMDD>/<주기>.bin`에 쓴다. 형식·집계·읽기는 `crates/shared-data/src/minute_closed.rs`, 마감·보충·정리는 `crates/collector/src/shared/minute/archive.rs`에 있다. 요청 때만 읽으므로 `SharedData::poll_once`에는 넣지 않는다.

- **대상과 집계**: `instrument == "stock"`이고 `venue == "krx"`인 KRX 종목 1분봉만 모은다(NXT·통합·지수는 제외). 파일마다 `(종목, 분)`의 마지막 줄만 취하고, 여러 키 파일에 나뉜 같은 분은 `MinuteBar::merged_with`로 합친다. `minute >= 1440`, `volume <= 0`, 유한하지 않거나 양수가 아니거나 `u32` 범위를 넘는 가격은 건너뛴다. 가격은 반올림해 `u32`로 맞추고, 음수 거래대금은 0으로 자른다. 주기 `N`분(1·3·5·10·15·30·60)은 `minute - (minute % N)` 구간으로 오름차순 집계하며, 유효 봉이 없는 종목은 뺀다.
- **이진 형식(`VMB1`, 리틀엔디언)**:
  - 32바이트 고정 머리: 매직 `VMB1`(4B), `format_version`(u32, 지금 1), `date`(u32 `YYYYMMDD`), `period_minutes`(u16), `volume_width`(u8, `4`=u32 또는 `8`=u64), `reserved`(u8, 0), `stock_count`(u32), `bar_count`(u32), `written_at`(i64 Unix 초). 모든 봉 거래량이 `u32::MAX` 이하면 4바이트, 하나라도 넘으면 8바이트 거래량 열을 쓴다.
  - 종목 표: `stock_count`개의 `(code_len: u8, UTF-8 코드)`(오름차순·중복 없음·비지 않음).
  - 오프셋: `[u32; stock_count + 1]`(`offsets[0] == 0`, 단조 증가, 끝값 `bar_count`).
  - 열 데이터(각 `bar_count`개): `minutes: [u16]`, `open: [u32]`, `high: [u32]`, `low: [u32]`, `close: [u32]`, `volume: [u32 | u64]`, `value: [u64]`.
  - 읽는 쪽(`decode_day`)은 할당 전에 길이를 먼저 검사해 잘림·꼬리 바이트·범위 넘침·시각 정렬/주기 어긋남·잘못된 OHLC를 거절한다.
- **마감·원자적 게시·잠금**:
  - 모든 마감·보충·정리는 `minute-closed/.lock`에 배타 `flock`(`ArchiveLock`)을 잡아 여러 `collect` 자식과 호가 요약 sidecar(`<주기>.quote.bin`, `ClosedDayQuotes`) 게시가 경합하지 않게 한다.
  - 유효한 KRX 종목 1분봉이 하나도 없는 날은 빈 `minute-closed/<YYYYMMDD>` 폴더를 만들지 않는다(휴장일이나 지수 전용 자료가 1분봉 2일 보관 창을 차지하지 않게 한다).
  - 7개 주기 파일을 `minute-closed/.<YYYYMMDD>.tmp-<pid>`에 모두 쓰고 `fsync`한 뒤 `swap_directory`(교체 접미사 `.old-`)로 `minute-closed/<YYYYMMDD>`에 원자적으로 게시한다. 같은 날의 `<주기>.quote.bin` 형식과 규칙은 아래 `호가 요약` 절을 따른다.
  - `Aggregator`는 KST 20:00 이후(`CLOSE_AFTER_MS_OF_DAY`) 첫 flush 또는 종료 때 그날을 닫고, 20:00 뒤에 늦은 체결이 오면 다시 닫아 덮어쓴다. 날짜가 넘어갈 때도 이전 날을 먼저 닫은 뒤 새 날을 연다.
  - 새 날을 열 때(`open_day`) 중단된 교체 폴더와 낡은 `.tmp-*`를 정리하고, `minute/`와 `minute-closed/` 합집합의 최근 111일 창 안에서 아직 닫히지 않은 지난 날(`day < today`)을 오름차순으로 보충 마감한다.
- **보관과 정리**:
  - 주기별 보관 일수(각 주기에서 최근 N거래일만 유지하고 오래된 `<주기>.bin`과 `<주기>.quote.bin`을 함께 삭제한다. `.bin`과 `.quote.bin`이 하나도 남지 않은 날짜 폴더를 삭제한다):

| 주기 | 파일 | 보관 일수 | 대략 봉 수 |
|---|---|---|---|
| 1분 | `1m.bin` | 2일 | 762 |
| 3분 | `3m.bin` | 6일 | 768 |
| 5분 | `5m.bin` | 10일 | 770 |
| 10분 | `10m.bin` | 20일 | 780 |
| 15분 | `15m.bin` | 29일 | 783 |
| 30분 | `30m.bin` | 56일 | 784 |
| 60분 | `60m.bin` | 111일 | 777 |

  - `minute/<YYYYMMDD>` JSONL 폴더는 오늘과 최근 6개 지난 날(합계 7일)을 유지한다. 그보다 오래된 지난 날(`day < today`)은 이미 `minute-closed/<YYYYMMDD>`가 있거나, 닫힌 날이 111일 이상이고 가장 오래된 닫힌 날보다 앞선 날일 때만 지운다. 닫히지 않은 최근 날과 비날짜 항목은 지우지 않는다.
- **서버 읽기(`minute_closed.rs`)**: `available_days`, `read_day`, `read_period`, `read_period_before`를 제공한다. `read_period`와 `read_period_before`는 주기별 보관 일수 안에서 오름차순으로 읽으며, 깨진 파일이나 경로와 날짜·주기가 다른 파일은 경고 로그를 남기고 건너뛴 뒤 `skipped_corrupt`에 센다.

## 분 호가 (`quoteMinutes`)

수집기가 한 종목의 1분 동안 받은 10호가를 줄여 장중 파일과 닫힌 날 파일로 쓰고, 서버는 요청한 날짜·종목만 읽는다([ADR 0050](adr/0050-quote-minutes-are-shared-data-made-by-the-collector.md)). 형식·집계·쓰기·읽기는 `crates/shared-data/src/quote_minutes/`에 있다. 760종목 하루치를 메모리에 올리지 않으므로 `SharedData::poll_once`에는 넣지 않는다.

- 장중(`quote-minutes-live/<YYYYMMDD>/<키 이름>/`):
  - `<종목>.jsonl`: 끝난 분을 한 줄씩 덧붙인다(`FeedWriter`, 머리 `kind: "quoteMinutes"`). 종목 파일은 처음 쓸 때 연다.
  - `_gaps.jsonl`: 그 키의 끊긴 구간 `[fromSec, toSec]`을 한 줄씩 덧붙인다(`FeedWriter`, 머리 `kind: "quoteMinutes"`).
  - `_current.json`: 진행 중인 분 묶음(`CurrentQuotes`: `{"minutes": {"<종목>": QuoteMinute}}`)을 `write_snapshot_at`으로 덮어쓴다.
- 닫힌 날(`quote-minutes/<YYYYMMDD>/`):
  - `<종목>.json.gz`: `Envelope<ClosedQuotes>`(`{"minutes": [...], "gaps": [[fromSec, toSec], ...]}`)를 gzip으로 압축해 쓴다. 쓰는 쪽이 `.tmp` 폴더에 다 쓴 뒤 rename으로 바꿔 끼운다.
- 항목(`QuoteMinute`, camelCase): `minute`(KST 자정부터의 분), `closeSec`(마지막 호가 시각, KST 자정부터의 초), `singlePrice`(마지막 호가가 단일가 호가인지), `combined`·`krx`·`nxt`(`VenueQuote`: `close`, `peak`, `priceMax`). 각 사다리(`Ladder`)는 `asks`(매도, 낮은 가격부터)·`bids`(매수, 높은 가격부터)이고 단은 `[price, qty]`다. 잔량이 0보다 큰 단만 남기며, JSON에서는 빈 사다리와 빈 거래소를 생략한다.
- 집계 규칙:
  - `singlePrice`: 가격이 0이 아닌 단이 양쪽 모두 3개 이하(빈 호가 포함)이면 참이다.
  - `close`·`closeSec`·`singlePrice`는 넣은 순서의 마지막 호가다.
  - `peak`와 `priceMax`는 단일가 호가를 빼고 센다. `peak`는 거래소별 총잔량(매도 합 + 매수 합)이 가장 큰 시점의 사다리이고 같으면 먼저 온 쪽이다. `priceMax`는 거래소별 가격마다 가장 큰 잔량이며, 통합은 한 시점 통합 잔량의 최댓값이다.
  - 같은 분이 여러 키에 나뉘면 `QuoteMinute::merged_with`로 합친다(`close`는 `closeSec`가 늦은 쪽, 같으면 뒤쪽; `peak`는 총잔량이 큰 쪽, 같으면 앞쪽; `priceMax`는 가격마다 큰 쪽).
- 읽기(`read_quote_day`, `quote_days`):
  - 닫힌 날 폴더(`quote-minutes/<YYYYMMDD>`)가 있으면 그것만 읽고, 거기 종목 파일이 없으면 장중 파일이 있어도 `None`이다.
  - 닫힌 날 폴더가 없으면 장중 폴더의 모든 키에서 키마다 `_current.json`을 먼저 읽고 `<종목>.jsonl`을 나중에 읽어 합치며, 그 종목 자료가 있는 키의 `_gaps.jsonl`만 합쳐 오름차순으로 돌려준다(쓰는 쪽은 끝난 분을 덧붙인 뒤 `_current.json`을 갱신한다). 줄바꿈 없는 잘린 꼬리와 깨진 줄은 건너뛴다.
  - `quote_days`는 닫힌 날 폴더와 장중 폴더의 `YYYYMMDD` 날짜를 합쳐 오름차순으로 돌려준다(`.tmp` 같은 비날짜 폴더는 제외).
- 장중 쓰기(`crates/collector/src/shared/quotes/`):
  - `collect` 자식에 `--shared <공용 자료 폴더>`가 있으면 1분봉과 나란히 별도 작업으로 돈다. 세션은 `"0D"`가 든 실시간 프레임을 해석 없이 유한 큐(16,384개)에 `try_send`로만 넘기고, 큐가 차면 집계 쪽이 버리고 `dropped`로 센다. 연결 끊김(`Down`)·재연결(`Live`) 신호는 별도 무제한 채널로 보내 프레임 큐가 차도 버려지지 않게 한다. 원문 쓰기는 늦어지지 않는다.
  - 필드: 시각 `21`(HHMMSS), 매도 가격 `41`~`50`, 매수 가격 `51`~`60`, 통합 잔량 `61`~`70`·`71`~`80`, KRX 잔량 `6044`~`6053`·`6054`~`6063`, NXT 잔량 `6066`~`6075`·`6076`~`6085`. 빠지거나 빈 값은 0이고 가격·잔량의 부호는 뗀다. 시각을 읽을 수 없거나, 종목이 `_AL`로 끝나지 않거나, `_AL`을 뗀 글자가 `domain::StockCode::parse`를 지나지 못하면 `skipped`다.
  - 분은 호가시각(`21`)으로 정하고 날짜는 받은 시각의 KST 날짜다. 날이 바뀌면 남은 진행 분을 모두 끝내 쓰고 새 날을 연다.
  - 한 종목에 다음 분 호가가 오면 앞 분이 바로 끝나고, 호가가 오지 않은 종목은 받은 프레임 시각 가운데 가장 늦은 시각(`now`)이 분 끝 + 5초 이상일 때 끝난다. 이미 끝난 분보다 이르거나 같은 분의 호가는 세지 않고 `too_late`로 센다.
  - 5초마다와 종료 때 끝난 분을 `<종목>.jsonl`에 먼저 덧붙이고 끊긴 구간을 `_gaps.jsonl`에 덧붙인 뒤, 바뀐 것이 있으면 `_current.json`을 덮어쓴다. 쓰기에 실패하면 `store_errors`를 세고 작성기를 다시 열며, 남은 분과 진행 상태는 다음 5초에 다시 쓴다. 종료 때는 저장 뒤 `sync`하며 끝나지 않은 분은 `_current.json`에 남긴다.
  - 끊긴 구간은 첫 `Down`부터 다음 `Live`까지를 KST 자정부터의 초로 적는다. 다시 시작했을 때 `_current.json`에 진행 분이 있으면 그 가운데 가장 늦은 `closeSec`부터 첫 `Live`까지를 끊긴 구간으로 적고 진행 분을 이어 센다. 종료 때 열려 있는 끊김은 적지 않는다.
  - 누계(`books`, `minutes`, `gaps`, `dropped`, `skipped`, `unreadable`, `too_late`, `store_errors`)는 1분마다 로그 `분 호가 집계 누계`로 남는다(`unreadable`은 프레임 전체 파싱 실패, `skipped`는 개별 호가 항목·시각·종목코드 오류).

## 호가 요약 (`quoteCellLive`, `*.quote.bin`)

스크리너 호가벽(`Condition::QuoteWall`)과 호가 총잔량(`Condition::QuoteTotals`) 조건이 쓰는 KRX 1분 호가 요약(24바이트 `QuoteCell`)의 장중 피드와 닫힌 날 sidecar다([ADR 0072](adr/0072-screener-quote-wall-peaks.md)). `SharedData::poll_once`에는 넣지 않고, 서버 `QuoteCellBook`이 당일 피드를 1초 주기로 꼬리 읽기하며 닫힌 날 파일은 조건식이 쓰는 열 묶음만 지연 적재한다.

- **24바이트 레코드(`QuoteCell`)**: `ask_price_won`, `ask_qty`, `bid_price_won`, `bid_qty`, `tot_ask`, `tot_bid` 여섯 개의 리틀엔디언 `u32`다. 유효한 분(`!single_price && !krx.close.is_empty()`)에서 피크 4필드는 `krx.price_max`의 매도 최대 잔량(동률 시 최저가)과 매수 최대 잔량(동률 시 최고가)을 뽑고, 총잔량 2필드는 `krx.close`의 매도·매수 10단 잔량 합(주식 수 기준, 포화 `u32`)을 뽑는다. `ask_price_won == 0 && bid_price_won == 0`이면 호가 요약이 없다.
- **장중 피드(`quote-cell-live/<YYYYMMDD>/`)**:
  - `<키 이름>.jsonl`: 끝난 정규장 분(`09:00~15:30`, `minute < 931`, 장후 시간외 `15:31~` 제외)을 `FeedWriter::append_batch`로 한 번의 쓰기로 덧붙인다(`QuoteCellFeedLine`, 머리 `kind: "quoteCellLive"`). 줄 형식은 `{"s":"005930","m":541,"c":32450,"k":[ap,aq,bp,bq,ta,tb]}`이며 `c`는 `close_sec`다. 유효하지 않은 분도 `k`를 전부 0으로 둔 레코드로 쓴다.
  - 인계 합치기 규칙(`merge_minute_quote_cell`): 같은 `(종목, 분)`이 여러 키 파일에 나뉘면 `QuoteMinute::merged_with`와 같은 규칙으로 합친다. 피크는 중간에 빈 셀이 끼어도 키 순서에 관계없이 결합 법칙이 성립하도록 모든 키의 피크를 유지하며 합치고, `close_sec`가 가장 늦은 쪽이 총잔량과 최종 유효성을 정한다(`finalize_merged`: 총잔량이 0이면 `QuoteCell::EMPTY`).
  - `<키 이름>/_current.json`: 진행 중인 분 묶음과 명시적 분 마감 표시(`CurrentQuoteCells`: `{"cells":{"<종목>":{"m":541,"c":32450,"k":[ap,aq,bp,bq,ta,tb]}},"sealedMinute":540}`)를 `write_snapshot_at`으로 원자적으로 덮어쓴다.
  - **명시적 분 마감 계약(`sealedMinute`)**:
    - 수집기는 분 `m`이 마감 시각(`(m + 1) * 60 + 5초`)을 지나 해당 키의 분 `m` 모든 종목 셀을 `<키 이름>.jsonl`에 모두 기록한 직후에만 `<키 이름>/_current.json`의 `sealedMinute`를 `m`(최대 `930`, 15:30)으로 올린다. 그 분에 호가가 0건인 무음 키도 벽시계(`WallClock`)가 마감 시각을 지나면 `cells: {}`와 함께 `sealedMinute`를 `m`으로 갱신해 수위선을 멈추거나 역행시키지 않는다.
    - 서버 `QuoteCellBook::poll`은 키마다 `_current.json`을 먼저 읽고 `<키 이름>.jsonl`을 나중에 읽어, `sealedMinute: m`을 관측한 시점에 분 `<= m`의 모든 셀이 피드에 이미 기록돼 있음을 보장한다. 확정 수위선(`watermark_minute`)은 활성 키(인계로 모든 종목을 넘긴 구 키 제외, 무음 키 포함)의 `sealedMinute + 1`(최대 `931`) 최솟값이며 같은 관측일 안에서 단조 증가한다. 확정 분 내 늦게 도착한 피드 갱신은 `finished_generation`으로 확정 모드 캐시 키에 반영된다.
    - 하위 호환: `sealedMinute`는 `#[serde(default)]` 선택 필드다. 구버전 수집기 파일(`sealedMinute` 없음)은 키별 `max_finished_minute + 1`로 폴백해 서버 먼저 → 수집기 나중 순서의 무중단 배포를 지원한다.
  - 보관: 새 날짜를 열 때 `quote-cell-live/` 아래 8자리 날짜 폴더 가운데 최근 7일 밖을 지운다.
- **닫힌 날 sidecar(`minute-closed/<YYYYMMDD>/<주기>.quote.bin`, `ClosedDayQuotes`)**:
  - 곱 모노이드 접기(`fold_quote_cell`): 1분 `QuoteCell`을 7개 주기(`1m`·`3m`·`5m`·`10m`·`15m`·`30m`·`60m`)로 한 번에 접는다. 피크는 최댓값과 동률 규칙(매도 최저가, 매수 최고가), 총잔량은 봉 안 마지막 유효 분의 값이다.
  - 이진 형식(`VQP1`, 리틀엔디언):
    - 32바이트 고정 머리: 매직 `VQP1`(4B), `format_version`(u32, 지금 1), `date`(u32 `YYYYMMDD`), `period_minutes`(u16), `column_mask`(u16, 비트 0~5는 차례로 `ask_price_won`, `ask_qty`, `bid_price_won`, `bid_qty`, `tot_ask`, `tot_bid`), `stock_count`(u32), `bar_count`(u32), `written_at`(i64 Unix 초).
    - 종목 표: `stock_count`개의 `(code_len: u8, UTF-8 코드)`(오름차순·중복 없음·비지 않음).
    - 오프셋: `[u32; stock_count + 1]`(`offsets[0] == 0`, 단조 증가, 끝값 `bar_count`).
    - 열 데이터(각 `bar_count`개): `minutes: [u16]` 뒤에 `column_mask`에서 켜진 비트 오름차순으로 각 열 `[u32; bar_count]`를 연속 배열로 둔다.
  - 열 묶음 지연 적재: 서버는 `QuoteColumnGroup`(피크 열 묶음 4열, 총잔량 열 묶음 2열) 단위로 필요한 열의 파일 오프셋만 계산해 `seek`과 `read_exact`로 읽는다. `column_mask`에 없는 열은 없음으로 읽고, 새 열을 추가할 때는 형식 버전을 올리지 않고 마스크 비트를 늘린다.
  - 게시·잠금·보관·보충: 마감 정리(`crates/collector/src/finalize/quotes.rs`)가 메모리에 만든 `ClosedQuotes`에서 7개 주기 파일을 직접 게시한다. 모든 게시·보충·정리는 `crates/collector/src/shared/minute/archive.rs`의 `ArchiveLock`(`minute-closed/.lock` 배타 `flock`) 아래에서 수행해 `minuteClosed`와 경합하지 않는다. 주기별 보관 일수는 `minuteClosed`(1분 2일~60분 111일)와 같고, 과거분은 `collector quotes backfill-cells`로 `quote-minutes/<YYYYMMDD>/*.json.gz`에서 멱등하게 보충한다.

## 1분 체결 (`tradeMinute`)

`collect` 자식이 `--shared`가 있을 때 받은 실시간 `0B`(주식체결)에서 종목별 마지막 체결 10건을 분이 끝난 뒤 `<공용 자료 폴더>/trade-minute/<YYYYMMDD>/<키 이름>/<종목코드>.jsonl`에 한 줄씩 덧붙인다. 형식(`TradeMinuteLine`, `trade_minute_path`)은 `crates/shared-data/src/trade_minute.rs`, 집계·쓰기는 `crates/collector/src/shared/trade_minute/`에 있다. `0D`는 읽지 않는다(호가는 `quote-minutes-live`가 맡는다).

- 대상: `_AL`로 끝나고 `domain::StockCode::parse`를 지나는 종목의 `0B`만 읽는다. 수량(`f15`)이 0이거나 가격(`f10`)이 0이거나 읽을 수 없는 항목은 건너뛰고 센다. 체결이 없는 종목은 쓰지 않는다.
- 줄(camelCase, 첫 줄은 `kind: "tradeMinute"` 머리): `{"minute":540,"trades":[[32401,71000,3],[32402,71010,-4]]}`. `minute`은 `recv_ms`의 KST 분이고 `trades`는 `[체결 초(f20), 가격(절댓값), 부호 있는 수량]` 튜플 최대 10건이다.
- 닫힘과 재시도: 1초마다 큐를 비운 뒤 시계가 분 끝 + 1초를 지났으면 닫고, 늦은 분의 프레임이 오면 앞 분을 닫는다. 종료(`finish`) 때는 끝나지 않은 분도 쓴다. 닫은 분의 늦은 프레임은 버리고 센다. 쓰기에 실패한 분의 체결은 다음 분 줄에 이어 싣고(종목당 10건까지), 읽는 쪽은 같은 분 줄이 둘이면 이어 붙여 마지막 10건을 쓴다.
- 파일 핸들과 지우기: `FeedWriter::open_at`으로 그 묶음을 쓸 때만 열고 닫는다(전 종목 핸들을 열어 두지 않는다). 새 날짜를 열 때 `trade-minute/` 아래 8자리 날짜 폴더 가운데 최근 7개 밖을 지운다.
- 격리: 세션은 `0B`가 든 프레임만 가득 차지 않는 큐(16,384개)에 `try_send`로 넘기고 기다리지 않는다. `SharedData::poll_once`에는 넣지 않고 호가 복기 요청 때만 읽는다.

`kiwoom_themes`는 ADR 0042의 테마 목록·구성종목이다. 머리의 `asOf`가 받은 시각이고 본문은 테마마다 코드·이름·구성종목 코드다. 일 이름은 `kiwoom_themes`, 키움 키만 받는다.

## 시장 개요와 장중 표본

일 `overview`(60초마다, 08:00~20:00)가 코스피·코스닥의 칸을 만들어 `market-overview/<관측일>.json`에 쓴다. 칸 값은 서버 `GET /api/market-overview/*`가 내는 값과 같은 모양이다(`index`, `sectors`, `flow`·`turnover`의 기간 5·20·60, `streaks`). 계산은 서버의 `market_overview::{index,sectors,flow,turnover,streaks}_card`를 그대로 부른다. 칸마다 `context.source`가 받은 증권사이고, 칸 안의 실패는 그 부분만 `failed`다. 지난 거래일 투자자 값은 데몬 자식이 그 관측일(07:45 경계) 동안 메모리에 둔다.

- 일의 `keys` 순서가 우선순위다. 칸 `u`(시장·칸 순서의 번호)는 키 `u % 키 수`가 맡고, 그 키의 증권사가 받을 수 없는 칸(한투의 연속 매매)은 순서상 다음에 그 칸을 받을 수 있는 키가 맡는다. 받을 수 있는 키가 없으면 처음 키가 그 칸을 `unsupported_by_source` 실패로 쓴다.
- 키마다 `market-overview-parts/<관측일>.<키>.json`에 자기 칸을 쓰고, 잠금을 잡은 채 모든 조각을 합쳐 `market-overview/<관측일>.json`을 쓴다. 같은 칸이 둘이면 더 늦게 만든 것을 쓴다. 머리의 `asOf`는 합친 뒤 남은 칸 가운데 가장 오래된 것이고, `sources`는 그 칸을 만든 키만이다.
- `flow` 칸의 지수선물 기간 합계(`futures`)는 칸을 맡은 키의 증권사와 상관없이 공용 자료 폴더의 `market-futures-days/days.jsonl`에서 읽는다. 키움 키만 이 일을 맡아도 한투 키가 쓴 원장이 있으면 합계를 싣고, 원장 파일을 읽지 못할 때만 `unsupported_by_source` 실패로 쓴다.
- 연속 매매의 ETF·ETN 제외는 그날 종목 행 파일(`<데이터 폴더>/listing/`)의 `exchange_traded: true` 종목을 가리는 것이다(서버는 종목 사전의 종류로 같은 종목을 가린다). 이 칸은 없으면 거짓이라 쓰지 않는다. 파일이 없으면 그 칸이 `collector_unavailable` 실패다.
- 한투 키의 자식은 데몬이 넘긴 한투 전송과 토큰으로 `KisRest`를 만든다. 한투 연결이 없는 자식에서는 그 키가 이 일의 자기 칸을 `이 한투 키의 공용 자료 자식에는 한투 세션이 없습니다` 오류로 쓴다.

일 `intraday_samples`(08:45~16:11, 매 분)는 ADR 0034 줄 형식 그대로 `market-samples/<관측일>.jsonl`에 장중 표본을 덧붙인다. 형식은 `shared_data::Sample`이다. 정규장(09:00~15:30)에는 시장마다 투자자·프로그램을 한 줄씩 쓰고(한 분 4줄), 한투 키가 배정된 경우 08:45~16:10에 코스피200 지수선물 수급 표본(`kind: "futures"`)을 한 줄씩 같은 파일에 함께 쓴다. 16:10(선물 투자자 집계 마감) 이후 다음 관측일 07:45 롤오버 전 틱에서는 그날 원장 줄이 아직 기록되지 않았을 때 15:45(선물 거래 종료) 이후의 마지막 선물 표본으로 `market-futures-days/days.jsonl`에 확정 일별 원장 한 줄을 멱등하게 기록한다(지수별 최근 120거래일 보관, [ADR 0073](adr/0073-index-futures-day-ledger.md)). 일의 이름은 `overview`, `intraday_samples`이고 키움·한투 키를 받는다.

일 `market_flow_days`(16:20~20:00, 키움 키만)는 시장 수급 원장 `market-flow-days/days.jsonl`을 채운다([ADR 0104](adr/0104-market-flow-days-are-kept-five-years-by-the-collector.md)). 형식과 읽기·합치기는 `crates/shared-data/src/flow_days.rs`, 일은 `crates/collector/src/shared/overview/flow_days.rs`에 있다. 관측일의 첫 실행에서 시장마다 `ka20006`(거래대금)과 `ka90010`(프로그램)을 전 거래일부터 기준일을 하루씩 앞당기며 과거로 걷고, 원장에 이미 있는 날에 닿았고 원장이 이미 1,300거래일을 채웠으면 멈춘다(한 번에 16쪽까지). 그 뒤 실행마다 원장에서 투자자 순매수가 빠진 날을 최근 날부터 20건씩 `ka10051`로 채운다. 키움이 종합 행을 주지 않은 날은 그 관측일 동안 다시 묻지 않는다. 호출이 실패하면 남은 날을 다음 실행으로 미루고 실패한 날은 줄 맨 뒤로 보낸다. 오늘은 쓰지 않으며, 시장마다 최근 1,300거래일만 남긴다. 키가 여럿이면 첫 키만 일하고, 그 키가 멈추면 남은 키 가운데 첫 키가 이어 한다. 선택값은 없다.

신용 원장 `market-credit-days/days.jsonl`은 공용 자료 일이 아니라 감독 데몬이 관측일 아침 판단 직후 채운다. 마감 뒤에 뜬 데몬은 원장 파일이 없을 때만 그 자리에서 한 번 받는다([ADR 0105](adr/0105-credit-balance-comes-from-kofia-public-data-in-the-daemon-morning.md), `crates/collector/src/credit.rs`). 한 줄은 `{day, market, balance_eok}`이고 형식과 합치기는 `crates/shared-data/src/credit_days.rs`에 있다. 두 원장의 읽기·합치기·보관(시장마다 1,300일)은 `crates/shared-data/src/day_ledger.rs`가 같이 맡는다. 서버는 `SharedData::credit_days`로 파일 서명이 바뀐 때만 다시 읽는다.

## 순위 (`rankings`)

수집 데몬이 배정표에 적은 조건의 순위를 10초(기본)마다 미리 받아 파일로 쓰고, 서버는 읽기만 한다. 서버가 읽는 일은 따로 한다. 서버 쪽 읽기는 `crates/shared-data/src/rankings.rs`다.

배정 예:

```json
{"version": 1,
 "jobs": {"rankings": {"keys": ["rest-kis", "rest-01"], "options": {"pages": 5, "variants": [{"kind": "tradeAmount", "market": "all", "venue": "combined", "excludeManaged": false}]}}}}
```

- `options.variants`는 미리 만들 조건 목록이다. 항목은 서버 `api::Ranking`의 JSON에서 `excludes`를 뺀 것이다(적어도 무시한다). 없으면 기본 목록(`default_rankings()`)이다. 종류마다 기본 선택값(웹의 시작 선택값) × 시장(전체·코스피·코스닥, 프로그램·호가잔량은 코스피·코스닥, 많이 본 종목은 시장 없음) × 통합 거래소로 35개다. `options.pages`는 조건마다 받을 쪽 수로 기본 5(1~30)다. 같은 조건을 두 번 적으면 읽기 오류다.
- 시간대는 관측일 08:00~20:00이다.
- 조건의 키는 순위 캐시 `QueryKey`의 본문과 같은 규칙(`shared_data::condition_key`, `market_source::rankings::condition_key`로 재수출: `Ranking`의 JSON에서 `excludes`를 뺀 글자)이다. 서버는 요청의 조건을 같은 함수로 키로 만들어 찾는다.
- 받을 키는 `keys` 순서가 우선순위다. 조건마다 그 키가 받을 수 있는지(`RankingSource::check`: 종류, 선택값, 조합)를 보고, 처음 받을 수 있는 키의 증권사에 속한 키들이 그 조건을 조건 번호 순으로 나눠 받는다. 받을 수 있는 키가 없으면 첫 키가 그 조건을 `unavailable`로 적는다. 예: 한투 키가 첫째, 키움 키가 둘째면 한투가 받지 못하는 조건(외국인 연속 순매수, 프로그램 순매수, 한투가 당일 누적만 받는 많이 본 종목 `minute1` 등)만 키움 키로 나간다.
- 연속조회는 `pages`쪽까지 걷는다. 목록이 먼저 끝나면(`end`) 거기서 멈춘다. 한투 순위는 한 쪽으로 끝난다.
- 조건 하나가 실패하면 그 조건만 이전 값(`last`)을 두고 `state`를 `failed`로 적는다. 다른 조건은 새 값이다.

파일은 키마다 조각 하나다: `<VALLY_SHARED_DATA_DIR>/rankings/<YYYYMMDD>/<키 이름>.json`. 키가 서로 다른 파일을 쓰므로 쓰기 경합이 없다. 서버는 관측일이 가장 늦은 폴더의 조각들을 읽어 한 판으로 합치고, 조각 파일이 바뀐 때만 다시 합친다. 같은 조건이 여러 조각에 있으면 받은 시각이 가장 늦은 쪽을 쓴다.

조각 본문(`RankingsPartBody`, camelCase): `periodSecs`, `pages`, `conditions`(배열). 항목: `key`(조건 키), `state`(`ready`·`failed`(`at`, `message`)·`unavailable`), `last`(없을 수 있다. `rows`, `pages`(받은 쪽 수), `pageRows`(쪽마다 받은 행 수. 서버가 요청 쪽 수만큼 앞에서 자르는 데 쓴다. 없는 옛 조각은 빈 목록), `end`, `limited`, `receivedAt`(Unix 초), `broker`). 행은 `code`, `name`, `price`, `changeRate`, `figures`이고 순번·상장 여부·제외 거름은 서버가 읽을 때 정한다. 머리 `asOf`는 그 키가 마지막으로 돈 시각이고 `sources`에 그 키와 증권사가 하나 든다. 조각이 낡았는지는 지금 − `asOf`가 `periodSecs`의 두 배를 넘는지로 본다(`MergedCondition::is_stale`).

한투 키의 자식은 `KisRest` 연결이 있을 때만 순위를 받는다. 연결이 없으면(`Market::Kis(None)`) 그 키가 맡은 일은 오류로 남고 파일을 쓰지 않는다.

| 종류 | 폴더 | 한 파일(`.json`) | 본문 |
|---|---|---|---|
| `rankings` | `rankings/` | `rankings/<YYYYMMDD>/<키 이름>.json` | `RankingsPartBody` |

## 종목 흐름

`collect` 자식이 받은 실시간 프레임 가운데 종류 표(`crates/collector/src/shared/flow/mod.rs`의 `FLOW_KINDS`)에 든 타입을 종목마다 1초 묶음으로 `<공용 자료 폴더>/symbol-flow/<YYYYMMDD>/<타입>/<종목코드>/<키 이름>.flow`에 덧붙인다. `--shared`가 없으면 쓰지 않는다. 종목코드는 `_AL`을 뗀 글자다. 형식과 쓰기·읽기 타입(`FlowDescription`, `FlowRow`, `FlowBlock`, `FlowWriter`, `FlowCursor`)은 `crates/shared-data/src/symbol_flow.rs`에 있다. 종목마다 파일이 나뉘므로 `DataKind`와 서버의 `SharedData` 주기 폴링에는 넣지 않는다. 서버는 거래원(`0F`) 흐름을 요청한 종목에 한해 읽어 준다(`crates/server/src/brokers.rs`). 시간외 잔량(`0E`)은 `GET /api/symbols/{code}/after-hours?date=YYYYMMDD&session=pre|post`가 오늘은 이 흐름에서, 닫힌 날은 정리된 `store`의 `0E` 표에서 읽고, 지난 날의 `store`가 아직 없으면 남아 있는 이 흐름에서 읽는다. 응답은 호가시간(FID 21)이 구간 안인 마지막 행의 매도·매수 총잔량이며, 구간은 `pre` 08:30:00~08:40:59, `post` 15:30:00~16:00:59다. 0도 값이고, 그날 그 구간의 행이 없으면 `totals`가 `null`이다(200). 지수와 잘못된 `date`·`session`은 400이다.

- **경로**:
  - 흐름 파일: `<공용 자료 폴더>/symbol-flow/<YYYYMMDD>/<타입>/<종목코드>/<키 이름>.flow` (`flow_path`)
  - 연결 기록: `<공용 자료 폴더>/symbol-flow/<YYYYMMDD>/links/<키 이름>.jsonl` (`flow_links_path`)
- **블록**: 고정 32바이트 머리(리틀엔디언: magic `SFLW` 4B, 종류 1=설명·2=행 1B, 코덱 0=그대로·1=zstd 1B, 예약 2B, payload 길이 u32, 행 수 u32, 첫 `recv_ms` i64, 끝 `recv_ms` i64) 뒤에 payload가 온다. payload는 zstd로 압축해 작아질 때만 코덱 1을 쓰고, 그렇지 않으면 그대로 둔다. 손상된 길이가 메모리를 크게 잡지 않게 payload 길이에 상한(32MiB)을 둔다. 행 블록의 payload는 `[recv_ms, "값"|null, ...]` JSON 배열의 배열이며 값은 원문 글자 그대로, 설명 블록의 `fids` 순서다.
- **설명 블록**: `{"formatVersion":1,"typeCode":"0F","symbol":"005930","date":"20261124","key":"collect-01","fids":[...]}` JSON이다. 파일 첫 블록으로 쓰며, 같은 파일을 다시 열 때 FID 목록이 바뀌었으면 새 설명 블록을 먼저 덧붙인다. 읽는 쪽(`FlowCursor`)은 설명 블록으로 각 행 블록의 FID를 알므로 종류별 분기가 없다.
- **쓰기·복구**: 종목마다 파일 핸들을 열어 두지 않고 묶음을 쓸 때만 연다. 프로세스가 처음 만지는 파일만 블록을 훑어 잘린 꼬리를 잘라 내고, 쓰다 실패하면 쓰기 전 길이로 되돌린다. 세션은 `offer`·`link`를 `try_send`로만 넘기고, 쓰기 실패 묶음은 스트림당 상한 안에서 다음 1초에 다시 쓰며 한 종목 실패가 다른 종목을 막지 않는다.
- **종류 표(`FLOW_KINDS`)**: `FlowKindSpec { type_code, fids }` 한 줄을 더하면 쓰기 코드 변경 없이 해당 타입의 흐름 파일이 생긴다. 지금 등록한 여섯 종류는 다음과 같다.
  - `0F`(거래원): FID 141~180. 매도·매수 상위 거래원 이름·코드·수량·증감.
  - `0w`(종목 프로그램매매): FID 20, 10, 202, 204, 206, 208, 210, 211, 212, 213.
  - `1h`(VI 발동·해제): FID 9001, 9068, 9069, 1221, 1223, 1224, 1225, 1236, 1237, 1238, 1239, 1489, 1490.
  - `0H`(주식 예상체결): FID 20, 10, 11, 12, 15, 13, 25.
  - `0B`(주식 체결): FID 20, 10, 15, 1313, 9081.
  - `0E`(주식 시간외 호가 잔량): FID 21(호가시간), 131(매도 총잔량), 135(매수 총잔량).
- **연결 기록(`links`)**: `{"t":<유닉스 ms>,"event":"start"|"live"|"down"|"alive"|"end"}` JSONL이다. worker가 시작하면 `start`, 끝나면 `end`, 세션이 `live`·`down`으로 바뀔 때 각각 기록하고 30초마다 `alive`를 남긴다.
- **지우기**: `finalize`가 `complete.json`을 쓴 뒤 `remove_finished_days`를 불러 정리 완료 표시(`store/<YYYYMMDD>/complete.json`)가 있는 가장 새 날보다 앞선 정리 완료 날의 `symbol-flow/<YYYYMMDD>` 폴더를 지운다. 정리 완료 표시가 없는 날은 지우지 않는다. 기본 공용 자료 폴더는 `<데이터 폴더>/shared`이며, 감독 데몬이 다른 `--shared` 경로를 쓰면 `finalize`에 `--shared`로 넘긴다. 지우기 오류는 로그만 남기고 정리를 실패시키지 않는다.

## 고래 체결 (`whales`)

`collect` 자식이 `--shared`가 있을 때 받은 실시간 `0B`(주식체결)에서 체결 금액이 1,000만 원 이상인 부호 있는 체결만 골라 250ms마다 `<공용 자료 폴더>/whales/<YYYYMMDD>/<키 이름>.jsonl`에 묶어 덧붙인다. 형식과 작성기·커서(`WhaleLogRecord`, `WhaleLogWriter`, `WhaleLogCursor`, `WhaleDayTailer`)는 `crates/shared-data/src/whales.rs`, 수집 탭은 `crates/collector/src/shared/whales/`에 있다. `DataKind`와 서버의 `SharedData::poll_once`에는 넣지 않고, 서버 고래 소스가 250ms 주기로 당일 폴더를 직접 tail한다.

- **대상과 부호 규칙**: `_AL`로 끝나고 `domain::StockCode::parse`를 지나는 종목의 `0B`만 읽는다. 수량(`f15`) 원문 접두사 `'+'`는 `buy`, `'-'`는 `sell`로 기록하고, 부호가 없는 동시호가 체결은 제외한다. `priceWon × qty < 10_000_000` 항목도 쓰지 않는다.
- **줄 형식(camelCase, 머리 줄 없음)**:
  ```json
  {"seq":142,"atMs":1796259612340,"sec":32412,"symbol":"005930","side":"buy","priceWon":78200,"qty":1500,"amountWon":117300000,"venue":"krx"}
  ```
- **경합 제거와 멱등 재오픈**: 키마다 독립 파일을 쓰므로 자식 프로세스 간 락 경합이 없다. 다시 열 때 `complete_jsonl_prefix`로 줄바꿈 없는 잘린 꼬리를 잘라 내고, 기존 최대 `seq` 뒤부터 단조 증가 번호를 이어 붙인다. 쓰기에 실패하면 쓰기 전 길이로 되돌리고 다음 250ms 주기에 다시 쓴다.
- **읽기·정리**: 읽는 쪽(`WhaleLogCursor`)은 파일별 `(inode, byte_offset, head_64b)`와 단조 `seq`로 증분 읽기한다. 새 날짜를 처음 쓸 때 `whales/` 아래 8자리 날짜 폴더 가운데 최근 7개 밖을 지운다.

## 허브 탭 소켓 (`hub-tap-v1`)

`collect` 자식이 `--hub-tap <폴더>`를 받으면 받은 키움 실시간 원문 프레임을 같은 PC의 허브에 Unix 소켓으로 넘긴다. 원문 파일과 위 공용 자료 파일과는 따로이고 파일을 만들지 않는다. 형식 상수와 인코더는 `crates/collector/src/shared/hub/socket.rs`에 있고, 허브(`feed-ingest`)는 같은 규칙을 다시 구현한다.

- **경로**: `<hub-tap 폴더>/hub-tap-v1/<키 이름>.sock`. 폴더는 0700, 소켓은 0600이다. 자식이 서버(listen) 쪽이고 허브가 붙는다. 연결은 한 번에 하나이고 새 연결이 오면 옛 연결을 닫는다. 자식이 끝나면 소켓 파일을 지운다.
- **스트림**: 자식은 허브에 보내기만 한다. 허브가 보내는 바이트는 읽고 버린다. 연결이 없는 동안의 프레임은 쌓지 않고 버린다. 연결 처음에 자식이 아는 현재 링크 상태가 있으면 `link_up` 또는 `link_down` 레코드 하나(`recv_ms`는 그 링크 변화를 받은 때)를 먼저 보내고, 그 뒤로 받는 레코드를 보낸다. 아직 링크 변화가 없었으면 첫 레코드는 그 뒤의 것이다.
- **레코드**: 길이 칸 뒤에 본문이 이어진다. 모든 정수는 리틀엔디언이다.

| 위치(바이트) | 크기 | 값 |
|---|---|---|
| 0 | 4 | `u32` 본문 길이 `L`(아래 세 칸의 합, 9 이상) |
| 4 | 8 | `i64` `recv_ms`(자식이 프레임을 받은 유닉스 ms. 자식의 시계 그대로) |
| 12 | 1 | `u8` 종류. `0`=`frame`, `1`=`link_up`, `2`=`link_down`. 다른 값은 형식 오류다 |
| 13 | `L - 9` | 원문 UTF-8. `frame`은 키움이 보낸 텍스트 프레임 그대로(해석·재직렬화 없음), `link_up`·`link_down`은 비어 있다 |

- 레코드 하나의 전체 크기는 `4 + L`이다. 한 번에 쓰는 묶음은 1ms 또는 64KiB까지이고 레코드 경계에서만 끊긴다. 소켓이 가득 차면 묶음 단위로 버리므로 허브는 중간 레코드가 빠졌을 수 있다고 보아야 한다. 레코드 안이 잘리는 일은 연결이 끊길 때만 있고, 그때는 끝의 모자란 레코드를 버린다.
- `link_up`·`link_down`은 자식의 키움 세션이 `live`가 되거나 끊겼을 때의 `recv_ms`다.
- 허브가 느려 1초 넘게 계속 막히면 자식이 연결을 끊는다. 허브는 다시 붙어 처음부터 맞춘다.
- 상태는 자식의 `hub_tap` 사건(`connected`, `sent`, `dropped`, `dropped_idle`)이다. 자세한 것은 [허브 탭](hoga-collector.md#허브-탭)이다.
