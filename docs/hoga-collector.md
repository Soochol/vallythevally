# 호가 복기 수집기

`crates/collector`의 실행 파일 `collector`는 하위 명령 다섯(`collect`, `build`, `verify`, `serve`, `finalize`)을 가진다. 구간 파일 형식은 `crates/hoga-format/`에 있다.

상시 운영(감독 데몬을 systemd 사용자 서비스로 돌리는 것)은 [운영](#운영) 절을 따른다. "실제 수집 절차"는 프로토타입(`collect --items`) 절차로 남긴다.

## 데이터 폴더

`--data <폴더>`로 받고 기본은 `data/hoga`다. 모든 하위 명령이 같은 인수를 쓴다.

## collect

`collector collect --data <폴더> --items <코드,코드,…>`가 수집기 전용 키로 키움 WebSocket에 붙어 원문 파일을 쓴다. 받은 프레임을 해석하지 않는다. 같은 세션 코어를 감독 데몬이 부리는 자식 모드(`collect --child --key <이름>`)로도 쓴다.

### 설정

프로세스 환경변수가 `VALLY_COLLECTOR_ENV_FILE`이 가리키는 파일보다 먼저다. 파일은 절대 경로여야 하고 앱 서버의 `VALLY_ENV_FILE`과 같은 규칙(`KEY=VALUE` 줄, `export` 접두, 값을 감싼 따옴표 한 쌍, `#` 줄)으로 읽는다. 빈 값은 없는 것으로 본다.

| 변수 | 뜻 | 기본 |
|---|---|---|
| `VALLY_COLLECTOR_APP_KEY` | 수집기 전용 앱키. 꼭 있어야 한다 | 없음 |
| `VALLY_COLLECTOR_APP_SECRET` | 그 시크릿. 꼭 있어야 한다 | 없음 |
| `VALLY_COLLECTOR_TOKEN_PATH` | 토큰 파일 | `$XDG_STATE_HOME/vallythevally/collector/token.json`(`XDG_STATE_HOME`이 없으면 `~/.local/state`) |
| `VALLY_COLLECTOR_LOCK_PATH` | 잠금 파일 | 토큰 파일과 같은 폴더의 `collector.lock` |
| `VALLY_COLLECTOR_ENV_FILE` | 위 값을 적은 파일 | 없음 |

- 앱 서버의 `VALLY_KIWOOM_APP_KEY`(프로세스 환경이나 `VALLY_ENV_FILE`이 가리키는 파일)가 수집기 키와 같으면 시작하지 않는다. 같은 키를 두 곳에서 쓰면 서로 연결을 끊는다. hoga-ops 키와 같은지는 알 수 없으니 사용자가 확인한다.

### 끝나는 경우와 종료 코드

멈추는 경우와 할 일:

| 멈춤 | 할 일 |
|---|---|
| 토큰 발급이 8050(지정단말기 인증 실패)으로 거절됨 | 키움 포털에서 지금 공인 IP가 등록돼 있는지, 반복 발급 잠금이 풀렸는지 확인한다 |
| 그 밖의 인증 차단, 토큰 파일 오류 | 앱키·시크릿과 계정 상태를 확인한다. 토큰 파일은 권한 600, 폴더는 700이어야 한다 |
| LOGIN 거절(토큰을 한 번 다시 받은 뒤에도 무효인 경우 포함) | 수집기 전용 키가 다른 프로세스와 겹치지 않는지 확인한다 |
| REG 거절(등록 한도, 두 번째 유량 제한 등) | `--items`의 종목 수와 코드를 확인한다 |
| 원문 파일을 쓰지 못함 | 디스크 공간과 권한을 확인한다 |

멈춘 뒤에는 고치고 `collector collect`를 다시 실행한다. 토큰 발급 간격은 토큰 파일에 남아 있어 다시 실행해도 지켜진다.

### 허브 탭

`collector supervise`에 `--hub-tap <폴더>`를 주면 데몬이 수집 자식(`collect --child`)마다 같은 인수를 넘긴다. 공용 자료 자식(`shared`)과 조회 풀 자식에는 넘기지 않는다. `--date` 한 날 실행에도 같다. 켜는 일은 운영 설정이 하고 이 문서는 기본 끔이다.

- 자식은 `<폴더>/hub-tap-v1/<키 이름>.sock`을 열고(폴더 0700, 소켓 0600) 허브가 붙기를 기다린다. 소켓 경로는 Unix 소켓 한계(108바이트 미만)를 넘으면 안 되므로 `--hub-tap` 폴더는 짧게 잡는다. 소켓을 열지 못하면(경로가 길거나 권한이 없을 때 등) 경고만 남기고 허브 탭 없이 수집한다. 
- 레코드 형식은 `crates/collector/src/shared/hub/socket.rs`에 있다.

## build와 verify

`build`가 원문 파일을 해석해 종목마다 5분 구간 파일과 그날의 `index.json`을 만들고, `verify`가 구간 파일을 다시 풀어 원문과 행 단위로 대조한다. 코드는 `collector::build`와 `collector::verify`다.

### 명령

```sh
collector build  [--data <폴더>] [--date YYYYMMDD] [--follow]
collector verify [--data <폴더>]  --date YYYYMMDD
```

## finalize

`finalize`가 그날 원문을 관측일·타입별 Parquet으로 정리하고, Parquet을 다시 읽어 원문과 대조한다. 코드는 `collector::finalize`이고 파일 형식은 [`collector-store-format.md`](../crates/collector/collector-store-format.md)가 계약이다.

### 명령

```sh
collector finalize [--data <폴더>] --date YYYYMMDD [--threads 4] [--buckets 64] [--shared <폴더>] [--verify-only] [--prune [--keep-early 7] [--keep 1] [--early-period 10]]
```

- `--verify-only`는 쓰지 않고 원문 줄만 다시 세어 Parquet과 대조한다. `.tmp`가 있으면 그것을, 없으면 `store/<YYYYMMDD>/`를 대조한다. `verify.json`을 새로 쓰고 `complete.json`은 건드리지 않는다. 지우기와 분 호가 만들기는 하지 않는다.
- 정리 완료된 날(`store/<YYYYMMDD>/complete.json`) 가운데 닫힌 분 호가(`shared/quote-minutes/<YYYYMMDD>/`)가 비어 있으면 `collector quotes backfill [--data <폴더>] [--shared <폴더>] [--date YYYYMMDD] [--threads 4]`로 따로 채울 수 있다(`--date`를 생략하면 빠진 날 전체를 채우고, 지정하면 그날만 다시 만든다). 감독 데몬도 매일 시작과 기동 직후 밀린 날 정리 뒤 아침 판단 시각 전까지 빠진 닫힌 분 호가를 채운다.

## 수집 종목 목록

`collector::universe`가 아침에 `ka10099`로 받아 `<데이터 폴더>/universe/`에 쓴다. 대상과 규칙은 [ADR 0026](adr/0026-collector-supervisor-collects-common-and-preferred-stocks.md)을, 용어는 `GLOSSARY.md`의 **수집 종목 목록**을 따른다. 07:20에 부르는 일은 감독 데몬의 몫이고, 이 모듈은 `KiwoomRest` 하나를 받아 받기·가르기·검사·쓰기만 한다.

```
universe/<YYYYMMDD>.json            그날의 수집 종목 목록(계획의 입력)
universe/<YYYYMMDD>.rejected.json   쓰지 않기로 한 목록(진단용)
universe/<YYYYMMDD>.after.json      마감 뒤 목록과 아침 목록의 차이
```

## serve와 복기 화면

`serve`가 구간 파일과 복기 화면을 `127.0.0.1`에서 내보내고, 브라우저가 종목과 날짜를 골라 시간 막대를 움직이거나 재생하면서 그 시각의 호가 10단계, 최근 체결, 프로그램 순매수, 거래원 상위 5를 본다.

### 명령

```sh
collector serve [--data <폴더>] [--bind 127.0.0.1:8090]
```

- 루프백 주소(127.0.0.0/8, `::1`)에만 묶인다. 다른 주소면 시작하지 않고 종료 코드 2다. `--bind`의 기본은 `127.0.0.1:8090`이고 포트 0이면 빈 포트를 쓴다.
- 데이터 폴더가 없으면 종료 코드 1이다. SIGINT·SIGTERM에 끝난다.

## 관측일 판단

`collector::calendar`가 그날이 관측일인지, 개장 시각이 언제인지, 그 근거가 무엇인지 정한다.

```
data/hoga/calendar/
  holidays-<YYYY>.json   특일정보 캐시(version, year, fetched_at_unix_ms, holidays[{date, name}])
  overrides.json         사람이 적는 수정 파일. 없으면 수정이 없는 것이다
```

- 수정 파일 형식이다. `date`는 YYYYMMDD 숫자, `reason`은 근거에 그대로 보인다. 같은 날을 두 번 적을 수 없다. 형식이 틀리면 쉬는 날이 아닌 날의 판단이 "모름"이다.

  ```json
  {"version": 1, "days": [
    {"kind": "closed", "date": 20261118, "reason": "임시 휴장"},
    {"kind": "open_at", "date": 20261119, "time": "10:00", "reason": "수능"}
  ]}
  ```

## 특일정보 응답 직접 확인

`ReqwestHolidayTransport`의 응답 해석(`response.body.items.item`, `locdate`, `isHoliday`, `dateName`, `totalCount`)을 실제 응답과 견줄 때 사람이 직접 불러 아래를 비교한다. 자동 시험과 자동 작업은 이 호출을 하지 않는다.

1. **키를 파일에 둔다.** 공공데이터포털이 주는 키 가운데 **Decoding 키**를 넣는다. Encoding 키는 다시 인코딩돼 `SERVICE_KEY_IS_NOT_REGISTERED_ERROR`(403)가 난다. 화면에 찍히거나 셸 기록에 남지 않게 입력 없이 읽는다. 폴더 권한은 700, 파일 권한은 600이고 저장소 밖에 둔다.

   ```sh
   install -d -m 700 ~/.config/vally
   install -m 600 /dev/null ~/.config/vally/holiday-service-key
   read -rs HOLIDAY_KEY && printf '%s' "$HOLIDAY_KEY" > ~/.config/vally/holiday-service-key; unset HOLIDAY_KEY
   ```
2. **한 해를 한 번 부른다.** 키는 `curl`이 파일에서 읽어 인코딩하므로 명령줄에도 남지 않는다. 응답은 `-o`로 파일에만 쓰고 화면에 찍지 않는다. 오류 출력에 URL이 나올 수 있으니 `-sS` 대신 `-s`를 쓰고 상태 코드만 본다.

   ```sh
   curl -s -G -o holidays-2026.json -w '%{http_code}\n' \
     --data-urlencode 'solYear=2026' --data-urlencode '_type=json' --data-urlencode 'numOfRows=100' \
     --data-urlencode 'ServiceKey@'"$HOME"/.config/vally/holiday-service-key \
     https://apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo
   ```

   `200`이 아니거나 파일이 JSON이 아니면 여기서 멈춘다. 파일에 키가 들어 있지 않은지 `grep -cF -f ~/.config/vally/holiday-service-key holidays-2026.json`으로 확인하고, 서비스 오류 응답이 키를 되돌려 보냈다면 파일을 지운다. 파일은 저장소 밖이나 작업 폴더의 무시되는 위치에 둔다.
3. **모양을 비교한다.** `jq '.response.header, .response.body.totalCount, (.response.body.items.item | type)' holidays-2026.json`로 아래를 확인한다.
   - `header.resultCode`가 `"00"`이다.
   - `items.item`이 배열이고 `totalCount`가 배열 길이와 같다. 한 해에 1건뿐인 경우는 없으므로 객체가 나오면 가정과 다른 것이다.
   - 각 항목의 `locdate`가 `YYYYMMDD` 숫자(문자열이어도 읽는다), `isHoliday`가 `"Y"`, `dateName`이 문자열이다.
   - 날짜가 모두 2026년이고, 1월 1일·삼일절 대체공휴일 등 알려진 날이 있다. 달력과 대조한다.
   - 같은 날이 두 항목으로 나오면(공휴일이 일요일과 겹칠 때) 판단 모듈이 이름을 `, `로 합친다.
4. **한 항목과 0건 모양을 확인한다.** `solMonth`를 더해 공휴일이 하나뿐인 달(예: `solMonth=01`)과 없는 달(예: `solMonth=07`)을 부르고 `items.item`이 객체, `items`가 빈 문자열(또는 비었음)로 오는지 본다. 가정과 다르면 `parse_holiday_response`와 이 문서를 고친다.
5. **수집 쪽에서 확인한다.** 가정과 같으면 `collector`가 받은 뒤 `data/hoga/calendar/holidays-2026.json`의 `holidays`가 위 응답의 `isHoliday`가 `Y`인 항목과 같은지 본다. 로그에 키나 URL이 없는지도 한 번 훑는다.

다르면 키와 URL을 어디에도 붙여 넣지 말고 달라진 필드 이름과 타입만 적어 알린다. 확인이 끝나면 `holidays-2026.json`과 키 파일 안의 값이 남아 있지 않게 정리한다.

## 키 목록 설정

`collector::keys::KeyList::load`가 저장소 밖 JSON 파일 하나에서 키 목록을 읽는다. 비밀값은 이 파일에 없고 키마다 비밀값 파일을 가리킨다. 아래 값은 모두 가짜다.

```json
{"version": 2, "keys": [
  {"name": "collect-01", "active": true, "role": "collect", "broker": "kiwoom",
   "app_key_hash": "sha256:0000000000000000000000000000000000000000000000000000000000000000",
   "secret_file": "/etc/vally/collect-01.env"},
  {"name": "spare-01", "active": true, "role": "spare", "broker": "kiwoom",
   "app_key_hash": "sha256:1111111111111111111111111111111111111111111111111111111111111111",
   "secret_file": "/etc/vally/spare-01.env",
   "token_path": "/var/lib/vally/spare-01/token.json",
   "lock_path": "/var/lib/vally/spare-01/collector.lock"},
  {"name": "rest-01", "active": true, "role": "rest", "broker": "kiwoom",
   "app_key_hash": "sha256:2222222222222222222222222222222222222222222222222222222222222222",
   "secret_file": "/etc/vally/rest-01.env"}
]}
```

- 역할 `rest`는 실시간 세션 없이 공용 자료를 받는 키다([공용 자료](collector-shared-data.md)). 수집 계획과 `collect --child`에는 들지 않는다. 한투(`kis`) 키는 `rest`만 될 수 있다.
- `name`은 `a-z0-9-`다. `app_key_hash`는 토큰 파일이 쓰는 `sha256:<소문자 16진수 64자>`다. 모든 경로는 절대 경로다.
- 비밀값 파일은 `collect`의 env 파일과 같은 형식이다(`VALLY_COLLECTOR_APP_KEY`, `VALLY_COLLECTOR_APP_SECRET`). 한투 키도 같은 변수 이름과 같은 검사(권한 600, 앱키 해시 일치)를 쓴다. 읽는 것은 활성 키뿐이라 아직 없는 키는 `active: false`로 적어 둘 수 있다.
- `token_path`와 `lock_path`를 적지 않으면 상태 폴더 아래 키 이름 폴더(`<상태 폴더>/<키 이름>/token.json`, `collector.lock`)다.
- 읽을 때 다음이 하나라도 틀리면 오류다. 이름이 겹침, 예비 키(`spare`)가 정확히 하나가 아님, 비밀값 파일 권한에 그룹·다른 사용자 비트가 있음(600이어야 한다), 비밀값 파일의 앱키 해시가 설정과 다름, 두 키의 앱키 해시가 같음, 칸이 형식 버전과 맞지 않음, 한투 키가 `rest`가 아님, 키움 키가 앱 서버 키(`VALLY_KIWOOM_APP_KEY`)와 같음, 한투 키가 앱 서버의 한투 키(`VALLY_KIS_APP_KEY`)와 같음([ADR 0039](adr/0039-kis-key-and-token-are-vally-only.md)). 앱 서버 키는 프로세스 환경과 `VALLY_ENV_FILE`이 가리키는 파일에서 찾는다.

## 수집 계획

`collector::plan::build_plan`이 그날의 수집 계획을 정하는 순수 함수다.

- 키 하나의 몫은 종목과 업종 코드를 합쳐 190개다(`KEY_CAPACITY`, 키움 연결당 등록 한도 200개에서 여유 10개). 예비 키에는 종목, 업종 코드, 시장 단위 타입, REST 작업을 맡기지 않는다.
- 등록할 종목이 남은 용량(전체 용량 − 배치할 업종 코드 수)보다 많으면 전 관측일 통합 거래대금이 큰 순(같으면 종목코드 오름차순, 값이 없는 종목은 0)으로 채우고 나머지는 `excluded`에 종목코드 순으로 남기며 `alerts`에 거래대금 순서로 제외했다고 적는다.

## supervise

`collector supervise --date YYYYMMDD --keys <키 목록 설정> [--state <폴더>] [--data <폴더>]`는 감독 데몬([ADR 0026](adr/0026-collector-supervisor-collects-common-and-preferred-stocks.md))이다. 그날 계획(`plan/<YYYYMMDD>.json`)을 받아 수집 키마다 `collect --child` 자식을 띄우고, 토큰을 발급하고, 감시하고, 다시 띄우고, 인계한다. 이 입구(`--date`)는 그날 하나를 돌리는 시험용이다. 운영은 `--date` 없이 계속 도는 [감독 데몬](#감독-데몬)이 하루 일정 안에서 같은 `Supervisor`를 부른다. 코드는 `collector::supervise`다.

`--socket`은 읽기 전용 상태 API의 unix socket 경로다(기본은 `--state` 폴더 아래 `supervise.sock`, 계약은 수집 감독 데몬 상태 API(`crates/collector/src/supervise/status.rs`)). `collector status`는 그 소켓에 한 번 물어 표로 찍는다.

`--state`는 키마다 기본 토큰·잠금 파일 경로의 바탕 폴더다. 없으면 `collect`와 같은 규칙(`$XDG_STATE_HOME` 또는 `$HOME/.local/state` 아래 `vallythevally/collector`)이다. 종료 코드는 0(SIGTERM·SIGINT 또는 종료 시각으로 끝남), 1(시작하지 못함), 2(인수·설정 오류)다.

### 토큰

- 8050이나 그 밖의 발급 정지(앱키 거절, 토큰 파일을 읽을 수 없음)를 받은 키는 멈춤이다. 8050은 사건 기록에 `8050`이 든 까닭으로 남는다.

### 인계

- 수집 키가 멈춤이 되면(재시작 한도를 넘음, 8050, 버전 불일치) 그 키의 몫(종목, 업종 코드, 시장 단위 타입)을 예비 키 자식에게 `register`로 보낸다. id는 `handoff-<키>-…`다. 원래 키는 `HandedOff`가 되고 그날 다시 띄우지도 등록하지도 않는다.
- 예비 키는 멈춘 키 하나의 몫만 받는다. 두 번째로 멈춘 키는 인계하지 않고 수집 끊김(`Stopped`)으로 남으며 `handoff_skipped`가 기록된다. 예비 키가 멈췄거나 몫이 없는 키는 인계하지 않는다.

### 사건 기록 `plan/<YYYYMMDD>.events.jsonl`

사건 하나가 한 줄이고 데이터 폴더의 계획 파일 옆에 덧붙는다. `feed_renewed`는 시세가 밀려 그 키의 연결을 다시 이은 기록이고, `behind_secs`는 그때 밀려 있던 초다([ADR 0165](adr/0165-a-late-server-feed-is-reconnected-one-key-at-a-time-and-its-gap-starts-at-the-last-book.md)).

## 공용 자료 자식과 일 실행기

공용 자료를 수집 데몬이 정해진 주기에 `rest` 역할 키로 만든다. 서버와 만나는 길은 파일이다([공용 자료 파일](collector-shared-data.md)). 결정은 [ADR 0043](adr/0043-collector-makes-shared-data-and-the-server-only-reads-it.md)에 있다. 코드는 `crates/collector/src/shared/`(일, 배정표, 일 실행기, 사용량, 자식)와 `src/supervise/shared.rs`(데몬 쪽 감독)다.

- 뜰 때와 07:35 계획 때 키 배정표를 읽는다([형식](collector-shared-data.md#키-배정표)). 배정표가 없거나 쓸 수 없으면 이 절의 모든 일이 꺼져 있고, 상태 API `shared_jobs`가 그 이유를 보인다. `--shared-config`로 준 파일이 없거나, 읽지 못하거나, 활성 `rest` 키가 없으면 로그·상태 API·텔레그램으로 경고한다.

## 조회 풀 자식

`--query-pool`을 준 데몬은 뜰 때 `collector query --child --data <폴더>` 하나를 띄우고, 관측일 일정과 상관없이 데몬이 끝날 때까지 둔다. 밤과 휴장일에도 차트를 보기 때문이다. 결정은 [ADR 0004](adr/0004-dedicated-kiwoom-app-key.md)·[ADR 0026](adr/0026-collector-supervisor-collects-common-and-preferred-stocks.md)에 있고, 코드는 `src/query.rs`(자식)와 `src/supervise/query.rs`(데몬 쪽 자리)다.

- 차선은 키움 수집 키(`collecting`)마다 하나다. 예비 키와 `rest` 키는 넣지 않는다. 데몬은 `hello`를 받으면 `lanes` 명령으로 차선 목록(키 이름, 토큰 파일 경로, 앱키 해시)을 stdin에 보낸다. 앱키·시크릿·토큰은 보내지 않는다.
- 텔레그램: 데몬이 `query_pool.source`를 따라 원천이 `outage`가 되면 한 번, `up`으로 돌아오면 한 번 보낸다(`stage_degraded`, 대상 `source_outage`). 그 사이의 `probing`·`recovering`·`outage` 오르내림은 같은 사건으로 묶어 더 보내지 않는다. 문구에 증권사 이름과 점검·장애 표현은 쓰지 않는다. 서버에서 처음 스키마 파손을 알리는 경로는 이 묶음과 별개다.

## 감독 데몬

`collector supervise --keys <키 목록 설정> [--data <폴더>] [--state <폴더>] [--socket <경로>]`(`--date` 없이)는 날마다 정해진 순서로 일하며 계속 돈다. 하루짜리 `Supervisor`는 그대로 두고 그 위에 상주 계층(`supervise::Daemon`)이 하루를 단계 열로 돌린다. 상태 소켓은 데몬 하나가 평생 하나를 열어 장 밖에도 열려 있다. 시각 판단은 모두 주입한 `Clock`으로 한다.

### 하루 순서

각 단계는 이미 끝났는지 파일과 사건 기록으로 알아내므로 데몬이 중간에 떠도 같은 상태로 모인다. 시각은 설정값이고 아래가 기본이다.

| 시각 | 단계(상태 `phase`) | 하는 일 | 이미 끝난 것으로 보는 조건 |
|---|---|---|---|
| 07:20 | 판단(`off_hours`) | 특일정보와 수정 파일로 그날 관측일을 판단하고 `observation_judged`를 적는다 | 항상 다시 한다 |
| 판단 직후 | 〃 | 관측일이면 같은 서비스 키로 금융투자협회 신용공여 잔고를 받아 `<공용 자료>/market-credit-days/days.jsonl`에 합친다([ADR 0105](adr/0105-credit-balance-comes-from-kofia-public-data-in-the-daemon-morning.md)). 실패하면 경보(`stage_failed`)만 남기고 이어 간다. 마감 뒤에 뜬 데몬은 원장 파일이 없으면 마감 뒤 정리 전에 한 번 받는다 | 항상 다시 한다(원장 마지막 날 10일 전부터 받는다) |
| 07:20 뒤 | 종목·업종 목록(`morning_prep`) | 예비 키 토큰으로 `ka10099`를 받아 `universe/<날짜>.json`을 쓰고, `ka10101`(코스피·코스닥·코스피200)로 업종 코드를 받아 `sectors/<날짜>.json`을 쓴다. `ka10101`이 실패하면 직전 `sectors/*.json`으로 대체하고 경보하며, 대체 파일도 없으면 경보만 남기고 `0J`·`0U` 없이 종목 수집은 계속한다 | 각각 그 파일이 있거나 오늘 계획 파일이 있다 |
| 07:35 | 계획(`morning_prep`) | 직전 관측일 `store/<날짜>/complete.json`의 종목별 `messages` 합을 부하로, `universe/<날짜>.json`과 `sectors/<날짜>.json`으로 계획을 세워 `plan/<날짜>.json`을 쓴다(없으면 빈 부하·빈 업종) | 그 파일이 있다. 있으면 읽어 쓰고 다시 쓰지 않는다 |
| 07:55 | 장중(`collecting`) | `Supervisor`로 자식 띄우기, 토큰, 등록, 감시, 인계 | 20:05가 지났으면 건너뛴다 |
| 20:05 | 마감 뒤 처리(`after_close`) | 자식을 끄고 마감 뒤 목록(`universe/<날짜>.after.json`)을 받는다 | 그 파일이 있다 |
| 목록 직후 | 〃 | 예비 키로 코스피 지수 일봉(`ka20006`) 한 쪽을 받아 그날 봉이 있는지 판단과 견준다(`index_checked`) | 사건 기록에 `index_checked`가 있다 |
| 대조 직후 | 〃 | 앞 REST 세션을 닫고 예비 키로 새 세션을 열어 그날 목록 종목의 통합 거래대금(`ka10095`, `_AL`)을 받아 `turnover/<날짜>.json`에 쓴다(당일 응답이 요청의 절반 미만이면 실패) | 그 파일이 있다 |
| 거래대금 직후 | 정리(`finalizing`) | `finalize --prune` 자식을 `nice -n 10 ionice -c 3`로 띄운다. 정리 완료 표시와 원문 지우기를 한다 | `store/<날짜>/complete.json`이 있다 |

`phase`가 `off_hours`인 때는 쉬는 날, 07:20 전, 정리가 끝난 뒤다. 하루가 끝나면 다음 날 00:00까지 기다린 뒤 새 하루를 시작한다. 데몬이 뜰 때와 새 하루를 시작할 때마다 먼저 밀린 날을 정리한다. 원문은 있는데 `complete.json`이 없는 과거 날짜를 모두 오래된 순으로 한 번씩 정리하고, 오늘은 뺀다. 금요일 저녁에 죽은 데몬이 월요일에 뜨면 금요일분을 정리한다.

### 토큰 재발급

하루 단계와 따로 도는 태스크(`crates/collector/src/supervise/schedule/rotation.rs`)가 수집 키와 예비 키의 토큰을 갈아 낸다. 키움은 만료가 가깝지 않으면 `au10001`에 같은 토큰과 같은 만료 시각을 돌려주므로, `au10002`로 폐기한 뒤 바로 받는다.

- 회차는 `reissue_at`과 `close_at`에 시작한다. 아침 회차는 `judge_at`에, 저녁 회차는 다음 날 `reissue_at`에 닫는다. 회차 안에 뜬 데몬은 바로 돌고, 닫힌 회차는 돌지 않는다. 쉬는 날도 같다.
- 토큰이 없는 키를 먼저, 그다음 나머지를 이름순으로 한 키씩 `reissue_spacing` 간격으로 간다. 회차가 시작한 뒤 받은 토큰이 있는 키는 건너뛴다. 발급 간격(10분)이 남은 키는 폐기하지 않고 기다린다.
- 폐기나 발급이 실패하면 경보(`stage_failed`, "토큰 재발급 <키>(<시각> 회차): …")를 내고 그 회차의 나머지 키는 폐기하지 않는다. 인증 차단으로 멈춘 키는 경보하고 건너뛴다. 끝나 가는 `Supervisor`의 발급이 키 잠금을 쥐고 있으면 10분까지 기다린다. 쉬는 날과 밤의 텔레그램 경보는 다음 관측일 장전 리포트에 한 번 나온다.
- 회차를 돌지 않는 동안에는 토큰이 없거나 만료까지 10분이 안 남아 쓸 수 없는 키를 60초마다 찾아 다시 받는다. 그런 키가 없으면, 실패한 회차가 남긴 키처럼 곧 만료될 키를 쓸 수 없게 되기 전에(2분 + 키 수 × `reissue_spacing`만큼 앞서) 하나씩 간다. 남은 토큰이 있으면 폐기부터 하고, 없으면 발급만 한다. `Supervisor`나 REST 세션이 쓰는 키는 건너뛴다.
- 발급은 그날 사건 기록에 `token_issued`로 남는다.

### 관측일이 아닌 날, 판단 모름

- 판단이 쉬는 날이면 그날 단계를 돌리지 않는다. 상태는 `off_hours`이고 `observation_day.reasons`에 근거가 보이며 자식, `ka10099`, 계획·목록 파일이 없다.
- 판단이 모름이면 관측일로 보고 돈다. 경보 `observation_unknown`에 근거 문장을 담고 사건 기록의 `treated_as`에 `observed`를 적는다. `observation_day.verdict`는 `unknown` 그대로이고 `reasons` 끝에 "관측일로 보고 돌린다"가 붙는다.
- 특일정보 서비스 키 파일(`--holiday-key`)을 읽지 못해도 데몬은 뜬다. 그날은 캐시만 쓰고 경보(`stage_failed`)를 내며 신용공여 잔고는 받지 않는다.

### 중간에 뜬 데몬

- 오늘 계획 파일이 있으면 다시 쓰지 않고 그것을 쓴다. 이때 종목 목록은 받지 않는다. 장중이면(`launch_at`을 넘었고 `close_at` 전이면) 바로 자식을 띄운다.
- 마감 뒤(`close_at` 이후)에 뜨면 그날 수집(자식, 계획 만들기, 마감 뒤 목록, 지수 대조)을 하지 않는다. `complete.json`이 없고 그날 원문이 있으면 정리부터 한다. `complete.json`이 있으면 그날 단계는 할 일이 없다.
- 토큰은 [토큰 재발급](#토큰-재발급)대로 받는다. 폐기와 발급 사이에 꺼진 데몬은 다시 뜨면 토큰이 없는 키에 발급한다.
- 종목 목록을 받지 못했고 이전 목록도 없으면(`NoFallback`) 그날 수집을 접고 경보(`stage_failed`)를 남긴다. 계획을 세우지 못해도 같다.
- 정리가 0이 아닌 종료 코드로 끝나면 경보(`stage_failed`)를 남기고 그 시작 안에서는 다시 하지 않는다. 다음 날 시작이나 다음 데몬 시작 때 정리가 안 끝난 날을 모두 다시 시도한다. 일정 시각이 이미 지났으면 기다리지 않고 바로 이어 간다.
- 종료 신호는 모든 기다림, 장중 `Supervisor`, 정리 자식에 닿고 어느 단계에서든 깨끗이 끝난다.

### 설정

| 설정 | 기본 | 옵션 |
|---|---|---|
| `judge_at` | 07:20 | `--judge-at HH:MM` |
| `plan_at` | 07:35 | `--plan-at HH:MM` |
| `launch_at` | 07:55 | `--launch-at HH:MM` |
| `reissue_at` | 06:00(`judge_at`보다 앞) | `--reissue-at HH:MM` |
| `close_at` | 20:05 | `--close-at HH:MM` |
| `market_open_grace` | 10분 | `--open-grace-minutes N` |
| `reissue_spacing` | 30초 | `--reissue-spacing-secs N` |
| `finalize_threads` | 2 | `--finalize-threads N` |
| 서비스 키 파일 | `~/.config/vally/holiday-service-key` | `--holiday-key <경로>` |
| 키 배정표 | `~/.config/vally/collector-shared.json` | `--shared-config <경로>` |
| 공용 자료 폴더 | `<--data>/shared` | `--shared <폴더>` |
| 조회 풀 | 꺼짐 | `--query-pool`(켜기) |
| 원문 보관, 처음 기간 | 7관측일 | `--keep-early N`(1 이상) |
| 원문 보관, 그 뒤 | 1관측일 | `--keep N`(1 이상) |
| 처음 기간의 길이 | 10관측일 | `--early-period N`(0 이상) |

시각은 `judge_at < plan_at < launch_at < close_at`이어야 한다. 보관 옵션 세 개는 `finalize --prune`에 그대로 넘어가 원문을 지울 날을 가른다(조건은 [`collector-store-format.md`](../crates/collector/collector-store-format.md)의 "원문 지우기"). 잘못된 값은 시작 오류(종료 코드 2)다. 이 옵션들은 `--date`와 함께 쓸 수 없다.

## 재무 프로세스

`collector financials`는 재무자료(OpenDART)를 모으는 별도 프로세스다. 감독 데몬의 자식이 아니고 키움 키나 관측일 일정을 쓰지 않는다. 휴장일과 주말에도 매일 07:00에 확인한다. 서버는 저장된 재무자료를 읽기만 한다([ADR 0046](adr/0046-financials-are-collected-by-the-collector-and-the-server-only-reads-them.md)).

### 명령

```sh
collector financials run --db <파일> --data <수집 데이터 폴더> --dart-key <파일> [--state <폴더>] [--telegram <파일>]
collector financials status [--json] [--state <폴더>]
collector financials start|pause|resume [--state <폴더>]
```

- `run`은 재무자료 DB(`--db`)를 열어 자동 확인을 돈다. 유닛은 [`vally-financials.service`](../deploy/systemd/vally-financials.service)다.
- `--state`의 기본은 감독 데몬과 같다. `$XDG_STATE_HOME/vallythevally/collector`이고, `XDG_STATE_HOME`이 없으면 `~/.local/state/vallythevally/collector`다.
- `--telegram`의 기본은 데몬과 같은 `~/.config/vally/telegram`이다.
- `--dart-base-url`, `--kind-base-url`, `--telegram-api`는 시험용이고 루프백 주소만 받는다. `--dart-spacing-millis`는 `--dart-base-url`이 루프백일 때만 받는다. 운영에서는 쓰지 않는다.

### 파일

| 파일 | 뜻 |
|---|---|
| `--db` | 재무자료 DB. 쓰는 쪽이 열 때 `journal_mode=WAL`을 건다. 서버는 읽기 전용으로 연다 |
| `<--db>.writer.lock` | 쓰는 쪽 잠금. 아래 "잠금" |
| `--dart-key` | OpenDART 키 파일. 권한 600, 비어 있지 않아야 한다. 아니면 종료 코드 2로 시작하지 않는다. 값은 출력과 로그에 나오지 않는다 |
| `<--data>/universe/<YYYYMMDD>.json` | 대상 종목. 가장 최근 파일의 코스피·코스닥 `stocks` 전체를 쓴다. 하나도 없으면 OpenDART를 부르지 않고 상태에 종목 목록 없음을 보인다 |
| `<state>/financials.sock` | 상태와 조작 소켓. 권한 600 |

### 잠금

`run`은 시작할 때 `<DB 경로>.writer.lock`을 배타 잠금으로 쥔다. 못 쥐면 종료 코드 2로 끝난다. 서버(`OPENDART_API_KEY`가 있을 때)도 처음 업데이트를 띄울 때 쥐고 프로세스가 끝날 때까지 놓지 않는다. 그래서 같은 DB에 쓰는 프로세스는 하나다.

### 상태와 조작

`status`, `start`, `pause`, `resume`은 `<state>/financials.sock`으로 `run`에 묻는다. `status`는 상태, 단계, 회사 진행, 실패 수, 중단 사유, 다음 확인 시각을 몇 줄로 내고 `--json`이면 JSON으로 낸다. 프로세스가 꺼져 있으면 "재무 수집 프로세스가 꺼져 있습니다"를 내고 0이 아닌 종료 코드로 끝난다. 일시정지와 재개 규칙은 [ADR 0015](adr/0015-financial-charts-read-collected-data.md)를 따른다.

### 경보

인증 중단, 호출 한도 중단, 저장 실패로 바뀌면 `--telegram` 설정으로 텔레그램에 한 번 보낸다. 같은 상태가 이어지는 동안 다시 보내지 않는다. 설정 파일이 없으면 보내지 않는다.

## 조건검색 프로세스

`collector screener`는 조건검색 일봉 저장소(`screener.duckdb`)를 갱신하고 읽기 전용 사본(`screener-copy.duckdb`)을 내보내는 별도 프로세스다. 감독 데몬의 자식이 아니고 자체 키움·한투 키를 두지 않는다. 종목 목록과 마감 시세는 공용 자료 폴더에서 읽고, 일봉 이력·달력·누락 시세는 감독 데몬의 조회 풀(`query.sock`)로 받는다. `vally-server`(사본 모드)와 `tikk-api`는 사본만 읽기 전용으로 연다([ADR 0075](adr/0075-screener-store-is-updated-by-the-collector-and-servers-only-read-the-copy.md)).

### 명령

```sh
collector screener run --db <파일> --copy <사본 파일> --data <수집 데이터 폴더> [--state <폴더>] [--telegram <파일>]
collector screener status [--json] [--state <폴더>]
collector screener start [--full] [--state <폴더>]
collector screener cancel|pause|resume [--state <폴더>]
```

- `run`은 조건검색 저장소(`--db`)를 읽기·쓰기로 열어 스케줄과 수정주가 감시 루프를 돌고, 갱신·재조회·`daily_micro` 적재 뒤 사본(`--copy`)을 원자적으로 내보낸다. `--db`가 현재 지원하는 스키마 판보다 높은 판이면 파일을 지우지 않고 오류로 종료하며(`ExecStopPost`로 경보), 이주할 수 없는 옛 판은 `<파일명>.old-v<판>`으로 이름을 바꿔 남긴다. 유닛은 [`vally-screener.service`](../deploy/systemd/vally-screener.service)다.
- `--state`의 기본은 감독 데몬과 같다. `$XDG_STATE_HOME/vallythevally/collector`이고, `XDG_STATE_HOME`이 없으면 `~/.local/state/vallythevally/collector`다. 조회 풀 소켓은 `<state>/query.sock`에서 찾는다.
- `--telegram`의 기본은 데몬과 같은 `~/.config/vally/telegram`이다.

### 파일

| 파일 | 뜻 |
|---|---|
| `--db` | 조건검색 운영 저장소(`screener.duckdb`). `collector screener run`만 읽기·쓰기로 연다 |
| `<--db>.writer.lock` | 쓰는 쪽 잠금. 아래 "잠금" |
| `<state>/query.sock` | 감독 데몬 `--query-pool` 소켓. 꺼져 있거나 닿지 않으면 데몬은 시작하되 `feed_unavailable` 상태로 대기한다 |
| `<state>/screener.sock` | 상태와 조작 소켓. 권한 600 |

### 잠금

`run`은 시작할 때 `<DB 경로>.writer.lock`을 배타 잠금으로 쥔다. 못 쥐면 종료 코드 2(`RestartPreventExitStatus=2`)로 끝난다. 이어서 DuckDB를 읽기·쓰기로 열어 파일 잠금을 이중 방어로 둔다. `vally-server`는 `VALLY_SCREENER_MODE=writer`(기본)일 때 첫 갱신 시작에 같은 잠금을 쥐고, `VALLY_SCREENER_MODE=copy`일 때는 운영 저장소를 열지 않는다.

### 상태와 조작

`status`, `start [--full]`, `cancel`, `pause`, `resume`은 `<state>/screener.sock`으로 `run`에 묻는다. 프로세스가 꺼져 있으면 안내 문구와 0이 아닌 종료 코드로 끝난다.

### 경보

갱신 실패(인증·한도·저장), 관측일 21:00 목표일 미달, 사본 내보내기 실패, 조회 풀 10분 이상 단절로 상태가 바뀔 때 `--telegram` 설정으로 텔레그램에 한 번 보낸다. 비정상 종료는 유닛 `ExecStopPost`가 `vally-collector-alert-telegram`으로 알린다.

## 운영

감독 데몬 `collector supervise`를 systemd 사용자 서비스로 올려 날마다 돌리는 절차다. systemd 사용자 서비스는 데몬 하나뿐이고 자식(`collect`, `finalize`)은 데몬이 띄운다. 유닛 파일은 [`deploy/systemd/`](../deploy/systemd/)에 있다.

| 파일 | 하는 일 |
|---|---|
| [`vally-collector.service`](../deploy/systemd/vally-collector.service) | `collector supervise`를 띄운다. `Restart=on-failure`, 30초 뒤 다시 뜬다. 인수 오류(종료 코드 2)는 다시 띄우지 않는다. 1시간에 5번 넘게 죽으면 멈춘다 |
| [`vally-collector-alert.service`](../deploy/systemd/vally-collector-alert.service) | 데몬이 뜻하지 않게 끝나면 `OnFailure=`와 `ExecStopPost=`가 부른다. journal에 `crit` 줄 하나를 남기고, 텔레그램 설정 파일이 있으면 텔레그램으로도 보낸다 |
| [`vally-collector-alert-telegram`](../deploy/systemd/vally-collector-alert-telegram) | 경보 유닛이 부르는 `curl` 스크립트. 봇 토큰을 파일에서 읽어 명령줄과 로그에 남기지 않는다 |
| [`vally-financials.service`](../deploy/systemd/vally-financials.service) | `collector financials run`을 띄운다. `PartOf=vally-collector.service`라 데몬과 함께 멈추고 다시 뜬다. `Restart=on-failure`, 인수 오류와 잠금 실패(종료 코드 2)는 다시 띄우지 않는다. 처음 설치는 [서버 운영 문서](server-operations.md#재무-유닛-첫-설치)를 따른다 |
| [`vally-screener.service`](../deploy/systemd/vally-screener.service) | `collector screener run`을 띄운다. `PartOf=vally-collector.service`라 데몬과 함께 멈추고 다시 뜬다. `Restart=on-failure`, 인수 오류와 잠금 실패(종료 코드 2)는 다시 띄우지 않는다. 처음 설치는 [서버 운영 문서](server-operations.md#조건검색-유닛-첫-설치)를 따른다 |
| [`vally-history.service`](../deploy/systemd/vally-history.service) | `collector history run`을 띄운다. `PartOf=vally-collector.service`라 데몬과 함께 멈추고 다시 뜬다. `Restart=on-failure`, 인수 오류와 잠금 실패(종료 코드 2)는 다시 띄우지 않는다. 미설치 호스트에서도 `collector-install`이 첫 설치·`enable`하고 `collector-restart`가 처음 기동한다 |
| [`vally-logo.service`](../deploy/systemd/vally-logo.service) | `collector logo run`을 띄워 종목 로고(`crates/collector/src/logo/`)를 받는다. 설치·기동·재시작 규칙은 `vally-history.service`와 같다. 로고가 없어도 화면은 글자 원을 보이므로 텔레그램 경보는 없다 |
| [`vally-us-futures.service`](../deploy/systemd/vally-us-futures.service) | `collector us-futures run`을 띄워 Yahoo의 미국 지수선물과 미국 현물 지수 시세(`crates/collector/src/us_futures/`, [ADR 0121](adr/0121-us-index-futures-come-from-yahoo-delayed-quotes-as-shared-data.md))를 공용 자료 `us-index-futures`와 `us-spot-indices`에 쓴다. 설치·기동·재시작 규칙은 `vally-history.service`와 같다. 값이 없으면 화면은 그 묶음을 건너뛰므로 텔레그램 경보는 없다 |
| [`vally-market-calendar.service`](../deploy/systemd/vally-market-calendar.service) | `collector market-calendar run`을 띄워 시장 일정(`crates/collector/src/market_calendar/`, [ADR 0146](adr/0146-the-market-calendar-merges-official-schedules-filings-and-rules.md))을 공용 자료 `market-calendar`에 쓴다. 설치·기동·재시작 규칙은 `vally-history.service`와 같다. 자료가 없으면 화면은 구획을 그리지 않으므로 텔레그램 경보는 없다. 해마다 12월에 `crates/collector/src/market_calendar/yearly.tsv`에 다음 해 일정을 더한다. 한 번만 받으려면 `collector market-calendar once`를 쓴다 |
| [`vally-recommended-themes.service`](../deploy/systemd/vally-recommended-themes.service), [`vally-recommended-themes.timer`](../deploy/systemd/vally-recommended-themes.timer) | `collector sync-recommended-themes`를 5분마다 단발 실행해 `tikk-api`의 `/internal/v1/heatmap/catalog`를 `shared/recommended-themes.json`으로 동기화한다(`crates/collector/src/shared/move_reasons/sync.rs`). 토큰 환경변수가 필요해 이미 설치된 경우만 배포가 갱신하며, 처음 설치는 [서버 운영 문서](server-operations.md#추천-테마-동기화-유닛-첫-설치)를 따른다 |

- 경보처는 journal의 `vally-collector-alert` 줄과 텔레그램이다(아래 "텔레그램 경보"). 메일 같은 다른 경보처는 없다.
- `OnFailure=`만으로는 한 번 죽고 다시 뜬 경우를 알릴 수 없다. systemd는 `Restart=`로 다시 뜨는 동안 유닛을 failed로 보지 않고 재시작 한도를 넘긴 뒤에야 `OnFailure=`를 부른다. 그래서 `ExecStopPost=`가 비정상 종료마다 같은 경보 유닛을 부른다. 한도를 넘기면 두 경로가 모두 불러 경보 줄이 두 번 나올 수 있다.
- 유닛은 자식에 `nice`·`ionice`를 거는 데몬의 동작을 막지 않는다. `finalize` 자식은 `nice -n 10 ionice -c 3`로 뜨므로 `nice`와 `ionice`(util-linux)가 `PATH`에 있어야 한다. 없으면 데몬이 경보를 남기고 그대로 띄운다.
- `OOMPolicy=continue`는 정리 자식이 메모리 부족으로 죽어도 데몬과 다른 자식을 함께 내리지 않게 한다.
- 시각은 모두 KST다. PC의 시간대와 상관없다.
- 원문 보관 기간(기본: 처음 10관측일은 7관측일, 그 뒤는 1관측일)은 `ExecStart=` 줄 끝에 `--keep-early 7 --keep 1 --early-period 10` 꼴로 더해 바꾼다. 유닛은 기본 값을 쓰므로 그대로 둬도 된다. 바꾸면 `systemctl --user daemon-reload` 뒤 데몬을 다시 띄운다. 값이 틀리면 데몬은 종료 코드 2로 뜨지 않고, 유닛은 이를 다시 띄우지 않는다.

### 설치

1. **빌드한다.** 사용자가 직접 실행할 파일은 일반 Cargo로 만든다. DuckDB가 함께 빌드된다. 처음 빌드는 길다.

   ```sh
   cargo build --locked --release -p collector
   install -D -m 755 target/release/collector ~/.local/bin/collector
   ```

2. **저장소 밖 설정을 만든다.** 아래 "키 목록 설정과 비밀값 파일", "공공데이터포털 서비스 키"를 따른다.
3. **유닛을 복사한다.** 유닛의 `Environment=` 줄이 사용자가 고치는 자리다.

   | 변수 | 뜻 | 기본 |
   |---|---|---|
   | `VALLY_KEYS` | 키 목록 설정 파일 | `~/.config/vally/collector-keys.json` |
   | `VALLY_DATA` | 데이터 폴더(원문, 저장소, 계획, 달력) | `~/vally-data/hoga` |
   | `VALLY_STATE` | 상태 폴더(토큰, 잠금, 상태 소켓 `supervise.sock`) | `~/.local/state/vallythevally/collector` |
   | `VALLY_HOLIDAY_KEY` | 특일정보 서비스 키 파일 | `~/.config/vally/holiday-service-key` |

   실행 파일을 `~/.local/bin/collector`가 아닌 곳에 두었으면 `ExecStart=`의 경로를 고친다. 데이터 폴더가 큰 디스크에 있어야 한다("저장 위치와 디스크").

   ```sh
   mkdir -p ~/.config/systemd/user
   cp deploy/systemd/vally-collector.service deploy/systemd/vally-collector-alert.service ~/.config/systemd/user/
   install -D -m 755 deploy/systemd/vally-collector-alert-telegram ~/.local/bin/vally-collector-alert-telegram
   install -D -m 755 deploy/collector-restart ~/.local/bin/vally-collector-restart
   systemctl --user edit vally-collector.service
   systemd-analyze --user verify ~/.config/systemd/user/vally-collector.service
   ```

   배포(`scripts/deploy.py`)의 `collector-build`·`collector-install`·`collector-restart`는 실행 파일, 이미 설치된 경보 스크립트·전환형 유닛(`vally-financials.service`, `vally-screener.service`), 전제 조건 없는 수집기 사용자 유닛(`vally-collector.service`, `vally-collector-alert.service`, `vally-history.service`, `vally-logo.service`, `vally-us-futures.service`, `vally-market-calendar.service`)을 저장소 판으로 맞춘다([서버 운영 문서](server-operations.md#배포)). 전제 조건이 없는 새 수집기 사용자 유닛(`vally-history.service` 등)은 아직 설치되지 않았어도 배포로 첫 설치하고(`systemctl --user mask`로 `/dev/null`을 가리키는 유닛은 건너뛴다), 승격 시 `daemon-reload` 뒤 `[Install]` 절이 있는 새 유닛은 `systemctl --user enable`까지 처리하며, `collector-restart`가 `vally-collector.service` 재시작 확인 직후 새로 활성화된 보조 유닛을 `systemctl --user start`로 기동한다(`vally-collector-alert.service`처럼 `[Install]`이 없는 유닛과 이미 설치돼 있던 유닛은 `enable`하지 않으며, `vally-financials.service`·`vally-screener.service`는 전제 설정이 필요해 이미 설치된 경우만 갱신한다). `Environment=` 값은 유닛 파일을 직접 고치지 말고 `systemctl --user edit`가 만드는 드롭인(`<유닛>.d/override.conf`)에 둔다. 유닛 파일 자체를 고치면 다음 배포가 저장소 판으로 덮는다. 같은 이유로 `--full`은 쓰지 않는다.

4. **켠다.** 사용자가 로그아웃해도 서비스가 돌도록 linger를 켠다. 켜기 전에 아래 "키 목록 설정과 비밀값 파일"의 점검 명령으로 설정이 읽히는지 본다.

   ```sh
   systemctl --user daemon-reload
   systemctl --user enable --now vally-collector.service
   loginctl enable-linger "$USER"
   ```

   07:20 전에 켜면 그날 일정을 처음부터 돈다. 장중에 켜는 것도 되지만(계획이 있으면 그것을 쓴다) 위 "중간에 뜬 데몬"을 읽고 한다. 켜는 것은 아래 "데몬 재시작 규칙"을 따른다.

### 키 목록 설정과 비밀값 파일

비밀값은 유닛에 적지 않는다. 유닛은 키 목록 설정 파일과 서비스 키 파일의 경로만 가리킨다. 키 목록 설정의 형식과 읽을 때의 검사는 위 "키 목록 설정"을 따른다.

1. **키마다 비밀값 파일을 만든다.** 저장소 밖에 두고 권한은 600이다. 권한에 그룹·다른 사용자 비트가 있으면 데몬이 읽지 않는다.

   ```sh
   install -d -m 700 ~/.config/vally
   install -m 600 /dev/null ~/.config/vally/collect-01.env
   printf '%s\n' 'VALLY_COLLECTOR_APP_KEY=<앱키>' 'VALLY_COLLECTOR_APP_SECRET=<시크릿>' >> ~/.config/vally/collect-01.env
   ```

   이 키는 주문도 넣을 수 있는 실계좌 키다. 저장소, 이슈, 로그에 적지 않는다. 앱 서버의 키(`VALLY_KIWOOM_APP_KEY`), hoga-ops의 키와 겹치면 안 된다. 같은 키를 두 곳에서 쓰면 서로 연결을 끊고 발급이 겹치면 계정 단위 잠금(8050)이 걸린다. 수집기는 hoga-ops의 키를 알 수 없으니 직접 대조한다.
2. **앱키 해시를 구한다.** 해시는 앱키의 SHA-256이다. 파일에서 바로 구해 앱키가 화면과 셸 기록에 남지 않게 한다.

   ```sh
   printf 'sha256:%s\n' "$(sed -n 's/^VALLY_COLLECTOR_APP_KEY=//p' ~/.config/vally/collect-01.env | tr -d '\n' | sha256sum | cut -d' ' -f1)"
   ```

3. **키 목록 설정 `~/.config/vally/collector-keys.json`에 키를 적는다.** 예비 키가 정확히 하나여야 한다. 필요한 키 수는 [ADR 0026](adr/0026-collector-supervisor-collects-common-and-preferred-stocks.md)의 "키"를 따른다(등록할 종목 수 ÷ 190을 올림한 수에 예비 키 하나). 아직 없는 키는 `"active": false`로 적어 둘 수 있다. 권한은 600을 권한다.
4. **설정이 읽히는지 점검한다.** 데몬의 시작 단계는 인수와 키 목록을 먼저 읽는다. 날짜를 주면 그날 계획 파일이 없어 끝나지만 키 목록 검사는 그 앞에서 끝난다. 키 목록이 틀리면 `supervise:` 뒤에 키 이름과 이유가 나온다(비밀값은 나오지 않는다). `plan/19990104.json를 읽을 수 없습니다`에서 멈추면 설정은 읽힌 것이다(종료 코드 2). 키움에는 아무것도 보내지 않는다.

   ```sh
   collector supervise --keys ~/.config/vally/collector-keys.json --data ~/vally-data/hoga --state ~/.local/state/vallythevally/collector --date 19990104
   ```

5. **키움 포털에 지금 공인 IP를 등록한다.** 수집 키 모두가 대상이다. 미등록이면 토큰 발급이 8050으로 거절돼 그 키가 멈추고 몫이 예비 키로 넘어간다([ADR 0004](adr/0004-dedicated-kiwoom-app-key.md)). 공인 IP가 바뀌면(공유기 재시작, 회선 갱신) 모든 키를 다시 등록해야 한다.

### 공공데이터포털 서비스 키

데몬은 한국천문연구원 특일정보로 휴장일을 판단하고, 같은 키로 금융투자협회 신용공여 잔고를 받는다. 공공데이터포털에서 "특일 정보"와 "금융위원회_금융투자협회종합통계정보" 활용 신청을 해 서비스 키를 받는다. 키 파일에는 **Decoding 키**를 적는다(Encoding 키는 이중으로 인코딩돼 서비스 오류가 난다).

```sh
install -m 600 /dev/null ~/.config/vally/holiday-service-key
read -rs HOLIDAY_KEY && printf '%s' "$HOLIDAY_KEY" > ~/.config/vally/holiday-service-key; unset HOLIDAY_KEY
```

- 키 파일을 읽지 못해도 데몬은 뜬다. 그날은 캐시만 쓰고 경보(`stage_failed`)를 낸다. 캐시도 없는 해의 날짜는 판단이 "모름"이라 관측일로 보고 돈다.
- 응답 모양을 직접 확인하는 절차는 위 "특일정보 응답 직접 확인"이다.
- 임시공휴일, 임시 휴장, 개장 시각이 바뀌는 날(수능일)은 `<데이터 폴더>/calendar/overrides.json`에 적는다. 형식은 위 "관측일 판단"이다. 데몬은 07:20에 이 파일을 읽으므로 그날 아침 전에 고쳐 두면 재시작이 필요 없다.

### 키를 더하는 절차

키는 필요할 때 확보해 목록에 더한다. 키 목록은 데몬이 시작할 때만 읽으므로 반영하려면 데몬을 다시 켜야 하고, 그 재시작은 아래 "데몬 재시작 규칙"을 따른다. 오늘 장중에는 더하지 않는다.

1. 키움 포털에서 키를 확보하고 공인 IP를 등록한다.
2. 위 "키 목록 설정과 비밀값 파일"의 1~2로 비밀값 파일과 해시를 만들고, 키 목록 설정에 `"active": true`로 더한다. 예비 키는 그대로 하나다.
3. 위 점검 명령(4번)으로 목록이 읽히는지 본다.
4. 오늘 정리가 끝난 뒤 "데몬 재시작 규칙"으로 재시작한다.
5. 새 키는 **다음 날 아침 계획(07:35)부터** 든다. 오늘 이미 만든 계획에 끼지 않는다. 다음 날 `collector status`의 키 표에 새 키가 보이고 맡은 종목 수가 0이 아닌지 확인한다.

키를 빼거나 비활성으로 바꾸는 것도 같은 절차다.

### 데몬 재시작 규칙

설정을 바꾸거나 새 버전을 올리는 재시작은 **장이 끝나고 `finalize`가 끝난 뒤에만** 한다. 데몬이 꺼지면 자식이 함께 꺼져(`PR_SET_PDEATHSIG`) 모든 키의 수집이 끊기고, 정리 중이면 정리도 끊긴다.

`1h`(VI)를 시장 단위로 옮긴 판(허브 탭과 같은 판)을 올릴 때도 같다. 같은 날 안에 새 판으로 데몬을 다시 띄우면 `1h`가 없는 그날 계획을 `check_plan`이 거절해 뜨지 못하므로, 마감과 `finalize`가 끝난 뒤 재시작해 다음 날 계획부터 새 판이 만들게 한다. `--hub-tap` 폴더는 소켓 경로가 108바이트 미만이 되도록 짧게 잡는다(예: `/run/user/<uid>/vally-hub`).

1. `collector status`로 단계를 본다. 첫 줄의 단계가 `장 밖 대기`여야 한다. `장중 수집`, `마감 뒤 처리`, `정리 중`, `아침 준비`이면 기다린다.
2. 오늘이 관측일이었다면 정리가 끝났는지 확인한다. `<데이터 폴더>/store/<오늘 YYYYMMDD>/complete.json`이 있고 `store/<오늘>.tmp/`가 없어야 한다. 정리가 실패해 `complete.json`이 없으면 재시작해도 다음 날 시작이나 데몬 시작 때 정리를 다시 한다. 그래도 먼저 원인을 본다(위 "상태 보기").
3. 다음 날 07:20 전에 재시작한다. 07:20~07:55의 아침 준비 중에도 하지 않는다.

   ```sh
   systemctl --user restart vally-collector.service
   collector status --state ~/.local/state/vallythevally/collector
   ```

4. 새 버전을 올릴 때는 재시작 전에 실행 파일을 바꾼다. 손으로 할 때는 `install`로 덮어쓴다(돌고 있는 파일을 덮어쓰는 것이므로 `cp`가 아니라 `install`을 쓴다). 배포(`scripts/deploy.py`)의 `collector-install`은 수집 시간 밖이면 같은 폴더에 새 파일을 쓰고 rename해 바로 승격(`daemon-reload` 및 새 유닛 `enable`)하고, 수집 시간 안이면 `collector.next`와 새 유닛 `.next` 등 옆 자리에만 두어 마감 뒤 재시작이 옮기고 `daemon-reload`·`enable`·새 보조 유닛 `start`까지 하게 한다. 서버 PC가 재부팅돼 예약이 사라져도 데몬 유닛의 `ExecStartPre=`가 시작 직전에 `.next`를 옮기므로 옛 판으로 뜨지 않는다(데몬이 꺼져 있는 때라 수집 시간과 상관없이 옮긴다).
5. 유닛 파일을 바꿨으면 `systemctl --user daemon-reload` 뒤에 재시작한다.

배포 명령은 이 규칙을 `collector-restart`로 지킨다. `collector restart-window`가 지금이 수집 시간인지(판단 시각부터 마감 시각 + 정리 여유까지, 쉬는 날 제외) 판정해 밖이면 바로 재시작하고, 안이면 마감 정리 여유가 끝나는 시각에 일회 타이머 하나를 걸어 두고, 그 타이머가 옆 자리의 새 판을 제자리로 옮긴 뒤 재시작한다. 판정과 예약의 세부는 [서버 운영 문서](server-operations.md)의 "수집 데몬 재시작"에 있다. 이 명령은 손으로도 돌린다.

```sh
collector restart-window --data ~/vally-data/hoga
```

출력은 `now`나 `wait <시각> Asia/Seoul`로 시작하는 한 줄이고(탭으로 나눔), 데몬 설정에서 시각 인수를 바꿨으면 같은 `--judge-at`·`--plan-at`·`--launch-at`·`--close-at`을 준다. 정리 여유 기본은 120분(`--finalize-allowance-minutes`)이다.

장중에 데몬이 뜻하지 않게 죽었을 때는 이 규칙의 예외다. systemd가 30초 뒤 다시 띄우고, 데몬은 오늘 계획 파일이 있으면 그것을 써서 자식을 다시 띄운다. 죽은 동안의 끊긴 구간은 사건 기록과 커버리지에 남는다.

### 텔레그램 경보

텔레그램 봇 설정을 두면 경보가 PC 앞에 없거나 앱 탭이 닫혀 있어도 텔레그램으로 온다. 실제 텔레그램으로 보내는 시험은 없다. 모든 시험은 루프백 가짜 텔레그램 서버로 돈다. 전송은 Bot API `sendMessage`(`POST <API 기준 주소>/bot<토큰>/sendMessage`, JSON 본문 `chat_id`와 `text`, 링크 미리보기 끔, `parse_mode` 없음)이고 글은 4096자로 자른다.

- **설정 파일.** `~/.config/vally/telegram`에 아래 두 줄을 적고 `chmod 600`으로 둔다. `bot_token`은 BotFather가 준 토큰, `chat_id`는 받을 대화의 번호(음수 가능)나 `@채널이름`이다.

  ```
  bot_token=123456:ABC-DEF
  chat_id=-1001234567890
  ```

  데몬은 `--telegram <경로>`, 앱 서버(커넥터)는 `VALLY_COLLECTOR_TELEGRAM`, 경보 유닛은 `Environment=VALLY_TELEGRAM=`로 경로를 바꾼다. 파일이 정말 없을 때만(ENOENT. 가리키는 곳이 없는 심볼릭 링크 포함) 텔레그램 보내기만 꺼지고 나머지는 그대로 돈다. 권한이 없거나(파일 권한 000) 심볼릭 링크가 고리를 이루거나 경로 중간이 파일이어서 열 수 없으면 꺼짐이 아니라 오류다. 권한이 600보다 넓거나(그룹·다른 사용자 비트가 있으면. 심볼릭 링크면 가리키는 파일의 권한을 본다) 형식이 틀리거나 열 수 없으면 데몬과 앱 서버는 시작하지 않고(데몬은 종료 코드 2) 경보 스크립트는 보내지 않고 실패한다.
- **토큰은 어디에도 남기지 않는다.** 토큰이 들어간 요청 주소 전체가 비밀값이다. 로그, 오류 문구, 상태 API, 커밋에 나오지 않는다. `reqwest` 오류는 주소를 떼고 남기고, 경보 스크립트는 주소를 `curl`의 명령줄이 아니라 표준입력의 `--config -`로 넘긴다.
- **세 경로.**

  | 경로 | 보내는 곳 | 보내는 때 |
  |---|---|---|
  | 데몬 프로세스가 죽음 | 경보 유닛의 `vally-collector-alert-telegram` | 유닛이 불릴 때마다. 앱 서버가 함께 멈춰 있어도 간다 |
  | 데몬은 살아 있는데 응답 없음 | 앱 서버의 커넥터 | 판단이 `down`이나 `unresponsive`로 바뀔 때. 브라우저 알림과 같은 시점이고 정상 복귀는 보내지 않는다 |
  | 데몬의 일반 경보 | 감독 데몬 | 상태의 `alerts`에 새 경보가 생길 때 |

- **데몬 경보를 시끄럽지 않게 하는 규칙.** KST 하루에 같은 종류(`AlertKind`)는 한 번만 보낸다. 그날 같은 종류가 더 나면 개수만 세어 다음에 보내는 메시지 끝에 "같은 종류 경보가 더 있었습니다: 키 멈춤 2건"으로 붙이고, 남은 것은 그날 일정이 끝난 뒤(정리 다음) 한 번에 보낸다. 상태의 `alerts`와 현황판에는 모두 그대로 남는다. 정보성인 `excluded`와 `plan_note`는 바로 보내지 않고 모아 두었다가 장중 수집이 시작될 때(계획이 선 뒤) 한 메시지로 보낸다.
- **보내기 실패.** 텔레그램 서버가 없거나 오류를 내도 수집과 정리는 막히지 않는다. 경고 로그 한 줄만 남기고 그 메시지는 버린다.
- **범위.** `collector supervise --date`로 하루만 돌리는 시험용 실행은 텔레그램으로 보내지 않는다.

### 상태 보기

| 보려는 것 | 명령 |
|---|---|
| 오늘 단계, 키마다 상태, 경보 | `collector status --state <상태 폴더>` |
| 서비스가 떠 있는지 | `systemctl --user status vally-collector.service` |
| 데몬 로그 | `journalctl --user -u vally-collector -f` |
| 경보 | `journalctl --user -t vally-collector-alert` |
| 하루 일정, 인계, 재시작 기록 | `<데이터 폴더>/plan/<YYYYMMDD>.events.jsonl` |
| 정리 결과, 대조 | `<데이터 폴더>/store/<YYYYMMDD>/complete.json`, `verify.json` |

- `collector status`는 데몬의 상태 소켓을 읽는다. 소켓이 없으면 "데몬 꺼짐", 연결됐는데 5초 안에 답이 없으면 "데몬 응답 없음"이고 종료 코드는 1이다. 응답 모양은 `crates/collector/src/supervise/status.rs`를 따른다.
- 앱 브라우저의 수집 현황판은 커넥터가 같은 상태를 읽어 보여 준다. 수집 관리 계정 허용 목록에 든 계정만 본다. 데몬 꺼짐이나 응답 없음이면 맨 위에 경고가 뜬다. 현황판은 읽기 전용이다.
- 경보는 상태의 `alerts`와 현황판에 나온다. 종류는 `observation_unknown`(관측일 판단 모름), `market_open_missing`(관측일인데 `0s`가 오지 않음), `stage_failed`(한 단계가 실패), `plan_note`(예비 키 없음 등)다.

### 저장 위치와 디스크

원문, 정리 결과, 계획, 달력은 모두 데이터 폴더 아래에 있다(위 "데이터 폴더", [`collector-store-format.md`](../crates/collector/collector-store-format.md)). 토큰, 잠금, 상태 소켓은 상태 폴더에 있다. 둘 다 저장소 밖에 둔다.

**원문 지우기.** 하루 원문이 수십 GB라 사람이 지우지 않는다. `finalize --prune`이 두 조건을 **모두** 만족한 날의 원문만 지운다.

- 그날 `complete.json`이 있고 원문과 Parquet의 대조를 통과했다.
- 그날 원문에 든 모든 종류가 Parquet으로 정리됐다(`verify.json`의 `lines.unfinalized.total`이 0).

둘 중 하나라도 아니거나 판단할 수 없으면 지우지 않는다. 보관 기간은 지우기를 도는 날로 센다. 처음 정리 완료 표시를 쓴 날을 포함한 첫 10관측일은 7관측일이고 그 뒤는 1관측일이다. 설정 이름은 `finalize`의 인수다.

| 설정 | 뜻 | 기본 |
|---|---|---|
| `--keep-early` | 운영 첫 기간의 보관 관측일 | 7 |
| `--keep` | 그 뒤의 보관 관측일 | 1 |
| `--early-period` | 첫 기간의 관측일 수 | 10 |

- 감독 데몬은 같은 이름의 데몬 옵션(`--keep-early`, `--keep`, `--early-period`)을 `finalize`에 넘긴다. 사람이 한 번 지우는 것은 `collector finalize --data <데이터 폴더> --date <오늘> --prune --keep-early N`처럼 직접 부른다.
- 지워지지 않고 남은 날과 그 까닭은 결과 파일 `<데이터 폴더>/store/prune.log.jsonl`에서 본다. `action`이 `kept`인 줄의 `reason`이 까닭이다(`no_complete`, `complete_unreadable`, `verification_failed`, `unfinalized_count_missing`, `unfinalized`, `within_retention`, `observation_unknown`).

  ```sh
  tail -n 20 ~/vally-data/hoga/store/prune.log.jsonl
  grep '"action":"kept"' ~/vally-data/hoga/store/prune.log.jsonl | grep -v within_retention | tail
  ```

- `observation_unknown`은 달력 캐시가 없어 관측일을 못 센 것이다. 서비스 키 파일을 점검하고 캐시(`calendar/holidays-<YYYY>.json`)가 채워지면 풀린다. 원문을 잃는 쪽이 아니라 남기는 쪽으로 실패한 것이다.
- 지울 수 있는 조건을 채우지 못한 날의 원문을 손으로 지우지 않는다. 그 날의 원문은 다시 정리할 유일한 근거다.

**하루 양 어림.** 종목 약 2,600개 기준으로 [ADR 0026](adr/0026-collector-supervisor-collects-common-and-preferred-stocks.md)의 "하루 원문 양과 회선"은 원문(zstd 9)이 하루 19~34GB, 모든 FID Parquet이 15~28GB라고 어림한다. 첫 기간(7관측일 보관)에는 원문이 최대 약 240GB까지 쌓이고, Parquet은 지우지 않으므로 관측일마다 15~28GB씩 는다(1년 약 250관측일이면 4~7TB). 원문 지우기는 Parquet을 줄이지 않는다.

**디스크가 모자랄 때.**

1. `collector status`의 디스크 사용량과 `df -h <데이터 폴더>`로 어디가 찼는지 본다. 원문(`raw/`)인지 정리 결과(`store/`)인지 `du -sh <데이터 폴더>/*`로 가른다.
2. 원문이 쌓였으면 `prune.log.jsonl`에서 지워지지 않은 까닭을 본다. `unfinalized`나 `verification_failed`가 까닭이면 `collector finalize --data <데이터 폴더> --date <그날> --verify-only`로 대조를 다시 확인하고, 원인을 고쳐 그날을 다시 정리한 뒤 지우기가 돌게 한다. 정리 중 `store/<날짜>.tmp/.spill/`도 임시로 크게 쓴다.
3. 정리 결과가 차면 오래된 `store/<YYYYMMDD>/` 폴더를 다른 디스크로 옮긴다. 앱이 읽는 곳이므로 옮긴 날을 앱이 못 읽게 된다는 점을 알고 한다. 데이터 폴더 전체를 옮길 때는 데몬을 "데몬 재시작 규칙"대로 끄고 `VALLY_DATA`를 바꾼다.
4. 장중에 디스크가 차면 원문 쓰기가 실패해 수집이 끊길 수 있다. 그 전에 정리하려고 오늘 원문이나 `store/<오늘>.tmp/`를 지우지 않는다.

## 실제 수집 절차

사용자가 장중에 직접 따라 한다. 자동 시험과 자동 작업은 실제 키움에 접속하지 않는다.

1. **수집기 전용 키를 저장소 밖 파일에 둔다.** 권한은 600이다.

   ```sh
   install -m 600 /dev/null ~/.config/hoga-collector.env
   printf '%s\n' 'VALLY_COLLECTOR_APP_KEY=<수집기 전용 앱키>' 'VALLY_COLLECTOR_APP_SECRET=<그 시크릿>' >> ~/.config/hoga-collector.env
   export VALLY_COLLECTOR_ENV_FILE=$HOME/.config/hoga-collector.env
   ```

   이 키는 주문도 넣을 수 있는 실계좌 키다. 저장소, 이슈, 로그에 적지 않는다.
2. **키가 겹치지 않는지 확인한다.** 앱 서버의 `VALLY_KIWOOM_APP_KEY`와 같으면 `collect`가 시작하지 않는다. 돌고 있는 hoga-ops의 키(`KIWOOM_APP_KEY_2`~`5`)와 같은지는 수집기가 알 수 없으니 직접 대조한다. 같은 키를 두 곳에서 쓰면 서로 연결을 끊고, 발급이 겹치면 계정 단위 잠금(8050)이 걸린다.
3. **키움 포털에 지금 공인 IP가 등록돼 있는지 확인한다.** 미등록이면 토큰 발급이 8050으로 거절되고 수집기가 멈춘다.
4. **실행 파일을 빌드한다.** 사용자가 직접 실행할 파일은 일반 Cargo로 만든다. DuckDB가 함께 빌드돼 `libduckdb.so` 없이 돈다. 처음 빌드는 길다.

   ```sh
   cargo build --locked -p collector
   ```

   `python3 scripts/dev.py cargo build -p collector`는 빠르지만 DuckDB를 따로 둔 빌드라 `$PWD/target/debug/libduckdb.so`가 있어야 실행된다.
5. **수집을 켠다.** 07:55쯤 켜고 20:00 뒤에 끈다. 종목은 20개 이하로 하고, KRX에만 상장된 종목 1~2개와 ETF를 섞는다.

   ```sh
   target/debug/collector collect --data data/hoga --items 005930,000660,069500
   ```

   로그에 `수집을 시작합니다`가 나오면 REG까지 끝난 것이다. 1분마다 받은 프레임 수와 바이트 수가 찍힌다. 끄려면 SIGINT(Ctrl-C)나 SIGTERM을 보낸다. 멈췄다는 메시지와 함께 0이 아닌 코드로 끝나면 위 "끝나는 경우와 종료 코드"의 할 일을 한다.
6. **구간 파일을 함께 만들고 화면을 띄운다.** 다른 터미널에서 같은 `--data`로 켠다. 자세한 인수는 [build와 verify](#build와-verify), [serve와 복기 화면](#serve와-복기-화면)을 본다.

   ```sh
   target/debug/collector build --data data/hoga --follow
   target/debug/collector serve --data data/hoga
   ```

   브라우저에서 `serve`가 알려 주는 `127.0.0.1` 주소를 연다.
7. **장이 끝난 뒤.** `collect`를 끄고 구간 파일을 마저 만든 다음 원문과 대조한다. 원문은 지우지 않는다.

   ```sh
   target/debug/collector build --data data/hoga
   target/debug/collector verify --data data/hoga
   ```
