# 여러 사용자 서비스 배포

[ADR 0060](adr/0060-multi-user-service-splits-three-planes-with-gateway-cells-and-a-separate-vault-origin.md)의 `api`와 게이트웨이 셀을 한 호스트에 올리는 절차다. 실제로 켜는 일(호스트 마련, DNS·인증서, Cloudflare 규칙, 로그인 앱 등록)은 사용자 승인 뒤에 한다. 이 문서는 실행 파일과 비밀값을 어떻게 놓는지만 정한다.

## 실행 파일

| 파일 | 크레이트 | 하는 일 |
|---|---|---|
| `/opt/tikk/bin/tikk-api` | `api` | 로그인·문서·감사·입장권·모으기 예약 |
| `/opt/tikk/bin/broker-gw` | `broker-gw` | 게이트웨이 셀 하나. 키 도구도 겸한다 |
| `/opt/tikk/bin/feed-hub` | `feed-hub` + `feed-ingest` | 시세 노드 하나. 허브와 수집을 한 프로세스에서 채널로 잇는다 |

`python3 scripts/dev.py cargo build --release -p api -p broker-gw -p feed-hub`로 만든다. 셀은 `tikk-gw@<셀 번호>.service`로 여러 개 띄운다. 셀 번호는 `api`의 `TIKK_API_GW_CELLS`보다 작아야 한다.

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

- `DynamicUser=yes`: 셀마다 OS 사용자가 다르다.
- `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, `PrivateDevices`: 쓸 수 있는 경로가 없다. `api`와 시세 노드(`tikk-feed@.service`)만 공용 자료 폴더(`/srv/tikk/shared`)를 읽기 전용으로 본다.
- `LimitCORE=0`, `ProtectProc=invisible`, `NoNewPrivileges`, `CapabilityBoundingSet=`(빈 값).
- seccomp: `SystemCallFilter=@system-service`에서 `@privileged @resources @mount @debug @cpu-emulation @obsolete`를 뺀다. 셀은 `MemoryDenyWriteExecute`도 건다.
- `systemd-analyze verify`로 두 유닛을 확인했다(실행 파일이 아직 없다는 경고만 남는다).

## 시세 노드

`tikk-feed@<허브 번호>.service`가 `/etc/tikk/feed/<허브 번호>.env`(600)를 읽는다. 예시는 `deploy/multiuser/feed.env.example`이다.

- `TIKK_FEED_KEYS`는 운영자 키 목록 JSON이다(`name`, `broker`, `role`, `capacity` 1~1000, `appKey`, `appSecret`). 키움 키는 `broker`=`kiwoom`, `role`=`live`|`spare`이고 live 키가 하나 이상 있어야 한다. 한투 키는 `broker`=`kis`, `role`=`standby`만 받는다. 같은 앱키가 목록에 두 번 나오면 시작하지 않는다(앱키마다 실시간 세션은 하나다). 이 키들은 vally-server·수집기·tikk-api의 한투 키와 모두 달라야 하고, 오류 문구에는 키 이름만 나온다.
- `TIKK_FEED_KIS_TOKEN_DIR`는 한투 접근토큰 파일을 두는 절대 경로다. 한투 키가 하나라도 있으면 필요하다. 키마다 `kis-token.<앱키 해시 앞 16자>.json`(0600)을 만들고 같은 앱키의 토큰이 남아 있으면 그대로 쓴다. 토큰 발급마다 알림톡이 가므로 재시작해도 남는 경로여야 한다. 시세 노드 유닛은 `DynamicUser`와 `ProtectSystem=strict`라서 이 경로를 쓸 수 있게 `StateDirectory=tikk-feed/%i`가 필요하다.
- `TIKK_FEED_SECONDARY_NOTICE`는 `1`이면 보조 원천이 키를 가진 동안 구독자에게 `secondary` 원천 상태를 보낸다(기본 `0`). 웹이 `secondary`를 받는 배포가 끝난 뒤에 켠다. 옛 웹은 모르는 상태 값을 끊김으로 그린다.
- 시세 노드는 거래일 07:50~20:00에만 한투 대기 세션을 열고 증권사 상태를 판정한다. 대기 키의 연결 상태와 분 단위 수요 최대치는 `GET /internal/v1/health`의 `sources`에서 본다.
- `TIKK_FEED_MAX_CONNECTIONS_PER_ACCOUNT`는 노드 프로세스 하나에서 계정당 허용하는 최대 WebSocket 연결 수다(기본 5, 1 이상 정수). 상한을 넘은 새 연결은 업그레이드 뒤 `4029 connection_limit`로 닫고 기존 연결은 유지한다. 노드가 여럿이면 노드마다 따로 센다.
- `TIKK_FEED_SHARED_DIR`는 수집기가 기록하는 공용 자료 폴더의 절대 경로다(선택, 예 `/srv/tikk/shared`). 설정하면 시세 노드가 `whales/<관측일>/*.jsonl`·`flow_links/<관측일>/*.jsonl`·종목 목록(`symbols`)을 읽기 전용으로 꼬리 읽어 `WHALE:ALL` 스트림을 내고, 비워 두면 `WHALE:ALL` 구독을 `unsupported_stream`으로 거절한다.
- 키움 키마다 `KiwoomStream`(시세 전용 경로) 하나를, 한투 대기 키마다 `KisMarketStream` 하나를 열고, 수요 합집합은 `feed-ingest`가 키 풀에 나눈다. 대기 키는 평소 접속만 유지하고 등록은 0개이며, 키움이 증권사 단위로 막힐 때만 수요를 받는다([`feed-hub.md`](feed-hub.md)의 수집 키 풀).
- 한투 실시간 서버 주소는 `ws://ops.koreainvestment.com:21000`(평문)이고 접속키(approval key)는 키마다 한 번 받는다. 접속키 유효기간과 발급 한도는 확인하지 못했다.
- NXT 상장 목록(`NxtListing`)은 비어 있는 채로 시작한다. NXT 예상 체결 이어 붙이기는 이 목록을 채우는 일이 남았다.
- 이 PC에서 실제 바이너리는 띄우지 않았다. 세션이 열리면 키움에 접속할 수 있어서다. 설정은 `crates/feed-hub/tests/node.rs`, 수집 경로는 합성 세션 시험이 확인한다.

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
