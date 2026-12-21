# 공용 자료 파일

수집 데몬이 공용 자료를 파일로 쓰고 `vally-server`가 읽는다. 결정은 [ADR 0043](adr/0043-collector-makes-shared-data-and-the-server-only-reads-it.md)에 있다. 형식 타입과 쓰기 함수는 `shared-data` 크레이트(`crates/shared-data/src/`)에 있고, 수집기는 그 타입으로 쓴다.

## 서버 설정

| 변수 | 뜻 |
|---|---|
| `VALLY_SHARED_DATA_DIR` | 자료 폴더. 절대 경로여야 한다. 없으면 서버는 공용 자료 폴링을 켜지 않고, 수집 거래원 당일 흐름은 `<VALLY_HOGA_DATA_DIR>/shared`를 쓴다. |
| `VALLY_SHARED_DATA_POLL_MILLIS` | 폴링 간격. 기본 1000. 1 이상의 정수. |
| `VALLY_SCREENER_SNAPSHOT_STALE_SECS` | 장중 스크리너가 받아들이는 스냅샷 나이 한도(초). 기본 120. 1 이상의 정수. 넘으면 실행이 `stale_data`로 실패한다. |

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

- 일마다 `keys`(순서가 우선순위), `period_secs`(1 이상, 없으면 일의 기본값. `rankings`는 10), `options`(일이 정하는 선택값, 없으면 일의 기본값)를 둔다. `keys`의 키는 모두 활성 `rest` 키여야 하고 그 일이 받는 증권사여야 한다. 같은 키를 두 번 적을 수 없다.
- `keys.<이름>.total_per_second`(선택)를 적으면 그 키의 `KiwoomRest` 합계 창을 그 값으로 켜서 모든 TR의 1초 전송 합계가 그 값을 넘지 않게 한다. 적지 않으면 TR별 창(5)만 지킨다.
- 모르는 칸, 모르는 일 이름, `rest`가 아닌 키, 키 목록에 없는 키, 0인 주기·한도, 일이 받지 않는 선택값, `futures_samples`와 `intraday_samples`에 한투 키를 함께 적은 중복 배정은 읽기 오류다.
- 장중 시장 표본은 현물(`intraday_samples`)과 코스피200 선물(`futures_samples`)을 따로 배정할 수 있다([ADR 0034](adr/0034-intraday-market-samples-are-stored-for-the-day.md)). `intraday_samples`를 키움 키나 `"pool"`에, `futures_samples`를 한투 `rest` 키에 두면 현물 투자자 표본에 기관 세부 9칸과 프로그램 차익·비차익이 들어가고, 선물 수급·주간 가격·일별 원장과 야간 선물 자격은 한투 키가 맡는다. `futures_samples` 없이 `intraday_samples`에 한투 키를 두는 기존 배정도 그대로 동작한다. 5년 일별 수급 원장(`market_flow_days`)은 키움 키나 `"pool"`에 둔다([ADR 0104](adr/0104-market-flow-days-are-kept-five-years-by-the-collector.md)).
- `keys`에 `"pool"`만 적으면 그 일은 조회 풀(`collector supervise --query-pool`이 띄운 `collector query --child`)에서 키움 수집 키의 차선들로 돈다([ADR 0043](adr/0043-collector-makes-shared-data-and-the-server-only-reads-it.md)). 조각은 하나이고 `rest` 키와 섞어 적을 수 없다. 키움을 받는 일은 모두 받는다(키움을 받지 않는 일에 적으면 읽기 오류다). 순위의 연속조회는 다음 키를 준 차선에서만 잇는다. 데몬은 07:55에 그날 일을 조회 풀에 넘긴다. 그날 배정에 `"pool"` 일이 없으면 빈 배정을 넘겨 전날 일을 멈춘다. `--query-pool`이 꺼져 있으면 그 일은 돌지 않고 `stage_failed` 경보가 난다. 자료 머리말의 키 이름은 `query-pool`이다. 조회 풀이 받는 원천의 상태는 `query.sock` 응답 머리말 `x-tikk-source-health: kiwoom=<up|suspect|outage|probing|recovering>`로 알린다. 상태를 모르는 동안은 머리말이 없고, 읽는 쪽은 없음을 모름으로 본다.

```json
{"version": 1,
 "jobs": {"snapshot": {"keys": ["pool"]},
          "intraday_samples": {"keys": ["pool"]},
          "futures_samples": {"keys": ["rest-kis"]},
          "market_flow_days": {"keys": ["pool"]},
          "rankings": {"keys": ["rest-01"]}}}
```

## 키별 TR 사용량

공용 자료 자식과 데몬의 REST가 1분마다 키·TR별 사용량을 `<--data>/usage/<YYYYMMDD>.jsonl`에 한 줄씩 덧붙인다. 줄 형식은 `crates/collector/src/shared/usage.rs`에 있다.

- `sent`는 보낸 요청 수(다시 보낸 것 포함), `rate_limited`는 제한 응답(429 등)을 받은 수, `resent`는 제한 응답 뒤 다시 보낸 수, `max_wait_ms`는 TR 창이 비기를 기다린 가장 긴 시간, `max_per_second`는 최근 1초(창 길이 1.05초) 전송 수의 최댓값이다.
- 키 줄의 `max_per_second`는 모든 TR(토큰 발급 제외)의 최근 1초 전송 합계의 최댓값이다. 합계 창이 꺼져 있어도 센다.
- **한도 확인**: ADR 0035의 미확인 사항("초당 5회"가 키 하나의 TR 합계인지)은 `total_per_second` 없이 한 키에 TR이 다른 일 둘을 함께 배정한 관측일 하루의 줄로 가린다.
  - 키 줄 `max_per_second`가 5를 넘은 분에 TR마다 `max_per_second`가 5 이하인데 `rate_limited`가 나면 합계 한도다. 그때는 `rest` 키마다 `total_per_second: 5`를 켜고 일을 키마다 하나씩 둔다.
  - 키 줄이 5를 넘었는데 `rate_limited`가 0이면 TR이 독립이다. 한 키에 TR이 다른 일 여럿을 둘 수 있다.
  - `crates/collector/src/shared/usage.rs`의 `judge_limit`이 이 규칙이다. 확인하기 전에는 `total_per_second: 5`를 켠 배정으로 돈다.

## 형식과 폴더 배치

자료 파일의 형식, 종류별 폴더 배치, 쓰는 규칙은 `crates/shared-data/src/`(형식·쓰기·읽기)와 `crates/collector/src/shared/`(종류별 수집)에 있다. 허브 탭 소켓은 `crates/collector/src/shared/hub/socket.rs`다.
