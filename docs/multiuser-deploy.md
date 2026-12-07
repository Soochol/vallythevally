# 여러 사용자 서비스 배포

[ADR 0060](adr/0060-multi-user-service-splits-three-planes-with-gateway-cells-and-a-separate-vault-origin.md)과 [ADR 0085](adr/0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md)의 `api`와 시세 노드를 한 호스트에 올리는 절차다. 게이트웨이 셀(`broker-gw`)은 퇴역해 삭제됐다. 실제로 켜는 일(호스트 마련, DNS·인증서, Cloudflare 규칙, 로그인 앱 등록)은 사용자 승인 뒤에 한다. 이 문서는 실행 파일과 비밀값을 어떻게 놓는지만 정한다.

## 실행 파일

| 파일 | 크레이트 | 하는 일 |
|---|---|---|
| `/opt/tikk/bin/tikk-api` | `api` | 로그인·문서·감사·입장권·주문 장부 |
| `/opt/tikk/bin/feed-hub` | `feed-hub` + `feed-ingest` | 시세 노드 하나. 허브와 수집을 한 프로세스에서 채널로 잇는다 |

`deploy/multiuser-build`(`flock "$(git rev-parse --path-format=absolute --git-common-dir)/compile.lock" env CARGO_BUILD_JOBS=4 cargo build --locked --release -p server -p api -p feed-hub`)로 만든다.

## 서버 PC 배포 단계

서버 PC에서는 운영자 서버 배포(`deploy run`)가 공개용 묶음도 함께 바꾼다. 배포 설정의 단계에 다음 둘을 넣는다.

| 단계 | 스크립트 | 하는 일 |
|---|---|---|
| `multiuser-build` | `deploy/multiuser-build` | 배포 checkout에서 `tikk-api`·`feed-hub` release 빌드(컴파일 잠금 공유). `api`가 `server`를 기본 기능 없이 쓰므로 `-p server`를 같은 빌드에 넣어 내장 DuckDB 기능을 합친다 |
| `multiuser-install` | `deploy/multiuser-install` | `web/dist`를 복사해 `index.html`에 `tikk-vault`·`tikk-rt-feed`·`tikk-direct` meta를 넣고(`TIKK_DIRECT=off`·`tikk-gw` meta 거부) 공개 웹 폴더(`TIKK_WEB_DIR`, 기본 `~/vally-data/tikk-web`)에 맞춘 뒤 `tikk-api`·`tikk-feed` 사용자 서비스를 다시 띄우고 Caddy 입구(`TIKK_EDGE_URL`, `Host: TIKK_PUBLIC_HOST`)가 응답하는지 본다. 남아 있는 `tikk-gw` 사용자 유닛이 있으면 중지·비활성화한다 |

`multiuser-install`은 `vault-csp.caddy`가 바뀌었을 때 `TIKK_CADDY_RELOAD`(기본 `docker exec tikk-caddy caddy reload --config /etc/caddy/Caddyfile --address unix//tmp/caddy-admin.sock`, 서버 PC의 Caddy는 `tikk-caddy` 컨테이너로 돈다)로 Caddy를 다시 읽히고, 재적재·재시작이 실패하거나 관리 소켓이 살아나지 않으면 웹 폴더와 이전 `vault-csp.caddy`를 모두 되돌리고 실패한다(이전 파일이 없던 첫 롤아웃은 `import vault-csp-direct` 파일을 남긴다). 관리 소켓이 아직 없는 첫 전환은 `docker restart tikk-caddy`를 한 번 한다([직결 통합 배포](direct-rollout.md) 5단계). `multiuser-install`은 `web-build` 뒤에 둔다. 공개 웹 폴더는 Caddy 컨테이너가 bind mount로 거는 폴더라 폴더를 바꿔치지 않고 내용만 `rsync`로 맞춘다.

## 비밀값 놓기

- env 파일은 `/etc/tikk/api.env`, `/etc/tikk/feed/<허브 번호>.env`다. 소유자 root, 권한 600. 예시는 `deploy/multiuser/api.env.example`과 `deploy/multiuser/feed.env.example`이다.
- 두 실행 파일은 env 파일 읽기·권한 검사·출처 검사·종료 신호(SIGTERM·SIGINT에 연결을 마저 끝내고 멈춤)를 `crates/service-env` 하나로 쓴다.
- 유닛은 `LoadCredential`로 파일을 넘긴다. 프로세스는 `$CREDENTIALS_DIRECTORY`의 0400 사본만 읽고, 권한이 다른 사용자에게 열린 파일은 거절한다.

## 프로세스 제약

`deploy/multiuser/tikk-api.service`와 `deploy/multiuser/tikk-feed@.service`가 건다.

- `DynamicUser=yes`: `tikk-api.service`에 건다. 시세 노드(`tikk-feed@.service`)만 예외로 수집기와 같은 사용자(`User=server`)로 돈다(수집 탭 소켓이 0600·폴더 0700이라서다).
- `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, `PrivateDevices`: 쓸 수 있는 경로가 없다. `api`와 시세 노드(`tikk-feed@.service`)만 공용 자료 폴더(`/srv/tikk/shared`)를 읽기 전용으로 본다.
- `LimitCORE=0`, `ProtectProc=invisible`, `NoNewPrivileges`, `CapabilityBoundingSet=`(빈 값).
- seccomp: `SystemCallFilter=@system-service`에서 `@privileged @resources @mount @debug @cpu-emulation @obsolete`를 뺀다.
- `systemd-analyze verify`로 두 유닛을 확인했다(실행 파일이 아직 없다는 경고만 남는다).

## api 운영 설정

- `TIKK_API_GATEWAY=off`로 둔다(`deploy/multiuser/api.env.example` 기본값). 기존 `/etc/tikk/api.env`에 남아 있는 `TIKK_API_GATEWAY_INTERNAL_URL`과 `TIKK_API_INTERNAL_TOKEN`은 지운다. `TIKK_API_GATEWAY=on`인 채 죽은 `TIKK_API_GATEWAY_INTERNAL_URL`이 남아 있으면 `account_cells` 행이 있는 계정의 `DELETE /v1/account`·`DELETE /v1/accumulate/lease`가 `503 gateway_unavailable`로 실패한다.
- `TIKK_API_ACCUMULATE`는 기본이 꺼짐이다. 게이트웨이 퇴역으로 웹 모으기 예약 실행은 쓰지 않으므로 끈 채로 둔다.

### 기존 게이트웨이 셀 호스트 정리

기존 운영 호스트에서 `broker-gw`가 돌던 경우 업그레이드 때 다음을 정리한다(비밀값 원문은 저장소·보고·로그에 남기지 않는다).

1. 실행 중이거나 활성화된 `tikk-gw@*.service`(및 `tikk-gw.service`)를 중지·비활성화한다(`systemctl --user disable --now 'tikk-gw@*.service'`, 시스템 유닛이면 `sudo systemctl disable --now 'tikk-gw@*.service'`). `deploy/multiuser-install`도 남은 사용자 `tikk-gw` 유닛을 자동으로 중지·비활성화한다.
2. `/opt/tikk/bin/broker-gw`, `/etc/tikk/gw*.env`, 기존 `tikk-gw@.service` 유닛 파일을 삭제하고 `systemctl daemon-reload`(사용자 유닛은 `systemctl --user daemon-reload`)를 실행한다.
3. `/etc/tikk/api.env`에서 `TIKK_API_GATEWAY_INTERNAL_URL`·`TIKK_API_INTERNAL_TOKEN`을 제거하고 `TIKK_API_GATEWAY=off`를 넣은 뒤 `tikk-api`를 다시 띄운다.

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
   - 이 변경(필요하면 relay-2까지)을 `git revert`하는 PR을 chute로 머지하고 배포한다.
   - 2번의 env 백업을 되살리고 키를 시세 노드 env로 되돌린다.

## 원본 서버

`deploy/multiuser/Caddyfile`이 호스트별 TLS와 헤더를 맡는다. 이 PC에는 Caddy가 없어 문법 검사(`caddy validate`)는 아직 돌리지 않았다. 헤더 값은 `web/src/vault/headers.test.ts`가 `headers.ts`와 대조한다.

- `tikk.trading`: 정적 번들(`/opt/tikk/web`)과 `api`(`/v1/*`, `/api/*`). `/internal/*`과 `/vault.html`은 404다. 앱 CSP는 `rt.`·금고 출처를 연다(남은 `gw.` CSP 정리는 2차 작업).
- `vault.tikk.trading`: `vault.html`·`/assets/*`·`vault-config.json`(`/etc/tikk/vault`)만 내준다. 금고 CSP와 `Origin-Agent-Cluster: ?1`은 금고 문서에 건다.
- `rt.tikk.trading`: `/v1/feed`만 시세 노드(`127.0.0.1:8792`)로 넘긴다.
- `api`의 공용 읽기에는 계정별 한도가 있다([`shared-reads.md`](shared-reads.md)).

## 아직 정하지 않은 것

- 공개 호스트 이름의 TLS 종료·L4 부하분산·고정 IP·Cloudflare 규칙은 운영 점검표에 이어 적는다.
