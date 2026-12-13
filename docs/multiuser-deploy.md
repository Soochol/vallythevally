# 여러 사용자 서비스 배포

[ADR 0060](adr/0060-multi-user-service-splits-three-planes-with-gateway-cells-and-a-separate-vault-origin.md)과 [ADR 0085](adr/0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md)의 `api`와 시세 노드를 한 호스트에 올리는 절차다. 게이트웨이 셀(`broker-gw`)은 퇴역해 삭제됐다. 실제로 켜는 일(호스트 마련, DNS·인증서, Cloudflare 규칙, 로그인 앱 등록)은 사용자 승인 뒤에 한다. 이 문서는 실행 파일과 비밀값을 어떻게 놓는지만 정한다.

## 실행 파일

| 파일 | 크레이트 | 하는 일 |
|---|---|---|
| `/opt/tikk/bin/tikk-api` | `api` | 로그인·문서·감사·입장권·주문 장부 |
| `/opt/tikk/bin/feed-hub` | `feed-hub` + `feed-ingest` | 시세 노드 하나. 허브와 수집을 한 프로세스에서 채널로 잇는다 |

`deploy/multiuser-build`(`flock "$(git rev-parse --path-format=absolute --git-common-dir)/compile.lock" env CARGO_BUILD_JOBS=4 cargo build --locked --release -p server -p api -p feed-hub`)로 만든다.

## 서버 PC 배포 단계

서버 PC 배포(`scripts/deploy.py`, [서버 PC 실서버 운영](server-operations.md#배포))가 공개용 묶음을 바꾼다. 다음 둘이 그 단계에 든다.

| 단계 | 스크립트 | 하는 일 |
|---|---|---|
| `multiuser-build` | `deploy/multiuser-build` | 배포 checkout에서 `tikk-api`(복구·이전 도구 포함)·`feed-hub` release 빌드(컴파일 잠금 공유). `api`가 `server`를 기본 기능 없이 쓰므로 `-p server`를 같은 빌드에 넣어 내장 DuckDB 기능을 합친다 |
| `multiuser-install` | `deploy/multiuser-install` | `web/dist`를 복사해 `index.html`에 `tikk-vault`·`tikk-rt-feed`·`tikk-direct` meta를 넣고(`TIKK_DIRECT=off`·`tikk-gw` meta 거부) 공개 웹 폴더(`TIKK_WEB_DIR`, 기본 `~/vally-data/tikk-web`)에 맞춘 뒤 `tikk-api`·`tikk-feed` 사용자 서비스를 다시 띄우고 Caddy 입구(`TIKK_EDGE_URL`, `Host: TIKK_PUBLIC_HOST`)가 응답하는지 본다. 응답하면 남아 있는 `tikk-gw` 사용자 유닛을 중지·비활성화하고 `api` 도구와 설치돼 있는 백업·복제·감시 유닛도 맞춘다([서버 PC에 설치](#서버-pc에-설치)) |

`multiuser-install`은 `vault-csp.caddy`가 바뀌었을 때 `TIKK_CADDY_RELOAD`(기본 `docker exec tikk-caddy caddy reload --config /etc/caddy/Caddyfile --address unix//tmp/caddy-admin.sock`, 서버 PC의 Caddy는 `tikk-caddy` 컨테이너로 돈다)로 Caddy를 다시 읽히고, 재적재·재시작이 실패하거나 관리 소켓이 살아나지 않으면 웹 폴더와 이전 `vault-csp.caddy`를 모두 되돌리고 실패한다(이전 파일이 없던 첫 롤아웃은 `import vault-csp-direct` 파일을 남긴다). 관리 소켓이 아직 없는 첫 전환은 `docker restart tikk-caddy`를 한 번 한다([직결 통합 배포](direct-rollout.md) 5단계). `multiuser-install`은 `web-build` 뒤에 둔다. 공개 웹 폴더는 Caddy 컨테이너가 bind mount로 거는 폴더라 폴더를 바꿔치지 않고 내용만 `rsync`로 맞춘다.

## 비밀값 놓기

- env 파일은 `/etc/tikk/api.env`, `/etc/tikk/feed/<허브 번호>.env`다. 소유자 root, 권한 600. 예시는 `deploy/multiuser/api.env.example`과 `deploy/multiuser/feed.env.example`이다.
- 두 실행 파일은 env 파일 읽기·권한 검사·출처 검사·종료 신호(SIGTERM·SIGINT에 연결을 마저 끝내고 멈춤)를 `crates/service-env` 하나로 쓴다.
- 유닛은 `LoadCredential`로 파일을 넘긴다. 프로세스는 `$CREDENTIALS_DIRECTORY`의 0400 사본만 읽고, 권한이 다른 사용자에게 열린 파일은 거절한다.

## 프로세스 제약

`deploy/multiuser/tikk-api.service`와 `deploy/multiuser/tikk-feed@.service`가 건다.

- `DynamicUser=yes`: `tikk-api.service`에 건다. 시세 노드(`tikk-feed@.service`)만 예외로 수집기와 같은 사용자(`User=server`)로 돈다(수집 탭 소켓이 0600·폴더 0700이라서다).
- `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, `PrivateDevices`: 쓸 수 있는 경로가 없다. 예외는 `api`의 상태 폴더(`StateDirectory=tikk-api`) 하나다. `api`와 시세 노드(`tikk-feed@.service`)만 공용 자료 폴더(`/srv/tikk/shared`)를 읽기 전용으로 본다.
- `LimitCORE=0`, `ProtectProc=invisible`, `NoNewPrivileges`, `CapabilityBoundingSet=`(빈 값).
- seccomp: `SystemCallFilter=@system-service`에서 `@privileged @resources @mount @debug @cpu-emulation @obsolete`를 뺀다.
- `systemd-analyze verify`로 두 유닛을 확인했다(실행 파일이 아직 없다는 경고만 남는다).

## api 운영 설정

- `TIKK_API_GATEWAY=off`로 둔다(`deploy/multiuser/api.env.example` 기본값. 줄이 없어도 `off`이며, `off`에서 `TIKK_API_GATEWAY_INTERNAL_URL`이 남아 있으면 클라이언트를 만들지 않고 시작 때 경고한다). 기존 `/etc/tikk/api.env`에 남아 있는 `TIKK_API_GATEWAY_INTERNAL_URL`은 지운다(`TIKK_API_INTERNAL_TOKEN`은 운영 내부 경로 `/internal/v1/signup`·`/internal/v1/ai/limits` 및 `tikk-watch`용으로만 유지). `TIKK_API_GATEWAY=on`인 채 죽은 `TIKK_API_GATEWAY_INTERNAL_URL`이 남아 있으면 `account_cells` 행이 있는 계정의 `DELETE /v1/account`·`DELETE /v1/accumulate/lease`가 `503 gateway_unavailable`로 실패한다.
- `TIKK_API_ACCUMULATE`는 기본이 꺼짐이다. 게이트웨이 퇴역으로 웹 모으기 예약 실행은 쓰지 않으므로 끈 채로 둔다.

### 서버 Caddyfile 교체와 vault-app-direct 표식

`multiuser-install`은 서버의 Caddyfile을 바꾸지 않는다. 서버 PC가 쓰는 파일은 `/home/server/vally-data/tikk-caddy/Caddyfile`이며 `tikk-caddy` 컨테이너 안에 `/etc/caddy/Caddyfile`로 걸린다. 입구 변경은 사용자 확인 대상이다. 옛 판은 `/app/*`를 열 때 `vault-app-direct` 표식 파일을 보고(`try_files /vault-app-direct`) 저장소 판은 보지 않는다. 설치가 표식을 계속 게시하므로 두 판 모두에서 `/app/*`가 동작한다.

교체는 사용자가 확인한 뒤 서버 PC의 저장소 폴더에서 한다.

1. `diff /home/server/vally-data/tikk-caddy/Caddyfile deploy/multiuser/Caddyfile`로 서버에서만 고친 줄이 없는지 본다. 있으면 멈추고 먼저 저장소에 반영한다.
2. 파일을 손으로 복사하지 않고 [공개 입구](cloud-entry.md)의 `전환 전 확인`과 `Caddy 전환` 절차(`deploy/entry/caddyctl check`, `apply`)로 바꾼다. 이 Caddyfile은 환경 파일과 추가 마운트가 필요해 파일만 바꿔 다시 읽히면 실패한다.
3. `curl -s -o /dev/null -w '%{http_code}' -A 'TikkDesktop/0.1.0' https://vault.tikk.trading/app/vault.html`이 200인지 본다.

표식은 다음이 모두 맞은 뒤 후속 PR에서 없앤다: 서버의 Caddyfile을 위 절차로 바꿨고, `grep -c 'try_files /vault-app-direct' /home/server/vally-data/tikk-caddy/Caddyfile`이 0이며, 3의 확인이 200이다. 후속 PR은 `deploy/multiuser-install`의 표식 쓰기, `Caddyfile`의 `handle /vault-app-direct`, 이를 확인하는 시험을 함께 지운다.

### 기존 게이트웨이 셀 호스트 정리

기존 운영 호스트에서 `broker-gw`가 돌던 경우 업그레이드 때 다음을 정리한다(비밀값 원문은 저장소·보고·로그에 남기지 않는다).

1. 실행 중이거나 활성화된 `tikk-gw` 유닛을 중지·비활성화한다: `systemctl --user stop 'tikk-gw@*.service'` 뒤 `systemctl --user disable tikk-gw@.service`(템플릿을 끄면 모든 인스턴스가 비활성화된다). `tikk-gw.service`가 있으면 `systemctl --user disable --now tikk-gw.service`도 실행한다. 시스템 유닛이면 같은 명령을 `--user` 대신 `sudo systemctl`로 실행한다. `disable`에는 `tikk-gw@*.service` 같은 glob을 주지 않는다(경고만 내고 성공으로 끝나며 아무것도 꺼지지 않는다). 끝나면 `systemctl --user list-units --all 'tikk-gw*'`와 `systemctl --user list-unit-files 'tikk-gw*'`(시스템 유닛은 `--user` 없이)에 `active`·`enabled`·`indirect`가 없는지 확인한다. `deploy/multiuser-install`은 남은 사용자 `tikk-gw` 유닛만 자동으로 중지·비활성화하고, 시스템 유닛은 경고만 낸다.
2. `/opt/tikk/bin/broker-gw`, `/etc/tikk/gw*.env`, 기존 `tikk-gw@.service` 유닛 파일을 삭제하고 `systemctl daemon-reload`(사용자 유닛은 `systemctl --user daemon-reload`)를 실행한다.
3. `/etc/tikk/api.env`에서 `TIKK_API_GATEWAY_INTERNAL_URL`을 제거하고 `TIKK_API_GATEWAY=off`를 넣은 뒤 `tikk-api`를 다시 띄운다.

## api DB 백업과 복구

`api` 저장소가 SQLite 파일(`TIKK_API_DB_PATH`)일 때의 절차다([ADR 0084](adr/0084-the-api-store-is-one-sqlite-file-held-by-one-process-and-writes-are-serialized-globally.md)). 저장소 자체의 설정, Postgres에서 옮기기, 복구 도구는 [api 저장소](api-store.md)에 있다. 서버 PC의 변경은 배포 담당이 사용자 승인 뒤에 한다.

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

`api`의 값은 `api`가 읽는 env 파일에 적고 `tikk-api` 유닛의 `Environment=`에는 적지 않는다. 프로세스 환경 변수가 env 파일보다 앞서므로, 유닛에 적으면 env 파일의 `TIKK_API_DATABASE_URL`과 겹쳐 시작을 거부하고 Postgres로 되돌릴 수 없게 된다.

백업·복제·감시 유닛은 `api`의 env 파일을 읽지 않는다. 기본 경로(`~/vally-data/tikk-api/api.db`, 복제본 `~/vally-data/backups/tikk-api/replica`)와 다르게 둘 때만 `~/.config/vally/tikk-ops.env`(600)에 적는다.

```
TIKK_API_DB_PATH=<api env의 값과 같은 절대 경로>
TIKK_LITESTREAM_DIR=<복제본 폴더의 절대 경로>
VALLY_DATA_DIR=<로컬 스냅샷을 둘 데이터 폴더>
```

`DynamicUser` 배치에서 root로 `tikk-api-migrate`나 `tikk-api-restore`를 돌려 만든 `api.db`는 root 소유다. systemd는 상태 폴더의 소유자가 이미 맞으면 안의 파일 소유자를 바꾸지 않으므로, `api`를 띄우기 전에 폴더와 같은 소유자로 맞추고 확인한다(실제 호스트에서는 아직 돌려 보지 않았다).

```sh
sudo chown --reference="$(sudo readlink -f /var/lib/tikk-api)" /var/lib/tikk-api/api.db
sudo ls -ln /var/lib/tikk-api/
```

`tikk-backup`·`tikk-litestream`·`tikk-watch`는 서버 PC의 사용자 서비스 배치용이다. `DynamicUser` 배치에서는 다른 사용자가 `api.db`를 읽을 수 없어 그대로 쓰지 못한다.

저장소의 `tikk-api` 유닛은 비정상 종료 2초 뒤 다시 띄운다(`RestartSec=2`). 서버 PC의 `tikk-api` 사용자 유닛은 저장소가 관리하지 않으므로 드롭인(`systemctl --user edit tikk-api`)에 같은 값을 넣는다.

### 로컬 연속 복제(Litestream)

설정은 [`deploy/multiuser/litestream.yml`](../deploy/multiuser/litestream.yml)이다. 10초마다 바뀐 쪽을 복제 폴더에 쓰고, 하루 한 번 전체 스냅샷을 뜨며, 48시간을 남긴다. 오래된 구간일수록 되돌릴 수 있는 지점의 간격이 성겨진다. DB 폴더에 Litestream의 상태 폴더 `.api.db-litestream`이 생긴다. 복제본은 **암호화하지 않은** 사용자 자료이므로 폴더를 700으로 두고 서버 PC 밖으로 그대로 옮기지 않는다.

암호화한 연속 복제를 R2에 보내지 않는 이유: age를 지원하는 Litestream 0.3.x는 서버에 공개키만 두면 다시 시작한 뒤 `cannot determine replica position`만 남기고 복제를 멈추고(0.3.14로 재현), 0.5.x는 age를 지원하지 않는다.

실행 파일은 한 번 놓는다.

```sh
mkdir -p /tmp/litestream && cd /tmp/litestream
curl -fsSLO https://github.com/benbjohnson/litestream/releases/download/v0.5.19/litestream-0.5.19-linux-x86_64.tar.gz
echo "35d6df14ea5462e442a56f819318a6fd305ae7d9f8a5d9b71b27662124c2ec87  litestream-0.5.19-linux-x86_64.tar.gz" | sha256sum -c
tar -xzf litestream-0.5.19-linux-x86_64.tar.gz litestream && install -m 755 litestream ~/.local/bin/litestream
```

개발 PC에서 잰 것(2026-12-07, `api`의 PRAGMA와 1초 체크포인트를 흉내 낸 쓰기):

- Litestream 정상 재시작과 강제 종료, `api` 재시작, 둘 다 재시작, Litestream이 꺼진 사이의 쓰기 뒤에도 되살린 줄 수가 원본과 같았다.
- 복제 중에는 `api`의 WAL 되감기(`RESTART`)가 `busy`로 물러나고 Litestream이 대신 되감는다. 몰아 쓴 뒤 WAL **파일**은 가장 컸던 크기(약 210MB)로 남지만 안의 프레임 수는 다시 작아졌다.
- 장시간 운영, 디스크가 가득 찬 상황, 서버 PC에서의 값은 재지 않았다.

### 스냅샷

`deploy/backup`은 SQLite 온라인 백업 API로 사본을 뜨고 `integrity_check`가 `ok`일 때만 gzip으로 줄여 남긴다. `api`가 쓰는 중에도 돈다.

| 부르는 곳 | 하는 일 |
|---|---|
| `deploy/backup`(배포 단계) | `vally.db` 백업에 이어 `api.db`가 있으면 로컬 스냅샷을 뜬다. 기본 위치에 파일이 없으면 건너뛴다. `TIKK_API_DB_PATH`를 줬는데 파일이 없으면 실패한다 |
| `deploy/backup api`(`tikk-backup.timer`, 한 시간마다) | `api.db`만 스냅샷을 뜨고, 원격 보관 설정이 있으면 암호화해 올린다. 파일이 없으면 실패한다 |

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

SQLite로 전환한 뒤(`api.db`가 생긴 뒤) 한 번 한다. 이후의 유닛·드롭인 변경은 `deploy/multiuser-install`이 **설치돼 있는 파일에만** 반영하고, `tikk-litestream`이 설치돼 있으면 설정을 다시 읽게 재시작한다. 같은 스크립트가 서비스 응답을 확인한 뒤 `tikk-api-restore`와 `tikk-api-migrate`를 `~/.local/bin`(`TIKK_TOOLS_DIR`)에 놓는다.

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
5. `tikk-api`를 띄우고 [api 저장소](api-store.md#전환)의 확인 항목을 본다. 그다음 `systemctl --user start tikk-litestream tikk-backup.service`, `systemctl --user start tikk-backup.timer tikk-watch.timer`.
6. 사용자에게 알릴 것: 원본 시각 뒤에 낸 주문은 장부에 없다. 열린 주문은 증권사에서 확인해야 한다. 그 구간의 로그아웃·탈퇴·가입 설정·AI 한도 변경도 되돌아온다.

옮겨 둔 폴더에는 사용자 자료가 있다. 복구를 확인한 뒤 지운다. 복구 연습은 개시 전에 한 번, 그 뒤 분기마다 [api 저장소의 복구 연습](api-store.md#복구-연습)대로 하고, ①과 ② 원본을 둘 다 써 본다(②는 개인키를 꺼내 오는 단계부터).

## 감시와 알림

`tikk-watch.timer`가 1분마다 [`deploy/systemd/tikk-watch`](../deploy/systemd/tikk-watch)를 돌리고 수집기와 같은 텔레그램 알림 스크립트로 보낸다. 같은 알림은 한 시간에 한 번이다(원격 보관 꺼짐·AI 예산·설정 파일 문제는 하루에 한 번). 보내지 못하면 다음 실행에서 다시 보낸다.

| 대상 | 알리는 조건 |
|---|---|
| 유닛 | `tikk-api`·`tikk-feed`·`cloudflared-tikk`, SQLite면 `tikk-litestream`·`tikk-backup.timer`가 `active`가 아님 |
| `api` health | 응답 없음 |
| 저장소 | 쓰기 점유율 50% 초과 또는 쓰기 대기 p99 10ms 초과가 5번 연속(p99는 직전 확인 뒤 작업이 100건 이상일 때), 묶음 확정 실패 |
| 크기 | DB 5,120MB 초과, WAL 파일 512MB 초과 |
| 디스크 여유 | 15% 아래 경고. **10% 아래면 가입을 `paused`로 바꾼다.** 다시 여는 것은 사람이 한다 |
| 스냅샷 | 로컬 스냅샷이 2시간 넘게 새로 뜨지 않음, 하루 한 번 최신 스냅샷을 풀어 `tikk-api-restore check`(실패하면 그날 안에 한 시간마다) |
| 원격 보관 | 설정 없음(꺼짐), 또는 업로드가 2시간 넘게 성공하지 않음 |
| 복제 지연 | 복제본이 마지막 쓰기보다 5분 넘게 뒤처짐, 복제본 없음 |
| 가입 | 계정 수가 상한의 80% |
| 동시 접속 | 시세 노드 포트(8792)의 연결 수가 300의 80%. 연결을 센 값이고, 상한을 넘은 연결을 거절하는 장치는 아직 없다 |
| AI 예산 | 오늘(KST) 사용액이 `api`의 경고 비율(`TIKK_API_AI_BUDGET_WARN_PERCENT`)에 닿음 |

`tikk-watch status`는 알림·가입 변경·상태 저장 없이 지금 값을 보여 준다. 기준을 바꾸려면 `tikk-ops.env`에 `TIKK_WATCH_UNITS`, `TIKK_WATCH_SQLITE_UNITS`, `TIKK_WATCH_MAX_CONNECTIONS`, `TIKK_WATCH_FEED_PORT`, `TIKK_WATCH_DB_MB`, `TIKK_WATCH_WAL_MB`, `TIKK_WATCH_DISK_WARN_PERCENT`, `TIKK_WATCH_DISK_PAUSE_PERCENT`를 적는다.

`tikk-*` 유닛이 실패하면 `OnFailure=`가 `tikk-watch-alert@`로 바로 알린다. 개발 PC의 systemd 259에서는 `Restart=`가 있는 유닛의 첫 실패에도 불렸다. 버전이 달라 재시작 한도에 닿아야 불리더라도 1분 감시가 끊김을 잡는다. 유닛 하나의 알림은 두 경로를 합쳐 한 시간에 한 번이다.

**외부 감시.** 서버 PC나 집 회선이 통째로 끊기면 안에서 보내는 알림은 오지 않는다. 집 밖에서 `https://tikk.trading/api/server-mode`가 200인지 1분마다 보는 감시를 하나 둔다. 무료 가동 감시 서비스(넘기는 것은 이 URL 하나)를 쓰거나 집 밖의 장비에 타이머를 둔다. 등록은 사용자가 한다.

사용자에게 보이는 상태 안내는 기존의 중립 문구를 그대로 쓴다. 상태 페이지는 두지 않는다.

## 운영 내부 경로

`api`의 루프백 주소에서만 받는다. `Authorization: Bearer <TIKK_API_INTERNAL_TOKEN>`이 필요하고, 입구를 거친 요청은 404다. 토큰이 프로세스 목록과 셸 기록에 남지 않게 헤더를 표준 입력으로 넘긴다.

```sh
auth() { sed -n 's/^TIKK_API_INTERNAL_TOKEN="\{0,1\}\([^"]*\)"\{0,1\}$/header = "Authorization: Bearer \1"/p' ~/.config/vally/tikk-api.env; }
auth | curl --config - -s http://127.0.0.1:8790/internal/v1/signup
auth | curl --config - -s -H 'Content-Type: application/json' -d '{"signup":"paused"}' http://127.0.0.1:8790/internal/v1/signup
```

| 경로 | 본문과 응답 |
|---|---|
| `GET /internal/v1/signup` | `{"signup":"open"\|"paused","maxAccounts":n,"accounts":n,"legalReady":bool}` |
| `POST /internal/v1/signup` | `{"signup"?: "open"\|"paused", "maxAccounts"?: n\|null}`. 뺀 값은 그대로, `maxAccounts: null`은 env의 `TIKK_API_MAX_ACCOUNTS`로 돌아간다. 재시작 없이 바로 걸린다. `TIKK_API_LEGAL_READY=1`이 아니면 100 이상은 거절한다 |
| `POST /internal/v1/ai/limits` | `{"account":"<계정 ID base64url>","tier":"free"\|"plus"\|"blocked","dayCalls"?,"monthCalls"?,"dayTokens"?,"monthTokens"?}` → 204 |

## 배포 되돌리기

- Postgres 마이그레이션 `0025`가 한 번 적용된 DB에는 그 앞의 `tikk-api` 바이너리가 뜨지 않는다(sqlx가 적용된 마이그레이션이 없다며 거절한다). 이전 커밋을 그대로 다시 배포해 되돌릴 수 없다. 마이그레이션 파일은 남기고 문제의 코드만 `git revert`하는 PR을 머지해 배포한다.
- `TIKK_API_DATABASE_URL`과 `TIKK_API_DB_PATH` 사이를 env로 바꾸면 그 뒤에 쌓인 쓰기는 넘어가지 않는다.

## 시세 노드

`tikk-feed@<허브 번호>.service`가 `/etc/tikk/feed/<허브 번호>.env`(600)를 읽는다. 예시는 `deploy/multiuser/feed.env.example`이다.

- `TIKK_FEED_TAP_DIR`는 수집기 `--hub-tap` 폴더의 절대 경로다(필수). 노드는 키마다 `hub-tap-v1/<키 이름>.sock`에 붙는다. 노드는 증권사에 접속하지 않으므로 증권사 키를 두지 않는다.
- `TIKK_FEED_KEYS`와 `TIKK_FEED_SOURCE`는 relay-3에서 없앴다. env에 남아 있으면 노드가 값을 찍지 않고 시작을 거부한다.
- `TIKK_FEED_MAX_CONNECTIONS`는 노드 프로세스 하나가 동시에 유지하는 전체 WebSocket 연결 상한이다(기본 300, 1 이상 정수). 계정 상한 거절은 전역 자리를 쓰지 않고, 전체 상한에 닿은 새 연결은 WebSocket 업그레이드 전에 HTTP `503`으로 거절하며 연결이 끝나면 자리를 바로 돌려준다.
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
   - 이 변경(필요하면 relay-2까지)을 `git revert`하는 PR을 머지하고 배포한다.
   - 2번의 env 백업을 되살리고 키를 시세 노드 env로 되돌린다.

## 원본 서버

`deploy/multiuser/Caddyfile`이 호스트별 처리와 헤더를 맡는다. 입구는 둘이다. 직접 TLS(`:8444`)와 루프백 평문(`:8081`, `cloudflared` 터널)이며 호스트별 처리는 같다. 서버 PC에 적용하는 절차, 클라이언트 IP 헤더, DDNS·방패 모드는 [공개 입구](cloud-entry.md)를 따른다. 파일을 서버에 손으로 복사하지 않는다. 헤더 값은 `web/src/vault/headers.test.ts`가 `headers.ts`와 대조하고, 두 입구의 동작은 `scripts/test-entry-caddy.py`가 로컬 Docker의 Caddy로 확인한다.

- `tikk.trading`: 정적 번들(`/opt/tikk/web`)과 `api`(`/v1/*`, `/api/*`). `/internal/*`과 `/vault.html`은 404다. 앱 CSP는 `rt.`·금고 출처를 연다. 퇴역한 `gw.tikk.trading`에는 사이트가 없다.
- `vault.tikk.trading`: `vault.html`·`/assets/*`·`vault-config.json`(`/etc/tikk/vault`)만 내준다. 금고 CSP와 `Origin-Agent-Cluster: ?1`은 금고 문서에 건다.
- `rt.tikk.trading`: `/v1/feed`만 시세 노드(`127.0.0.1:8792`)로 넘긴다.
- `api`의 공용 읽기에는 계정별 한도가 있다([`shared-reads.md`](shared-reads.md)).

## 아직 정하지 않은 것

- 공개 호스트 이름의 L4 부하분산·고정 IP·Cloudflare 규칙은 운영 점검표에 이어 적는다. TLS 종료 위치는 [공개 입구](cloud-entry.md)에 있다.
