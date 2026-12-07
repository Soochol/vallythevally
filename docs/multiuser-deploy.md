# 여러 사용자 서비스 배포

[ADR 0060](adr/0060-multi-user-service-splits-three-planes-with-gateway-cells-and-a-separate-vault-origin.md)의 `api`와 게이트웨이 셀을 한 호스트에 올리는 절차다. 실제로 켜는 일(호스트 마련, DNS·인증서, Cloudflare 규칙, 로그인 앱 등록)은 사용자 승인 뒤에 한다. 이 문서는 실행 파일과 비밀값을 어떻게 놓는지만 정한다.

## 실행 파일

| 파일 | 크레이트 | 하는 일 |
|---|---|---|
| `/opt/tikk/bin/tikk-api` | `api` | 로그인·문서·감사·입장권·모으기 예약 |
| `/opt/tikk/bin/broker-gw` | `broker-gw` | 게이트웨이 셀 하나. 키 도구도 겸한다 |
| `/opt/tikk/bin/feed-hub` | `feed-hub` + `feed-ingest` | 시세 노드 하나. 허브와 수집을 한 프로세스에서 채널로 잇는다 |

`python3 scripts/dev.py cargo build --release -p api -p broker-gw -p feed-hub`로 만든다. 셀은 `tikk-gw@<셀 번호>.service`로 여러 개 띄운다. 셀 번호는 `api`의 `TIKK_API_GW_CELLS`보다 작아야 한다.

## 서버 PC 배포 단계

서버 PC에서는 운영자 서버 배포(`deploy run`)가 공개용 묶음도 함께 바꾼다. 배포 설정의 단계에 다음 둘을 넣는다.

| 단계 | 스크립트 | 하는 일 |
|---|---|---|
| `multiuser-build` | `deploy/multiuser-build` | 배포 checkout에서 `tikk-api`·`feed-hub`·`broker-gw` release 빌드(컴파일 잠금 공유). `broker-gw`는 `server`를 기본 기능 없이 쓰므로 `-p server`를 같은 빌드에 넣어 내장 DuckDB 기능을 합친다 |
| `multiuser-install` | `deploy/multiuser-install` | `web/dist`를 복사해 `index.html`에 `tikk-vault`·`tikk-gw`·`tikk-rt-feed` meta를 넣고 공개 웹 폴더(`TIKK_WEB_DIR`, 기본 `~/vally-data/tikk-web`)에 맞춘 뒤 `tikk-api`·`tikk-feed`·`tikk-gw` 사용자 서비스를 다시 띄우고 Caddy 입구(`TIKK_EDGE_URL`, `Host: TIKK_PUBLIC_HOST`)가 응답하는지 본다 |

`multiuser-install`은 `vault-csp.caddy`가 바뀌었을 때 `TIKK_CADDY_RELOAD`(기본 `docker exec tikk-caddy caddy reload --config /etc/caddy/Caddyfile --address unix//tmp/caddy-admin.sock`, 서버 PC의 Caddy는 `tikk-caddy` 컨테이너로 돈다)로 Caddy를 다시 읽히고, 재적재·재시작이 실패하거나 관리 소켓이 살아나지 않으면 웹 폴더와 이전 `vault-csp.caddy`를 모두 되돌리고 실패한다(이전 파일이 없던 첫 롤아웃은 게시된 화면의 방식에 맞는 import 파일을 남긴다). 관리 소켓이 아직 없는 첫 전환은 `docker restart tikk-caddy`를 한 번 한다([직결 통합 배포](direct-rollout.md) 6단계). `multiuser-install`은 `web-build` 뒤에 둔다. 공개 웹 폴더는 Caddy 컨테이너가 bind mount로 거는 폴더라 폴더를 바꿔치지 않고 내용만 `rsync`로 맞춘다.

## 키 의식

루트 키는 금고가 게이트웨이 키 인증서를 믿는 근거다. 운영 호스트에 두지 않는다.

1. 오프라인 PC에서 `broker-gw new-root root.pk8`. 파일은 600으로 만들어지고, 표준 출력이 루트 공개키다. 이 값을 금고 번들 설정 `rootPublicKey`와 셀의 `TIKK_GW_ROOT_PUBLIC_KEY`에 넣는다.
2. 셀마다 `broker-gw new-seed`를 두 번 돌려 연결 키 시드와 임대 키 시드를 만든다.
3. 오프라인 PC에서 시드를 표준 입력으로 넣어 인증서를 만든다: `broker-gw certify root.pk8 <recipient> <일수>`. recipient는 1 이상이고(0은 금고 몫), 연결 키와 임대 키가 서로 달라야 한다. 일수는 400일까지다.
4. 증명 시드(`TIKK_GW_PROOF_SEED`)는 한 번 만들어 모든 셀이 같은 값을 쓴다. 셀을 옮겨 다시 붙는 브라우저의 토큰 증명이 맞아야 하기 때문이다.
5. 내부 토큰은 `api`의 `TIKK_API_INTERNAL_TOKEN`과 셀의 `TIKK_GW_INTERNAL_TOKEN`이 같은 값이다(공백 없는 32자 이상).

세 실행 파일은 env 파일 읽기·권한 검사·출처 검사·내부 토큰 비교·종료 신호(SIGTERM·SIGINT에 연결을 마저 끝내고 멈춤)를 `crates/service-env` 하나로 쓴다.

셀은 인증서의 공개키가 시드에서 나온 키와 다르거나, 루트 서명이 맞지 않거나, 남은 기간이 7일보다 짧으면 뜨지 않는다. 만료 전에 새 인증서를 넣고 셀을 하나씩 다시 띄운다. 임대 키 시드를 바꾸면 이미 맡긴 임대 봉투를 열 수 없으므로, 임대 키는 인증서만 갱신하고 시드는 유지한다.

## 비밀값 놓기

- env 파일은 `/etc/tikk/api.env`, `/etc/tikk/gw/<셀 번호>.env`다. 소유자 root, 권한 600. 예시는 `deploy/multiuser/gw.env.example`이다.
- 유닛은 `LoadCredential`로 파일을 넘긴다. 프로세스는 `$CREDENTIALS_DIRECTORY`의 0400 사본만 읽고, 권한이 다른 사용자에게 열린 파일은 거절한다.
- 값은 프로세스 메모리에만 있다. 셀은 디스크에 쓰지 않고, 로그에는 셀 번호·용량·임대 사용 여부만 남긴다.
- 임대 개인키를 외부 KMS에 두는 안은 [ADR 0065](adr/0065-multi-day-lease-keeps-a-sealed-broker-key-that-only-gateway-cells-open-for-signed-accumulate-rules.md)대로 아직 비밀 마운트로 둔다. 셀이 여러 호스트로 늘 때 다시 본다.

## 프로세스 제약

`deploy/multiuser/tikk-gw@.service`와 `tikk-api.service`가 건다.

- `DynamicUser=yes`: 셀마다 OS 사용자가 다르다. 시세 노드(`tikk-feed@.service`)만 예외로 수집기와 같은 사용자(`User=server`)로 돈다(수집 탭 소켓이 0600·폴더 0700이라서다).
- `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, `PrivateDevices`: 쓸 수 있는 경로가 없다. 예외는 `api`의 상태 폴더(`StateDirectory=tikk-api`) 하나다. `api`와 시세 노드(`tikk-feed@.service`)만 공용 자료 폴더(`/srv/tikk/shared`)를 읽기 전용으로 본다.
- `LimitCORE=0`, `ProtectProc=invisible`, `NoNewPrivileges`, `CapabilityBoundingSet=`(빈 값).
- seccomp: `SystemCallFilter=@system-service`에서 `@privileged @resources @mount @debug @cpu-emulation @obsolete`를 뺀다. 셀은 `MemoryDenyWriteExecute`도 건다.
- `systemd-analyze verify`로 두 유닛을 확인했다(실행 파일이 아직 없다는 경고만 남는다).

## api 운영 설정

- `TIKK_API_ACCUMULATE`는 기본이 꺼짐이다. `on`이면 `api`가 모으기 예약 실행을 하고 공개 모드 임대를 허용한다. 끈 채로 시작하면 남아 있는 임대를 회수한다.

## api DB 백업과 복구

`api` 저장소가 SQLite 파일(`TIKK_API_DB_PATH`)일 때의 절차다([ADR 0084](adr/0084-the-api-store-is-one-sqlite-file-held-by-one-process-and-writes-are-serialized-globally.md)). Postgres로 도는 동안에는 이 절의 타이머를 켜지 않는다. 서버 PC의 변경은 배포 담당이 사용자 승인 뒤에 한다.

### 파일 위치

| 배치 | `TIKK_API_DB_PATH` |
|---|---|
| 서버 PC(사용자 서비스) | `/home/server/vally-data/tikk-api/api.db`. 폴더 700, 파일 600 |
| `deploy/multiuser/tikk-api.service`(`DynamicUser`) | `/var/lib/tikk-api/api.db`. 유닛의 `StateDirectory=tikk-api`가 폴더를 700으로 만든다 |

값은 `api`가 읽는 env 파일에 적고 유닛의 `Environment=`에는 적지 않는다. 프로세스 환경 변수가 env 파일보다 앞서므로, 유닛에 적으면 env 파일의 `TIKK_API_DATABASE_URL`과 겹쳐 시작을 거부하고 Postgres로 되돌릴 수 없게 된다. `api`는 1초마다 스스로 `wal_checkpoint(PASSIVE)`를 돌린다.

저장소 유닛은 비정상 종료 2초 뒤 다시 띄운다(`RestartSec=2`). 서버 PC의 사용자 유닛은 저장소가 관리하지 않으므로 드롭인(`systemctl --user edit tikk-api`)에 같은 값을 넣는다.

### 스냅샷

`deploy/backup`은 SQLite 온라인 백업 API로 사본을 뜨고 `integrity_check`가 `ok`일 때만 남긴다. `api`가 쓰는 중에도 돈다.

| 부르는 곳 | 하는 일 |
|---|---|
| `deploy/backup`(배포 단계) | `vally.db` 백업에 이어 `api.db`가 있으면 로컬 스냅샷을 뜬다. 기본 위치에 파일이 없으면 건너뛴다. `TIKK_API_DB_PATH`를 줬는데 파일이 없으면 실패한다 |
| `deploy/backup api`(`tikk-backup.timer`, 한 시간마다) | `api.db`만 스냅샷을 뜨고, 원격 보관 설정이 있으면 암호화해 올린다. 파일이 없으면 실패한다 |

- 로컬 사본은 `<VALLY_DATA_DIR>/backups/tikk-api/hourly/`에 최근 48개, `daily/`에 날짜마다 마지막 것 30개를 둔다. 폴더 700, 파일 600.
- 스냅샷은 압축하지 않은 전체 사본이다. DB가 커지면 `(48 + 30) × DB 크기`까지 디스크를 쓴다(일별 사본은 같은 파일의 하드 링크라 시간별에 남아 있는 동안은 더 쓰지 않는다).
- 유닛이 실패하면 `vally-collector-alert-telegram`으로 알린다.

### 원격 보관(Cloudflare R2, age)

스냅샷을 gzip으로 줄이고 [age](https://age-encryption.org) 공개키로 암호화한 파일만 올린다. Litestream 연속 복제는 쓰지 않는다. age를 지원하는 Litestream(0.3.x)은 서버에 공개키만 두면 다시 시작한 뒤 `cannot determine replica position`만 남기고 복제를 멈추고(0.3.14로 재현), 0.5.x는 age를 지원하지 않는다. 그래서 잃을 수 있는 구간은 10초가 아니라 **최대 1시간**이다.

1. **키 쌍**: 서버 PC가 아닌 곳에서 `age-keygen -o tikk-backup-identity.txt`로 X25519 키를 만든다(age 1.3 이상은 `-pq=false`를 붙인다. 서버 PC 배포판의 age는 후양자 공개키를 읽지 못할 수 있다). 개인키 파일은 오프라인 매체와 개발 PC 비밀 저장소 두 곳에만 둔다. R2와 서버 PC에는 두지 않는다. 개인키를 잃으면 원격 백업은 열 수 없다.
2. **R2**: 버킷을 만들고 그 버킷만 읽고 쓰는 API 토큰을 낸다. 수명 주기 규칙으로 `tikk-api/hourly/`는 3일 뒤, `tikk-api/daily/`는 30일 뒤 지운다. 스크립트는 원격 객체를 지우지 않는다.
3. **서버 PC**: `age`를 설치하고 `~/.config/vally/tikk-offsite`(600)에 아래 다섯 줄을 적는다. 값은 저장소·보고·로그에 남기지 않는다.

   ```
   age_recipient=<age1로 시작하는 공개키>
   endpoint=https://<R2 계정 ID>.r2.cloudflarestorage.com
   bucket=<버킷 이름>
   access_key_id=<토큰 ID>
   secret_access_key=<토큰 비밀>
   ```

4. **타이머**: `api.db`가 생긴 뒤(SQLite 전환 뒤) 한 번 설치한다. 이후 유닛 변경은 `deploy/multiuser-install`이 설치된 파일에만 반영한다.

   ```sh
   cp ~/apps/vallythevally/deploy/systemd/tikk-backup.service ~/apps/vallythevally/deploy/systemd/tikk-backup.timer ~/.config/systemd/user/
   systemctl --user daemon-reload
   systemctl --user enable --now tikk-backup.timer
   systemctl --user start tikk-backup.service
   journalctl --user -u tikk-backup -n 20
   ```

   마지막 줄에 `원격 보관:`이 보여야 한다. 성공한 시각은 `backups/tikk-api/last-upload`에 남는다. 이 타이머는 서버 PC의 사용자 서비스 배치용이다.

### 복구

1. `tikk-backup.timer`와 `tikk-api`를 멈춘다.
2. 지금의 `api.db`, `api.db-wal`, `api.db-shm`을 함께 다른 폴더로 옮긴다. 지우지 않는다.
3. 사본을 고른다. 디스크가 살아 있으면 `backups/tikk-api/`의 파일을 그대로 쓴다. 아니면 R2에서 내려받아 **개인키가 있는 PC에서** 푼다. 개인키는 서버 PC로 옮기지 않는다.

   ```sh
   age --decrypt --identity tikk-backup-identity.txt api-<시각>.db.gz.age | gunzip > api.db
   ```

4. `python3 -c 'import sqlite3;print(sqlite3.connect("api.db").execute("pragma integrity_check").fetchone())'`가 `('ok',)`인지 본 뒤 `TIKK_API_DB_PATH`에 두고 권한 600을 건다. 옛 `-wal`·`-shm`이 남아 있으면 안 된다.
5. **서비스를 열기 전에 반드시** `api`의 복구 도구로 모든 계정의 `order_version`을 크게 올리고 문서의 `purged_through_seq`를 올린다. 되살린 DB는 번호가 뒤로 가 있어, 탭과 워커가 되살린 서버의 장부 스냅샷을 모두 버린다([ADR 0083](adr/0083-the-server-order-ledger-is-the-only-truth-of-unresolved-orders-and-clients-swap-in-versioned-snapshots.md)). 도구가 없는 판으로는 복구한 파일로 서비스를 열지 않는다.
6. `tikk-api`를 띄우고 로그인·문서·감사 읽기를 확인한 뒤 타이머를 다시 켠다.
7. 사용자에게 알릴 것: 사본 시각 뒤에 낸 주문은 장부에 없다. 열린 주문은 증권사에서 확인해야 한다.

복구 연습은 개시 전에 한 번, 그 뒤 분기마다 한다. 개인키를 꺼내 오는 단계부터 R2 객체 복원 → `integrity_check` → 전 계정 감사 해시 사슬 검증 → 임시 포트로 띄워 로그인까지다.

## 배포 되돌리기

- Postgres 마이그레이션 `0025`가 한 번 적용된 DB에는 그 앞의 `tikk-api` 바이너리가 뜨지 않는다(sqlx가 적용된 마이그레이션이 없다며 거절한다). 이전 커밋을 그대로 다시 배포해 되돌릴 수 없다. 마이그레이션 파일은 남기고 문제의 코드만 `git revert`하는 PR을 머지해 배포한다.
- `TIKK_API_DATABASE_URL`과 `TIKK_API_DB_PATH` 사이를 env로 바꾸면 그 뒤에 쌓인 쓰기는 넘어가지 않는다.

## 시세 노드

`tikk-feed@<허브 번호>.service`가 `/etc/tikk/feed/<허브 번호>.env`(600)를 읽는다. 예시는 `deploy/multiuser/feed.env.example`이다.

- `TIKK_FEED_TAP_DIR`는 수집기 `--hub-tap` 폴더의 절대 경로다(필수). 노드는 키마다 `hub-tap-v1/<키 이름>.sock`에 붙는다. 노드는 증권사에 접속하지 않으므로 증권사 키를 두지 않는다.
- `TIKK_FEED_KEYS`와 `TIKK_FEED_SOURCE`는 relay-3에서 없앴다. env에 남아 있으면 노드가 값을 찍지 않고 시작을 거부한다.
- `TIKK_FEED_MAX_CONNECTIONS_PER_ACCOUNT`는 노드 프로세스 하나에서 계정당 허용하는 최대 WebSocket 연결 수다(기본 5, 1 이상 정수). 상한을 넘은 새 연결은 업그레이드 뒤 `4029 connection_limit`로 닫고 기존 연결은 유지한다. 노드가 여럿이면 노드마다 따로 센다.
- `TIKK_FEED_SHARED_DIR`는 수집기가 기록하는 공용 자료 폴더의 절대 경로다(선택, 예 `/srv/tikk/shared`). 설정하면 시세 노드가 `whales/<관측일>/*.jsonl`·`flow_links/<관측일>/*.jsonl`·종목 목록(`symbols`)을 읽기 전용으로 꼬리 읽어 `WHALE:ALL` 스트림을 내고, 비워 두면 `WHALE:ALL` 구독을 `unsupported_stream`으로 거절한다.
- `TIKK_FEED_ACCOUNT_SYMBOLS`는 계정당 허용하는 서로 다른 주식 수다(기본 100, 1 이상 정수). 같은 계정의 모든 연결·채널을 합쳐 센다. 규칙은 [`feed-hub.md`](feed-hub.md)의 계정 몫이다.
- `TIKK_FEED_COLLECTOR_PLAN_DIR`는 수집기 배정 파일 폴더(`<수집 데이터>/plan`)의 절대 경로다(필수). 그날 배정 파일에 없는 주식 구독을 `not_collected`로 거절한다. 파일 읽기와 파일이 없을 때의 동작은 [`feed-hub.md`](feed-hub.md)의 수집 종목 제한이다.
- NXT 상장 목록(`NxtListing`)은 비어 있는 채로 시작한다. NXT 예상 체결 이어 붙이기는 NXT 체결을 한 번 받은 종목부터 쓴다.
- 이 PC에서 실제 바이너리는 띄우지 않았다. 세션이 열리면 키움에 접속할 수 있어서다. 설정은 `crates/feed-hub/tests/node.rs`, 수집 경로는 합성 소켓 시험이 확인한다.

### F2·F3 같은 배포 절차서

수집 탭 전환(F2)과 운영자 키 중계 삭제(F3, relay-3)를 한 번의 배포로 한다. relay-2는 운영에 먼저 배포하지 않는다. 서버 PC의 변경(키 이동, env 편집, 드롭인, 재시작)은 이 문서를 보고 배포 담당이 한다. 설정 파일은 서버 PC 안에서만 고치고 키 원문은 이 저장소와 보고, 로그에 적지 않는다. 통합 배포 전체 순서는 `docs/direct-rollout.md`가 이 절을 링크로 부른다.

1. **언제**
   - 장 밖에서 한다. 장중 배포는 미룬다.
   - 키움 정기 단절 시간(월~토 07:50~07:55, 일 05:00~05:15)을 피한다.
   - 그날 배정 파일 `<수집 데이터>/plan/<오늘 YYYYMMDD>.json`이 있는 때에 한다. 파일이 없으면 시작 때 모든 주식 구독이 `not_collected`가 된다.
2. **백업**: 시세 노드 env(`/etc/tikk/feed/<번호>.env`)와 수집기 키 목록 파일을 서버 PC 안에 날짜가 붙은 사본(권한 600)으로 둔다. 저장소와 보고로 옮기지 않는다.
3. **키 이동(F2)**
   - `TIKK_FEED_KEYS`의 키를 수집기 키 목록으로 옮긴다. 위치와 형식은 [`hoga-collector.md`](hoga-collector.md)를 따른다.
   - 수집기를 다시 띄운 뒤 `hub-tap-v1/<키 이름>.sock`이 키마다 생기는지 본다. 키 하나가 수집 종목을 190개 늘린다.
   - 배정 파일의 `keys[].stocks`가 비어 있지 않은지, 시장 단위를 맡는 키(`market_types`에 `0J`·`1h`)가 있는지 본다.
4. **노드 env**
   - `TIKK_FEED_KEYS`와 `TIKK_FEED_SOURCE` 줄을 지운다. 남아 있으면 노드가 시작을 거부한다. 재시작 전에 두 줄이 없는지 `grep -c`로 확인하고 결과(0)만 기록한다. 값은 찍지 않는다.
   - `TIKK_FEED_TAP_DIR`과 `TIKK_FEED_COLLECTOR_PLAN_DIR`을 넣는다.
5. **사용자·경로**
   - 허브와 수집기의 실행 사용자가 같은지 `ps -o user= -p <각 프로세스>`로 확인한다. 소켓은 0600, 폴더는 0700이라 다르면 붙지 못하므로 다르면 진행하지 않는다. 시세 노드 유닛은 `User=server`다.
   - 유닛이 `ProtectHome=tmpfs`라 `/home` 아래가 비어 보인다. 드롭인(`systemctl edit tikk-feed@<번호>`)의 `BindReadOnlyPaths=`에 배정 폴더와 소켓 폴더만 연다. 수집기 키 파일 등 다른 경로는 열지 않는다. 소켓 경로는 108바이트 미만이다.
6. **재시작**: 새 바이너리를 배포한 뒤 수집기(키를 바꿨을 때) → 시세 노드 순서로 다시 띄운다.
7. **첫 30분 확인**
   - 시세 노드 로그에 시작 줄(`시세 노드를 열었다`)이 보이고 경고(`수집 종목 배정을 읽지 않는다`)가 없다. 시작 거부 문구가 보이면 4번을 다시 본다.
   - 수집기 상태의 `hub_connected`가 키마다 참이고 `hub_sent`가 늘며 `hub_dropped`가 늘지 않는다.
   - 수집기의 `hub_tap` 사건(`connected`·`sent`·`dropped`·`dropped_idle`)과 수집 지연을 본다. `dropped`가 늘거나 수집 지연이 전환 전보다 커지면 `hub_tap`을 끈다(수집기 `hub_tap=false`).
   - 웹에서 체결·호가가 실시간으로 흐른다. 수집기를 잠깐 멈추면 해당 키 종목에 끊김 표시가 뜨고 다시 켜면 돌아온다.
   - 웹의 거절(`not_collected`)이 수집 종목이 아닌 종목에만 나온다.
8. **되돌리기**: 설정만으로는 되돌릴 수 없다.
   - 이 변경(필요하면 relay-2까지)을 `git revert`하는 PR을 chute로 머지하고 배포한다.
   - 2번의 env 백업을 되살리고 키를 시세 노드 env로 되돌린다.

## 원본 서버

`deploy/multiuser/Caddyfile`이 세 호스트의 TLS와 헤더를 맡는다. 이 PC에는 Caddy가 없어 문법 검사(`caddy validate`)는 아직 돌리지 않았다. 헤더 값은 `web/src/vault/headers.test.ts`가 `headers.ts`와 대조한다.

- `tikk.trading`: 정적 번들(`/opt/tikk/web`)과 `api`(`/v1/*`, `/api/*`). `/internal/*`과 `/vault.html`은 404다. 앱 CSP는 ADR 0060대로 `rt.`·`gw.`·금고 출처만 연다.
- `vault.tikk.trading`: `vault.html`·`/assets/*`·`vault-config.json`(`/etc/tikk/vault`)만 내준다. 금고 CSP와 `Origin-Agent-Cluster: ?1`은 금고 문서에 건다.
- `rt.tikk.trading`: `/v1/feed`만 시세 노드(`127.0.0.1:8792`)로 넘긴다.
- `gw.tikk.trading`: 셀 하나(`127.0.0.1:8791`)로 넘긴다. `/internal/*`은 404다. `api`는 루프백으로 셀의 내부 경로를 부른다.
- `api`의 공용 읽기에는 계정별 한도가 있다([`shared-reads.md`](shared-reads.md)).

## 아직 정하지 않은 것

- 셀이 여럿일 때 브라우저가 입장권의 셀로 가는 길: 지금 웹은 게이트웨이 주소 하나만 안다. 셀별 호스트 이름(`gw-<셀>.`)과 입장권 응답의 주소 중 하나를 골라야 한다. 그때까지 `TIKK_API_GW_CELLS=1`로 띄운다.

- 셀 사이 키 임대 표: 셀마다 `MemoryLeases`다. `api`가 계정을 한 셀에 묶으므로 같은 계정의 키는 한 셀에 모이지만, 다른 계정이 같은 앱키를 넣으면 두 셀이 동시에 쥘 수 있다.
- 공개 호스트 이름의 TLS 종료·L4 부하분산·고정 IP·Cloudflare 규칙은 운영 점검표에 이어 적는다.
