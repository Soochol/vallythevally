# 여러 사용자 서비스 배포

`api`와 시세 노드를 한 호스트에 올리는 절차다([ADR 0082](adr/0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md), [ADR 0085](adr/0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md)). 이 문서는 실행 파일과 비밀값을 어떻게 놓는지만 정한다.

## 실행 파일과 배포 단계

`/opt/tikk/bin/tikk-api`(`crates/api`)와 `/opt/tikk/bin/feed-hub`(`crates/feed-hub` + `feed-ingest`, 허브와 수집을 한 프로세스에서 잇는 시세 노드)다. `deploy/multiuser-build`가 만든다.

서버 PC 배포(`scripts/deploy.py`, [서버 PC 실서버 운영](server-operations.md#배포))가 공개용 묶음을 바꾼다. 다음 둘이 그 단계에 든다.

- `multiuser-build`(`deploy/multiuser-build`): 빌드 폴더에서 `tikk-api`(복구 도구 포함)·`feed-hub` release 빌드. `api`가 `server`를 기본 기능 없이 쓰므로 `-p server`를 같은 빌드에 넣는다.
- `multiuser-install`(`deploy/multiuser-install`): `web/dist`를 공개 웹 폴더(`TIKK_WEB_DIR`, 기본 `~/vally-data/tikk-web`)에 맞추고 `tikk-api`·`tikk-feed` 사용자 서비스를 다시 띄우고 Caddy 입구(`TIKK_EDGE_URL`, `Host: TIKK_PUBLIC_HOST`)가 응답하는지 본다. 응답하면 남아 있는 `tikk-gw` 사용자 유닛을 중지·비활성화하고 `api` 도구와 설치돼 있는 백업·복제·감시 유닛도 맞춘다([서버 PC에 설치](#서버-pc에-설치)).

`multiuser-install`은 `vault-csp.caddy`가 바뀌었을 때 `TIKK_CADDY_RELOAD`(기본 `docker exec tikk-caddy caddy reload --config /etc/caddy/Caddyfile --address unix//tmp/caddy-admin.sock`)로 Caddy를 다시 읽힌다. 재적재·재시작이 실패하거나 관리 소켓이 살아나지 않으면 웹 폴더와 이전 `vault-csp.caddy`를 되돌리고 실패한다. 관리 소켓이 아직 없는 첫 전환은 `docker restart tikk-caddy`를 한 번 한다. `multiuser-install`은 `web-build` 뒤에 둔다. 공개 웹 폴더는 Caddy 컨테이너가 bind mount로 거는 폴더라 폴더를 바꿔치지 않고 내용만 `rsync`로 맞춘다. 새 판에 없는 `assets/` 파일은 배포 전에 연 탭이 나중에 받을 수 있어, 판에서 빠진 배포부터 `TIKK_ASSET_KEEP_DAYS`(기본 7)일 동안 남기고 그 뒤의 배포에서 지운다. 마지막으로 성공한 판의 파일 목록은 웹 폴더 옆 `tikk-web.assets-live`에 둔다.

## 비밀값 놓기

- env 파일은 `/etc/tikk/api.env`, `/etc/tikk/feed/<허브 번호>.env`다. 소유자 root, 권한 600. 예시는 `deploy/multiuser/api.env.example`과 `deploy/multiuser/feed.env.example`이다.
- 유닛은 `LoadCredential`로 파일을 넘긴다. 프로세스는 `$CREDENTIALS_DIRECTORY`의 0400 사본만 읽고, 권한이 다른 사용자에게 열린 파일은 거절한다.

## 프로세스 제약

`deploy/multiuser/tikk-api.service`와 `deploy/multiuser/tikk-feed@.service`가 건다(`DynamicUser`, `ProtectSystem=strict`, seccomp 등). 시세 노드만 예외로 수집기와 같은 사용자(`User=server`)로 돈다(수집 탭 소켓이 0600·폴더 0700이라서다). `api`가 쓸 수 있는 경로는 `StateDirectory=tikk-api` 하나다.

## api 운영 설정

- `TIKK_API_INTERNAL_TOKEN`은 운영 내부 경로 `/internal/v1/signup`·`/internal/v1/ai/limits` 및 `tikk-watch`용으로만 쓴다.
- `TIKK_API_VISITOR_CHARTS`·`TIKK_API_VISITOR_REALTIME`(`0`·`1`, 기본 `0`): 운영자가 `/ops`에서 방문자 공개 범위를 고른 적이 없을 때 쓰는 값이다. 한 번 고르면 저장된 값이 앞서고 이 값을 바꿔도 효과가 없다. `CHARTS`만 켜면 차트 조회가 열리고, 둘 다 켜면 호가·체결·호가 복기 조회와 방문자 입장권(`POST /v1/visitor-tickets`)까지 열린다. `REALTIME`만 켠 것은 쓰지 않는다. 여는 조회는 `crates/api/src/visitor_reads.rs`, 방문자 읽기 한도는 `crates/api/src/read_limit.rs`에 있다.
- 방문자는 `TIKK_API_CLIENT_IP_HEADER`가 알려 준 주소(IPv6는 /64)별로 센다. 이 값이 없으면 모든 방문자를 한 주소로 센다.
- 방문자에게 실시간을 열려면 방문자 입장권을 받는 `feed-hub`가 떠 있어야 한다. 환경 변수로 열 때도 `/ops`에서 열 때도 같다. 허브를 `api`보다 먼저, 또는 함께 올린다.

## api DB 백업과 복구

`api` 저장소는 SQLite 파일(`TIKK_API_DB_PATH`)이다([ADR 0084](adr/0084-the-api-store-is-one-sqlite-file-held-by-one-process-and-writes-are-serialized-globally.md)). 저장소 자체의 설정과 복구 도구는 [api 저장소](api-store.md)에 있다. 서버 PC의 변경은 배포 담당이 사용자 승인 뒤에 한다.

백업은 두 겹이다.

| 겹 | 수단 | 되돌릴 수 있는 지점 | 막는 사고 |
|---|---|---|---|
| ① 로컬 연속 복제 | `tikk-litestream`(Litestream 0.5.19, 암호화 없음) | 약 10초 전. 최근 48시간 안의 시각 | 잘못 지움, 잘못된 배포, 파일 손상 |
| ② 원격 시간별 스냅샷 | `tikk-backup.timer` → age 암호화 → Cloudflare R2 | 최대 1시간 전 | 서버 PC나 디스크를 잃음 |

**흔한 사고는 ①로 10초 전, 서버 PC 유실은 ②로 1시간 전으로 돌아간다.**

- 서버 PC에는 SSD가 하나라 ①의 복제본은 원본과 **같은 디스크**에 있다. 디스크가 죽으면 ①과 로컬 스냅샷은 함께 사라진다. 디스크를 더 달면 `TIKK_LITESTREAM_DIR`만 바꾼다.
- ②는 R2 버킷·토큰과 age 키가 준비되기 전까지 **꺼져 있다.** 그동안은 서버 PC 밖에 사본이 없다. `tikk-watch`가 하루 한 번 "원격 보관(R2)이 꺼져 있습니다"를 보내고 `tikk-watch status`에도 `원격 보관(R2): 꺼짐`으로 보인다.

### 파일 위치

| 배치 | `TIKK_API_DB_PATH` |
|---|---|
| 서버 PC(사용자 서비스) | `/home/server/vally-data/tikk-api/api.db`. 폴더 700, 파일 600 |
| `deploy/multiuser/tikk-api.service`(`DynamicUser`) | `/var/lib/tikk-api/api.db`. 유닛의 `StateDirectory=tikk-api`가 폴더를 700으로 만든다 |

`api`의 값은 `api`가 읽는 env 파일에 적고 `tikk-api` 유닛의 `Environment=`에는 적지 않는다. 프로세스 환경 변수가 env 파일보다 앞선다.

백업·복제·감시 유닛은 `api`의 env 파일을 읽지 않는다. 기본 경로(`~/vally-data/tikk-api/api.db`, 복제본 `~/vally-data/backups/tikk-api/replica`)와 다르게 둘 때만 `~/.config/vally/tikk-ops.env`(600)에 적는다.

```
TIKK_API_DB_PATH=<api env의 값과 같은 절대 경로>
TIKK_LITESTREAM_DIR=<복제본 폴더의 절대 경로>
VALLY_DATA_DIR=<로컬 스냅샷을 둘 데이터 폴더>
```

`DynamicUser` 배치에서 root로 `tikk-api-restore`를 돌려 만든 `api.db`는 root 소유다. systemd는 상태 폴더의 소유자가 이미 맞으면 안의 파일 소유자를 바꾸지 않으므로, `api`를 띄우기 전에 폴더와 같은 소유자로 맞추고 확인한다.

```sh
sudo chown --reference="$(sudo readlink -f /var/lib/tikk-api)" /var/lib/tikk-api/api.db
sudo ls -ln /var/lib/tikk-api/
```

`tikk-backup`·`tikk-litestream`·`tikk-watch`는 서버 PC의 사용자 서비스 배치용이다. `DynamicUser` 배치에서는 다른 사용자가 `api.db`를 읽을 수 없어 그대로 쓰지 못한다.

저장소의 `tikk-api` 유닛은 비정상 종료 2초 뒤 다시 띄운다(`RestartSec=2`). 서버 PC의 `tikk-api` 사용자 유닛은 저장소가 관리하지 않으므로 드롭인(`systemctl --user edit tikk-api`)에 같은 값을 넣는다.

### 로컬 연속 복제(Litestream)

설정은 [`deploy/multiuser/litestream.yml`](../deploy/multiuser/litestream.yml)이다. 10초마다 바뀐 쪽을 복제 폴더에 쓰고, 하루 한 번 전체 스냅샷을 뜨며, 48시간을 남긴다. 오래된 구간일수록 되돌릴 수 있는 지점의 간격이 성겨진다. DB 폴더에 Litestream의 상태 폴더 `.api.db-litestream`이 생긴다. 복제본은 **암호화하지 않은** 사용자 자료이므로 폴더를 700으로 두고 서버 PC 밖으로 그대로 옮기지 않는다.

실행 파일은 한 번 놓는다.

```sh
mkdir -p /tmp/litestream && cd /tmp/litestream
curl -fsSLO https://github.com/benbjohnson/litestream/releases/download/v0.5.19/litestream-0.5.19-linux-x86_64.tar.gz
echo "35d6df14ea5462e442a56f819318a6fd305ae7d9f8a5d9b71b27662124c2ec87  litestream-0.5.19-linux-x86_64.tar.gz" | sha256sum -c
tar -xzf litestream-0.5.19-linux-x86_64.tar.gz litestream && install -m 755 litestream ~/.local/bin/litestream
```

### 스냅샷

`deploy/backup`이 `integrity_check`가 `ok`일 때만 gzip으로 줄여 남긴다. `api`가 쓰는 중에도 돈다.

- `deploy/backup`(배포 단계): `vally.db` 백업에 이어 `api.db`가 있으면 로컬 스냅샷을 뜬다. 기본 위치에 파일이 없으면 건너뛰고, `TIKK_API_DB_PATH`를 줬는데 파일이 없으면 실패한다.
- `deploy/backup api`(`tikk-backup.timer`, 한 시간마다): `api.db`만 스냅샷을 뜨고, 원격 보관 설정이 있으면 암호화해 올린다.
- 로컬에는 `<VALLY_DATA_DIR>/backups/tikk-api/daily/api-<날짜>.db.gz`를 **날짜마다 하나, 최근 7개** 둔다. 같은 날의 다음 실행이 덮어쓴다. 폴더 700, 파일 600. 시간 단위의 과거 시점은 ①과 ②가 맡는다.
- 실행마다 압축 전 사본 하나만큼의 빈 공간을 잠깐 더 쓴다.

### 원격 보관(Cloudflare R2, age)

스냅샷을 gzip으로 줄이고 [age](https://age-encryption.org) 공개키로 암호화한 파일만 올린다.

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

4. `systemctl --user start tikk-backup.service` 뒤 `journalctl --user -u tikk-backup -n 20`에 `원격 보관:`이 보여야 한다. 성공한 시각은 `backups/tikk-api/last-upload`에 남는다.

### 서버 PC에 설치

초기 배치 때(`api.db`가 생긴 뒤) 한 번 한다. 이후의 유닛·드롭인 변경은 `deploy/multiuser-install`이 **설치돼 있는 파일에만** 반영하고, `tikk-litestream`이 설치돼 있으면 설정을 다시 읽게 재시작한다. 같은 스크립트가 서비스 응답을 확인한 뒤 `tikk-api-restore`를 `~/.local/bin`(`TIKK_TOOLS_DIR`)에 놓는다.

1. 텔레그램 설정(`~/.config/vally/telegram`, 600)과 `~/.local/bin/vally-collector-alert-telegram`이 있는지 본다. 위의 Litestream 실행 파일을 놓는다.
2. `tikk-watch`가 읽을 `api` 설정을 정한다. 기본은 `~/.config/vally/tikk-api.env`다. 다른 곳이면 `tikk-ops.env`의 `TIKK_WATCH_API_ENV`에 경로를 적는다. `api`가 읽는 파일을 이 사용자가 열 수 없으면 `TIKK_API_BIND`·`TIKK_API_INTERNAL_TOKEN`·`TIKK_API_DB_PATH` 세 줄만 담은 600 파일을 따로 둔다. 토큰을 바꾸면 이 파일도 바꾼다.
3. 유닛과 실패 알림 드롭인을 놓는다.

   ```sh
   cd ~/apps/vallythevally/deploy/systemd
   cp tikk-backup.service tikk-backup.timer tikk-litestream.service tikk-watch.service tikk-watch.timer 'tikk-watch-alert@.service' ~/.config/systemd/user/
   for unit in tikk-api tikk-feed cloudflared-tikk; do
       install -D -m 644 tikk-watch-onfailure.conf ~/.config/systemd/user/$unit.service.d/tikk-watch.conf
   done
   systemctl --user daemon-reload
   systemctl --user enable --now tikk-litestream.service tikk-backup.timer
   systemctl --user start tikk-backup.service
   systemctl --user enable --now tikk-watch.timer
   ~/apps/vallythevally/deploy/systemd/tikk-watch status
   ```

4. `status`는 유닛 파일의 환경을 읽지 않는다. `tikk-ops.env`를 쓴다면 `set -a; . ~/.config/vally/tikk-ops.env; set +a` 뒤에 돌린다. 실패 알림은 `systemctl --user start 'tikk-watch-alert@tikk-drill.service.service'`로 한 번 받아 본다.

### 복구

백업 파일을 그대로 `TIKK_API_DB_PATH`에 놓지 않는다. 반드시 `tikk-api-restore restore`를 거친다. 이 도구가 모든 계정의 `order_version`과 문서 순번을 올려, 열려 있던 탭과 워커가 되살린 서버의 스냅샷을 버리지 않게 한다([api 저장소의 복구](api-store.md#복구), [ADR 0083](adr/0083-the-server-order-ledger-is-the-only-truth-of-unresolved-orders-and-clients-swap-in-versioned-snapshots.md)).

1. 감시와 쓰는 쪽을 멈춘다.

   ```sh
   systemctl --user stop tikk-watch.timer tikk-backup.timer tikk-api tikk-litestream
   ```

2. 지금의 DB와 복제본을 **함께** 옮겨 둔다. 지우지 않는다. 옛 상태 폴더나 복제본을 남긴 채 새 DB에 Litestream을 붙이지 않는다.

   ```sh
   db=~/vally-data/tikk-api/api.db
   aside=~/vally-data/tikk-api-incident-$(date +%Y%m%d-%H%M%S)
   mkdir -m 700 "$aside"
   for found in "$db" "$db-wal" "$db-shm" "$(dirname "$db")/.api.db-litestream"; do
       [ ! -e "$found" ] || mv "$found" "$aside"/
   done
   mv ~/vally-data/backups/tikk-api/replica "$aside"/replica
   ```

3. 원본을 고른다. 위에서부터 쓸 수 있는 첫 번째다.

   - **① 로컬 복제본**(디스크가 살아 있음). 아래는 가장 최근 지점이다. 사고 시각 직전을 원하면 `-o` 앞에 `-timestamp <UTC 시각, 예: 2026-01-02T03:04:05Z>`를 더한다.

     ```sh
     TIKK_API_DB_PATH="$db" TIKK_LITESTREAM_DIR="$aside/replica" ~/.local/bin/litestream restore \
       -config ~/apps/vallythevally/deploy/multiuser/litestream.yml \
       -o "$aside/source.db" "$db"
     ```

   - **로컬 일별 스냅샷**(복제본을 못 씀): `gunzip -c ~/vally-data/backups/tikk-api/daily/api-<날짜>.db.gz > "$aside/source.db"`
   - **② R2**(서버 PC나 디스크를 잃음): **개인키가 있는 PC에서** 내려받아 풀고, 푼 파일만 새 서버의 `$aside/source.db`로 옮긴다. 개인키는 서버 PC로 옮기지 않는다.

     ```sh
     age --decrypt --identity tikk-backup-identity.txt api-<시각>.db.gz.age | gunzip > source.db
     ```

4. `~/.local/bin/tikk-api-restore restore "$aside/source.db" "$db"`. 검사(무결성·외래 키·감사 해시 사슬)에 실패하면 대상 파일을 남기지 않는다. 다음 원본으로 간다.
5. `tikk-api`를 띄우고 [api 저장소](api-store.md#복구)의 확인 항목(`/internal/v1/health`의 `storage`, 로그인, 문서·감사·주문 장부 읽기)을 본다. 그다음 `systemctl --user start tikk-litestream tikk-backup.service`, `systemctl --user start tikk-backup.timer tikk-watch.timer`.
6. 사용자에게 알릴 것: 원본 시각 뒤에 낸 주문은 장부에 없다. 열린 주문은 증권사에서 확인해야 한다. 그 구간의 로그아웃·탈퇴·가입 설정·AI 한도 변경도 되돌아온다.

옮겨 둔 폴더에는 사용자 자료가 있다. 복구를 확인한 뒤 지운다. 복구 연습은 개시 전에 한 번, 그 뒤 분기마다 [api 저장소의 복구 연습](api-store.md#복구-연습)대로 하고, ①과 ② 원본을 둘 다 써 본다(②는 개인키를 꺼내 오는 단계부터).

## 감시와 알림

`tikk-watch.timer`가 1분마다 [`deploy/systemd/tikk-watch`](../deploy/systemd/tikk-watch)를 돌리고 수집기와 같은 텔레그램 알림 스크립트로 보낸다. 같은 알림은 한 시간에 한 번이다(원격 보관 꺼짐·AI 예산·설정 파일 문제는 하루에 한 번). 보내지 못하면 다음 실행에서 다시 보낸다. 대상과 기준은 스크립트에 있다(유닛, `api` health, 저장소 점유·크기, 디스크 여유, 스냅샷·원격 보관·복제 지연, 가입·동시 접속·AI 예산). 동시 접속 경고는 `TIKK_WATCH_FEED_PORT`의 시세 노드가 `/internal/v1/health`로 답하는 연결 수와 지금 상한으로 판정한다.

**디스크 여유가 10% 아래면 가입을 `paused`로 바꾼다.** 다시 여는 것은 사람이 한다.

`tikk-watch status`는 알림·가입 변경·상태 저장 없이 지금 값을 보여 준다. 기준을 바꾸려면 `tikk-ops.env`에 `TIKK_WATCH_UNITS`, `TIKK_WATCH_SQLITE_UNITS`, `TIKK_WATCH_FEED_PORT`, `TIKK_WATCH_DB_MB`, `TIKK_WATCH_WAL_MB`, `TIKK_WATCH_DISK_WARN_PERCENT`, `TIKK_WATCH_DISK_PAUSE_PERCENT`를 적는다.

`tikk-*` 유닛이 실패하면 `OnFailure=`가 `tikk-watch-alert@`로 바로 알린다. 유닛 하나의 알림은 두 경로를 합쳐 한 시간에 한 번이다.

**외부 감시.** 서버 PC나 집 회선이 통째로 끊기면 안에서 보내는 알림은 오지 않는다. 집 밖에서 `https://retrading.io/api/server-mode`가 200인지 1분마다 보는 감시를 하나 둔다. 무료 가동 감시 서비스(넘기는 것은 이 URL 하나)를 쓰거나 집 밖의 장비에 타이머를 둔다. 등록은 사용자가 한다.

사용자에게 보이는 상태 안내는 기존의 중립 문구를 그대로 쓴다. 상태 페이지는 두지 않는다.

## 운영 내부 경로

`api`의 루프백 주소에서만 받는다. `Authorization: Bearer <TIKK_API_INTERNAL_TOKEN>`이 필요하고, 입구를 거친 요청은 404다. 토큰이 프로세스 목록과 셸 기록에 남지 않게 헤더를 표준 입력으로 넘긴다.

```sh
auth() { sed -n 's/^TIKK_API_INTERNAL_TOKEN="\{0,1\}\([^"]*\)"\{0,1\}$/header = "Authorization: Bearer \1"/p' ~/.config/vally/tikk-api.env; }
auth | curl --config - -s http://127.0.0.1:8790/internal/v1/signup
auth | curl --config - -s -H 'Content-Type: application/json' -d '{"signup":"paused"}' http://127.0.0.1:8790/internal/v1/signup
```

경로는 `GET·POST /internal/v1/signup`(가입 `open`·`paused`, `maxAccounts`. `maxAccounts: null`은 env의 `TIKK_API_MAX_ACCOUNTS`로 돌아가며 `TIKK_API_LEGAL_READY=1`이 아니면 100 이상은 거절한다. 운영자는 같은 설정을 `/ops`에서도 바꾼다)와 `POST /internal/v1/ai/limits`(`crates/api`)다.

## 배포 되돌리기

- 새 마이그레이션이 적용된 DB에는 그 앞의 `tikk-api` 바이너리가 뜨지 않는다(sqlx가 적용된 마이그레이션이 없다며 거절한다). 이전 커밋을 그대로 다시 배포해 되돌릴 수 없다. 마이그레이션 파일은 남기고 문제의 코드만 `git revert`하는 PR을 머지해 배포한다.

## 시세 노드

`tikk-feed@<허브 번호>.service`가 `/etc/tikk/feed/<허브 번호>.env`(600)를 읽는다. 예시는 `deploy/multiuser/feed.env.example`이다.

- `TIKK_FEED_TAP_DIR`: 수집기 `--hub-tap` 폴더의 절대 경로(필수). 노드는 증권사에 접속하지 않으므로 증권사 키를 두지 않는다.
- `TIKK_FEED_COLLECTOR_PLAN_DIR`: 수집기 배정 파일 폴더(`<수집 데이터>/plan`)의 절대 경로(필수).
- `TIKK_FEED_SHARED_DIR`: 수집기가 기록하는 공용 자료 폴더의 절대 경로(선택, 예 `/srv/tikk/shared`). 비워 두면 `WHALE:ALL` 구독을 거절한다.
- `TIKK_FEED_MAX_CONNECTIONS`(기본 300)·`TIKK_FEED_MAX_CONNECTIONS_PER_ACCOUNT`(기본 5)·`TIKK_FEED_ACCOUNT_SYMBOLS`(기본 100)·`TIKK_FEED_VISITOR_SYMBOLS`(기본 2, 1 이상): 노드 프로세스마다 센다. 앞의 것은 계정 하나의, 뒤의 것은 방문자 연결 하나의 종목 상한이다. 규칙은 `crates/feed-hub/src/quota.rs`에 있다.
- 운영자가 `/ops`에서 전체 연결 상한과 방문자 몫을 고르면 저장한 값이 `TIKK_FEED_MAX_CONNECTIONS`·`TIKK_FEED_MAX_VISITOR_CONNECTIONS`보다 앞선다. `tikk-api`가 `TIKK_API_FEED_INTERNAL_URL`의 시세 노드에 적용하고, 어느 쪽을 재시작해도 1분 안에 다시 적용한다. 두 환경 변수는 고른 적이 없을 때와 시세 노드가 뜬 직후의 값이다.
- 방문자 종목 상한, 같은 주소의 방문자 연결 상한, 계정당 연결 상한도 `/ops`에서 고른다. 저장한 값이 `TIKK_FEED_VISITOR_SYMBOLS`·`TIKK_FEED_MAX_VISITOR_CONNECTIONS_PER_ADDRESS`·`TIKK_FEED_MAX_CONNECTIONS_PER_ACCOUNT`보다 앞서며 적용 방식은 위와 같다. 낮춰도 이어진 연결과 받고 있는 종목은 끊지 않는다.
- `TIKK_FEED_MAX_VISITOR_CONNECTIONS`·`TIKK_FEED_MAX_VISITOR_CONNECTIONS_PER_ADDRESS`(기본 10): 방문자 연결의 상한이다. 앞의 것은 `TIKK_FEED_MAX_CONNECTIONS` 안의 몫이고 그보다 작아야 한다. 비우면 150과 전체 상한의 절반 가운데 작은 값이다. 방문자의 종목 상한은 연결마다 `TIKK_FEED_VISITOR_SYMBOLS`다. 수는 `/ops`나 `/internal/v1/health`의 `visitorConnections`·`rejectedVisitorConnections`로 본다. 규칙은 `crates/feed-hub/src/server.rs`에 있다.
- `TIKK_FEED_KEYS`와 `TIKK_FEED_SOURCE`는 받지 않는다. env에 남아 있으면 노드가 시작을 거부한다.

### 수집기와 함께 놓는 조건

- 허브와 수집기의 실행 사용자가 같아야 한다. 수집 탭 소켓은 0600, 폴더는 0700이라 다르면 붙지 못한다. 시세 노드 유닛은 `User=server`다. 소켓 경로는 108바이트 미만이어야 한다.
- 유닛이 `ProtectHome=tmpfs`라 `/home` 아래가 비어 보인다. 드롭인(`systemctl edit tikk-feed@<번호>`)의 `BindReadOnlyPaths=`에 배정 폴더와 소켓 폴더만 연다. 수집기 키 파일 등 다른 경로는 열지 않는다.
- 그날 배정 파일 `<수집 데이터>/plan/<YYYYMMDD>.json`이 없으면 시작 때 모든 주식 구독이 `not_collected`가 된다. 키움 정기 단절 시간은 [`kiwoom-scheduled-disconnects.md`](kiwoom-scheduled-disconnects.md)를 따른다.
- 수집기 상태의 `hub_connected`·`hub_sent`·`hub_dropped`로 키마다 허브 연결과 전달을 볼 수 있다.

## 원본 서버

`deploy/multiuser/Caddyfile`이 호스트별 처리와 헤더를 맡는다. 입구는 직접 TLS(`:8444`)와 루프백 평문(`:8081`, `cloudflared` 터널) 둘이다. 서버 PC에 적용하는 절차, 클라이언트 IP 헤더, DDNS·방패 모드는 [공개 입구](cloud-entry.md)를 따른다. 파일을 서버에 손으로 복사하지 않는다.
