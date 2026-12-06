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

`multiuser-install`은 `web-build` 뒤에 둔다. 공개 웹 폴더는 Caddy 컨테이너가 bind mount로 거는 폴더라 폴더를 바꿔치지 않고 내용만 `rsync`로 맞춘다.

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
- `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, `PrivateDevices`: 쓸 수 있는 경로가 없다. `api`와 시세 노드(`tikk-feed@.service`)만 공용 자료 폴더(`/srv/tikk/shared`)를 읽기 전용으로 본다.
- `LimitCORE=0`, `ProtectProc=invisible`, `NoNewPrivileges`, `CapabilityBoundingSet=`(빈 값).
- seccomp: `SystemCallFilter=@system-service`에서 `@privileged @resources @mount @debug @cpu-emulation @obsolete`를 뺀다. 셀은 `MemoryDenyWriteExecute`도 건다.
- `systemd-analyze verify`로 두 유닛을 확인했다(실행 파일이 아직 없다는 경고만 남는다).

## api 운영 설정

- `TIKK_API_ACCUMULATE`는 기본이 꺼짐이다. `on`이면 `api`가 모으기 예약 실행을 하고 공개 모드 임대를 허용한다. 끈 채로 시작하면 남아 있는 임대를 회수한다.

## 시세 노드

`tikk-feed@<허브 번호>.service`가 `/etc/tikk/feed/<허브 번호>.env`(600)를 읽는다. 예시는 `deploy/multiuser/feed.env.example`이다.

- `TIKK_FEED_KEYS`는 운영자 키움 키 목록 JSON이다(`name`, `broker`=`kiwoom`, `role`=`live`|`spare`, `capacity` 1~1000, `appKey`, `appSecret`). live 키가 하나 이상 있어야 한다. 한투 실시간 키는 아직 받지 않는다(한투 인증이 토큰 파일 경로를 요구해 디스크 0 규칙과 맞추는 일이 남았다).
- `TIKK_FEED_MAX_CONNECTIONS_PER_ACCOUNT`는 노드 프로세스 하나에서 계정당 허용하는 최대 WebSocket 연결 수다(기본 5, 1 이상 정수). 상한을 넘은 새 연결은 업그레이드 뒤 `4029 connection_limit`로 닫고 기존 연결은 유지한다. 노드가 여럿이면 노드마다 따로 센다.
- `TIKK_FEED_SHARED_DIR`는 수집기가 기록하는 공용 자료 폴더의 절대 경로다(선택, 예 `/srv/tikk/shared`). 설정하면 시세 노드가 `whales/<관측일>/*.jsonl`·`flow_links/<관측일>/*.jsonl`·종목 목록(`symbols`)을 읽기 전용으로 꼬리 읽어 `WHALE:ALL` 스트림을 내고, 비워 두면 `WHALE:ALL` 구독을 `unsupported_stream`으로 거절한다.
- `TIKK_FEED_ACCOUNT_SYMBOLS`는 계정당 허용하는 서로 다른 주식 수다(기본 100, 1 이상 정수). 같은 계정의 모든 연결·채널을 합쳐 센다. 규칙은 [`feed-hub.md`](feed-hub.md)의 계정 몫이다.
- `TIKK_FEED_COLLECTOR_PLAN_DIR`는 수집기 배정 파일 폴더(`<수집 데이터>/plan`)의 절대 경로다(선택). 설정하면 그날 배정 파일에 없는 주식 구독을 `not_collected`로 거절하고, 비워 두면 제한하지 않는다. 파일 읽기와 파일이 없을 때의 동작은 [`feed-hub.md`](feed-hub.md)의 수집 종목 제한이다.
- `TIKK_FEED_SOURCE`는 시세 원천이다(`keys`|`tap`, 기본 `keys`). `tap`이면 이 노드는 증권사에 접속하지 않고 수집기가 넘기는 원문 프레임을 Unix 소켓으로 받는다. `tap`에는 `TIKK_FEED_TAP_DIR`(수집기 `--hub-tap` 폴더의 절대 경로)와 `TIKK_FEED_COLLECTOR_PLAN_DIR`이 모두 필요하고 `TIKK_FEED_KEYS`는 읽지 않는다. 이 설정은 relay-3이 옛 원천과 함께 지운다.
- `keys` 원천에서는 키마다 `KiwoomStream`(시세 전용 경로) 하나를 열고, 수요 합집합은 `feed-ingest`가 키 풀에 나눈다.
- NXT 상장 목록(`NxtListing`)은 비어 있는 채로 시작한다. NXT 예상 체결 이어 붙이기는 이 목록을 채우는 일이 남았다.
- 이 PC에서 실제 바이너리는 띄우지 않았다. 세션이 열리면 키움에 접속할 수 있어서다. 설정은 `crates/feed-hub/tests/node.rs`, 수집 경로는 합성 세션 시험이 확인한다.

### 수집 탭 전환 체크리스트(F2)

relay-3이 옛 원천을 지운 뒤에는 설정으로 되돌릴 수 없고 `git revert`로만 되돌린다. 아래를 순서대로 확인한다. 설정 파일은 서버 PC에서만 고치고 키 원문은 이 저장소와 보고에 적지 않는다.

1. **수집기**: 수집기 감독이 `--hub-tap <폴더>`로 떠 있고(`hub-tap-v1/<키 이름>.sock`이 키마다 있다) 키 목록에 옮길 키가 들어 있는지 본다.
2. **오늘 배정 파일**: 서버 PC에서 `<수집 데이터>/plan/<오늘 YYYYMMDD>.json`이 있는지 먼저 본다. 없으면 전환하지 않는다. 시작할 때 파일이 없으면 모든 주식 구독이 `not_collected`다. 파일의 `keys[].stocks`가 비어 있지 않은지, 시장 단위를 맡는 키(`market_types`에 `0J`·`1h`)가 있는지도 본다.
3. **허브와 수집기 같은 사용자 확인**: 소켓은 0600, 폴더는 0700이라 수집기와 같은 사용자만 붙는다. 서버 PC에서 시세 노드(`tikk-feed`)와 수집 감독(`vally-collector`)의 실행 사용자가 같은지 `ps -o user= -p <각 프로세스>`로 보고, 다르면 전환하지 않는다. 시세 노드 유닛은 `User=server`다.
4. **접근 경로**: 유닛이 `ProtectHome=tmpfs`라 `/home` 아래가 비어 보인다. 드롭인(`systemctl edit tikk-feed@<번호>`)의 `BindReadOnlyPaths=`에 배정 파일 폴더와 소켓 폴더만 연다. 수집기 키 파일 등 다른 경로는 열지 않는다. 소켓 경로는 108바이트 미만이다.
5. **설정**: 시세 노드 env에 `TIKK_FEED_COLLECTOR_PLAN_DIR`, `TIKK_FEED_TAP_DIR`, `TIKK_FEED_SOURCE=tap`을 넣고 `TIKK_FEED_KEYS`의 키를 수집기 키 목록으로 옮긴다. 키 하나가 수집 종목을 190개 늘린다.
6. **재시작 뒤 첫 30분**:
   - 시세 노드 로그에 `source=Tap`이 보이고 경고(`수집 종목 배정을 읽지 않는다`)가 없다.
   - 수집기 상태의 `hub_connected`가 키마다 참이고 `hub_sent`가 늘며 `hub_dropped`가 늘지 않는다.
   - 웹에서 체결·호가가 실시간으로 흐른다. 수집기를 잠깐 멈추면 해당 키 종목에 끊김 표시가 뜨고 다시 켜면 돌아온다.
   - 탭을 켠 뒤 수집기의 `hub_tap` 사건(`connected`·`sent`·`dropped`·`dropped_idle`)과 수집 지연을 본다. `dropped`가 늘거나 수집 지연이 전환 전보다 커지면 `hub_tap`을 끈다(수집기 `hub_tap=false`). 키마다 상태 레코드가 붙은 직후 오는지(허브 로그에 `Interrupted`가 계속 남지 않는지)도 본다.
   - 웹의 거절(`not_collected`)이 수집 종목이 아닌 종목에만 나온다.
7. **되돌리기**: relay-3 머지 전에는 `TIKK_FEED_SOURCE=keys`와 키를 되돌린다. 머지 뒤에는 relay-3(필요하면 relay-2까지)을 `git revert`하고 배포한 뒤 `TIKK_FEED_KEYS`를 되살리고 `TIKK_FEED_SOURCE=keys`로 둔다.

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
