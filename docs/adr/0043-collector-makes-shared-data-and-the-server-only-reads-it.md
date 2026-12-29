# 공용 자료는 수집 데몬이 만들고 서버는 읽기만 하며, 키는 일 단위 배정표로 나눈다

순위, 시장 개요, 스크리너, 히트맵 같은 공용 자료는 요청마다 키움을 부르면 사용자 수와 키움 호출 수가 함께 늘어난다. 그래서 [감독 데몬](0026-collector-supervisor-collects-common-and-preferred-stocks.md)이 정해진 주기에 한 번 만들고, `vally-server`는 그 결과를 읽기만 한다. 파일 형식은 `crates/shared-data/src/`에 있다.

## 결정

- **만드는 곳과 넘기는 길**: 공용 자료는 감독 데몬이 수집 전용 키로 만들고, 서버는 만들지 않는다. 넘기는 길은 파일이다. 데몬이 공용 자료 폴더(`supervise --shared`, 기본 `<--data>/shared`)에 자료마다 파일을 쓰고 서버는 그 폴더를 읽는다. 요청 경로에 소켓 왕복이 없고, 장중에 다시 시작할 수 없는 데몬이 서버의 요청을 받는 길이 생기지 않는다.
- **크레이트 분리와 책임**: 공용 코드가 실행 파일 크레이트 `server` 안에 있으면 `collector`·`shared-reads`·`feed-ingest`·`rest-pool`·`api`가 `server`에 의존해 빌드 범위와 변경 파급이 커진다. 그래서 `server` 아래에 세 라이브러리 크레이트를 두어 책임을 나눈다.
  - `browser-contract`: 브라우저 HTTP/WebSocket 계약 DTO와 `ts-rs` TypeScript 출력 원본(`web/src/api/generated/`). 기기·허브 와이어를 다루는 기존 `contract` 크레이트와 구분하고 기존 TS 출력 경로를 유지하기 위해 별도 크레이트로 둔다. `domain`, `indicators`, `contract`, `serde_json`에만 의존하는 잎 크레이트다.
  - `shared-data`: 감독 데몬이 쓰고 서버·공용 읽기 크레이트가 읽는 공용 자료 파일 형식과 쓰기·읽기 함수.
  - `broker-io`: 증권사(키움·한투) REST·실시간 클라이언트와 시세 경계.
- **의존 방향**: 아래에서 위로 `domain`·`indicators`·`contract` → `browser-contract` → `shared-data` → `broker-io` → `server` 순서로만 의존한다. `server`는 세 크레이트에 의존할 수 있지만 세 크레이트는 `server`에 의존하지 않는다.
- **분리 순서**: ① `browser-contract` 파일 이동(내용 유지) → ② `shared-data` 분리 → ③ `broker-io` 분리 → ④ `browser-contract` 내부 모듈 분할 순서로 진행한다. `shared-data`와 `broker-io`가 브라우저 계약 타입을 직접 쓰므로 계약 타입이 `server` 안에 남아 있으면 두 크레이트가 다시 `server`에 의존하게 된다. 계약 파일을 내용 변경 없이 먼저 잎 크레이트로 옮긴 뒤 공용 형식과 증권사 입출력을 분리하고, 계약 파일 내부를 영역별로 쪼개는 정리는 마지막에 분리해 수행한다.
- **공용 자료 종류**: `collect` 자식이 장중에 종목별로 덧붙이는 종목 흐름(`symbol-flow`)도 공용 자료다. 종목마다 파일이라 서버의 주기 폴링에는 넣지 않고 보는 종목만 읽는다(`crates/server/src/brokers.rs`). `collect` 자식은 키마다 자기 종목의 마지막 체결 가격(`live-price`)도 쓰고, `shared-data`가 이것을 전 종목 시세에 덮어 가격표를 만든다([ADR 0136](0136-heatmap-reads-a-price-table-of-live-prices-over-the-snapshot.md)).
- **키 역할과 증권사**: 키 목록은 키마다 `role`(`collect`·`spare`·`rest`)과 `broker`(`kiwoom`·`kis`)를 둔다. `rest`는 실시간 세션이 없는 REST 키로 공용 자료만 맡는다. 예비 키에는 맡기지 않는다. 멈춘 수집 키의 몫을 받아야 하기 때문이다. 한투 키는 `rest`만 될 수 있다. 한투 키도 키움과 같은 비밀값 파일 변수와 검사(권한 600, 앱키 해시 일치)를 쓰고, 서버의 한투 키(`VALLY_KIS_APP_KEY`)와 같으면 거부한다([ADR 0039](0039-kis-key-and-token-are-vally-only.md)).
- **키 배정표**: 일 단위 배정은 별도 설정 파일(`supervise --shared-config`, 기본 `~/.config/vally/collector-shared.json`, 모르는 칸은 오류)에 둔다. 일 이름은 닫힌 열거형이다. 일마다 키 목록(순서가 우선순위), 주기, 일이 정하는 선택값을 두고 키마다 선택 항목 `total_per_second`를 둔다. 배정된 키는 `rest` 역할이어야 하고 그 일이 받는 증권사여야 한다. 같은 일에 키를 여럿 적으면 일이 나눌 단위를 키 수로 나눠 동시에 부른다. 데몬은 관측일 계획 때 배정표를 다시 읽고, 읽지 못하거나 검사에 걸리면 직전에 읽은 배정을 쓰고 경보한다. 장중에는 읽지 않으므로 배정을 바꾸는 데 재시작이 필요 없고 바뀐 배정은 다음 관측일 자식부터 쓰인다.
- **배정표가 없을 때**: 경로를 주지 않은(기본 경로) 때만 파일이 없어도 조용히 끈다. 데몬은 뜰 때와 계획 때 배정표를 읽어 공용 자료 일이 켜졌는지와 꺼진 이유(`no_file`·`unusable`·`no_rest_keys`·`no_jobs`)를 상태 API `shared_jobs`에 싣는다. 경로를 준 파일이 없거나, 읽지 못하고 직전 배정도 없거나, 활성 `rest` 키가 없으면 로그·상태 API로 곧바로 경고하고 텔레그램으로는 관측일 계획 판정에서 처음 한 번(복구 때 한 번) 경고한다. 배포의 판정 단계(`collector-restart --check`)도 `collector shared-check`로 같은 판정을 stderr 경고로 남기며 배포를 막지 않는다. `jobs`가 빈 배정표는 일부러 끈 것으로 보고 경고하지 않는다.
- **조회 풀**: 일 항목의 `keys`에 `"pool"`을 홀로 적으면 그 일은 `rest` 키 대신 **조회 풀**(`collector query --child`, 키움 수집 키의 REST 차선들)에서 돈다. 조각은 하나(나누지 않음)이고, 키움을 받는 공용 일은 모두 받는다. 일은 키 하나의 `KiwoomRest`와 조회 풀을 같은 `KiwoomPages` 코드로 부르고, 연속조회는 다음 키를 준 차선에서만 잇는다. `--query-pool`이 꺼져 있으면 돌리지 않고 경보한다. 풀은 `Background` 요청을 공용 몫으로 보고 전체 동시 칸의 15%(올림)를 보장한다. 공용 몫 안의 요청은 차선 한도를 넘어 받되 `Background` 우선순위 그대로 보내 화면 요청과 연속조회(`ScreenBulk`) 뒤에 선다. 몫을 넘는 공용 요청은 실패하지 않고 앞의 공용 요청이 끝나기를 기다린다. 공용 요청은 차선의 화면 칸 수와 따로 세므로 화면 요청의 칸을 차지하지 않는다. `rest` 역할은 한투 `rest` 키와, 풀에서 돌지 않는 일을 위해 둔다.
- **미리 만들지 않은 순위 조건**: 정해진 주기로 받는 순위는 기본 조건(`crates/shared-data/src/rankings.rs`의 `default_rankings`, 통합 시세)뿐이다. KRX·NXT나 다른 투자자·정렬처럼 그 밖의 조건은 누가 볼 때만 조회 풀이 받는다. 조합이 많아 모두 미리 받으면 보는 사람이 없어도 키움 호출이 몇 배로 늘기 때문이다. 같은 조건의 요청은 순위 캐시(`crates/server/src/rankings/cache.rs`)가 합치므로 호출 수는 사용자 수가 아니라 보고 있는 조건 수를 따른다. 쪽수는 미리 만드는 순위와 같은 5쪽까지다.
- **공용 자료 자식**: 데몬이 배정표에 든 `rest` 키마다 `collector shared --child` 하나를 띄운다. 토큰은 데몬이 발급해 stdin으로 준다(키움은 `KeyTokens`, 한투는 `KisAuth`와 키별 토큰 파일). 한투 자식은 요청마다 `appkey`·`appsecret` 헤더가 필요하므로 데몬이 `Command::Token` stdin 줄에 `app_key`·`app_secret`을 함께 실어 보낸다. 자식은 이를 요청 헤더 구성에만 쓰고, 토큰 발급은 데몬만 하며 비밀값은 argv·환경변수·로그·디스크에 남기지 않는다. 재시작 간격·한도·하트비트는 `collect` 자식과 같고 자식에 `PR_SET_PDEATHSIG`를 건다. 자식이 한도를 넘거나 키가 막히면 그 키의 일을 같은 일의 남은 키들에 다시 나눠 주고 사건 기록(`plan/<날짜>.events.jsonl`)에 남긴다.
- **일 실행기**: 일은 관측일 안의 시간대와 주기를 갖는다. 한 번이 주기를 넘으면 겹쳐 띄우지 않고 끝나자마자 다음을 시작하며 넘친 횟수를 센다. 모든 호출은 `Priority::Background`다(데몬 쪽 키에는 화면이 없다). 일 목록은 `crates/collector/src/shared/mod.rs` 한 곳이다.
- **키별 TR 한도**: 키움 한도는 [ADR 0035](0035-kiwoom-queue-counts-each-tr-per-second.md)처럼 TR마다 센다. `total_per_second`를 적은 키는 그 키의 `KiwoomRest` 합계 창을 그 값으로 켠다.

## Considered Options

- **서버가 데몬의 소켓 API로 묻기**: 요청마다 왕복이 생기고, 장중에 다시 시작할 수 없는 데몬이 서버의 요청을 받게 된다. 데몬이 쓰기만 하는 길이 데몬을 덜 흔든다.
- **새 크레이트로 형식을 나누지 않고 `server`에 두기(대체됨)**: 초기에는 `Cargo.lock` 변경을 피하고 `collector`가 이미 `server`에 의존한다는 이유로 공용 형식을 `server` 안에 두었다. 그러나 실행 파일 크레이트 `server`에 공용 형식·계약·증권사 코드가 묶여 있으면 `collector`·`shared-reads`·`rest-pool`·`api`가 `server` 전체를 끌어와 빌드 범위가 커지고 모듈 간 순환이 풀리지 않는다. 이에 `browser-contract`·`shared-data`·`broker-io` 세 크레이트로 분리하는 결정으로 대체했다.
- **기존 `contract` 크레이트에 브라우저 계약을 합치기**: `contract`는 기기·허브 와이어와 서명을 다루며 TS를 `contract/` 하위 폴더로 내보낸다. 합치면 브라우저 계약의 출력 경로와 의존 집합이 섞이므로 `browser-contract`를 따로 둔다.
- **`shared-data`를 `browser-contract`보다 먼저 분리하기**: 공용 자료 형식이 브라우저 계약 타입을 직접 참조하므로 계약 타입을 먼저 떼어 내지 않으면 `shared-data`가 `server`에 의존하게 된다. 계약 타입을 먼저 잎 크레이트로 옮기고 `shared-data`, `broker-io` 순으로 떼어 낸다.
- **`rest` 키도 `collect` 자식에서 REST를 부르게 하기**: 실시간 세션 하나의 panic이나 지연이 공용 자료와 수집을 함께 멈춘다. 자식을 나눠 서로를 지킨다.

## Consequences

- 서버는 `VALLY_SHARED_DATA_DIR`의 파일을 읽기만 한다.
- 배정표에 든 `rest` 키는 키 잠금과 토큰 파일을 데몬이 쥔다([ADR 0004](0004-dedicated-kiwoom-app-key.md)). 같은 앱키를 다른 프로세스가 쓰면 안 된다.
