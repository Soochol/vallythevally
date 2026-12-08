# 여러 사용자 서비스 운영 점검표

[`multiuser-deploy.md`](multiuser-deploy.md)의 실행 파일을 실제로 켜기 전과 켠 뒤에 볼 항목이다. 켜는 일은 사용자 승인 뒤에 한다. 개시 단계(초대 10~100명)는 호스트 하나에 `api`, 게이트웨이 셀 하나(`TIKK_API_GW_CELLS=1`), 시세 노드 하나를 둔다(Q129).

## 인프라 정의

| 항목 | 정의 |
|---|---|
| 리전·망 | 서울 리전(D6) 호스트 하나. 공개 포트는 80·443뿐이다. SSH는 tailnet에서만 받는다. `api` 저장소는 호스트의 SQLite 파일이다(Postgres에서 옮기기 전과 되돌리기 시한까지는 Postgres도 tailnet에서만 받는다) |
| 고정 IP | 호스트에 고정 공인 IP 하나. 증권사 호출이 모두 이 IP에서 나간다 |
| L4 | 개시 단계는 부하분산 없이 고정 IP로 받는다. 셀을 늘릴 때 L4 부하분산을 앞에 두고 TLS는 계속 호스트의 Caddy가 끝낸다(ADR 0060) |
| DNS | `tikk.trading`만 Cloudflare 프록시. `vault.`·`rt.`·`gw.`는 프록시하지 않는 A 레코드로 고정 IP를 가리킨다 |
| Cloudflare 규칙 | `/assets/*`만 캐시한다. `/v1/*`·`/api/*`는 캐시하지 않는다. `/v1/auth/*`·`/v1/session/*/start`에 IP당 요청 수 제한을 건다. 원본 인증서는 Caddy가 받은 것을 쓰고 SSL 모드는 Full(strict) |
| 원본 서버 | `deploy/multiuser/Caddyfile`. `/internal/*`은 어느 공개 호스트에서도 404다 |

## 켜기 전

- [ ] 오프라인 PC에서 루트 키를 만들고 루트 공개키를 금고 설정과 셀 env에 넣었다.
- [ ] 셀 연결 키·임대 키 인증서의 recipient가 서로 다르고, 만료가 30일 넘게 남았다.
- [ ] `api`·셀·시세 노드 env가 600이고 `LoadCredential` 경로에 있다. `TIKK_API_INTERNAL_TOKEN`과 `TIKK_GW_INTERNAL_TOKEN`이 같다.
- [ ] 추천 테마 게시를 쓸 때 `api` env에 `TIKK_API_CATALOG_EDITORS`(계정 ID base64url 쉼표 목록)와 `TIKK_API_CATALOG_TOKEN`(`TIKK_API_INTERNAL_TOKEN`과 다른 32자 이상 전용 토큰)을 넣었다.
- [ ] `TIKK_API_GATEWAY_INTERNAL_URL`이 루프백 셀 주소(`http://127.0.0.1:8791`)다.
- [ ] `caddy validate --config deploy/multiuser/Caddyfile`이 통과한다(개발 PC에는 Caddy가 없어 아직 돌리지 않았다).
- [ ] `systemd-analyze verify`로 세 유닛을 확인했다.
- [ ] 실제 브라우저로 앱 화면을 열어 CSP 위반 보고가 0이다(e2e `public-csp`가 같은 정책으로 확인한다).
- [ ] 운영자 키움 키에 호스트 고정 IP를 등록했다.
- [ ] 셀 env의 `TIKK_GW_EGRESS_IPS`에 호스트 고정 공인 IP를 넣고 `GET /v1/gateway-egress`가 그 목록과 `assignment: "register_all"`을 앱 출처 CORS로 돌려주는지 확인했다.
- [ ] 사용자 안내에 "키움·한투 앱 설정에 게이트웨이 IP를 등록해야 한다"는 문장과 그 IP가 있다.
- [ ] Postgres에서 SQLite로 옮기기 전: 서버 PC 측정(M2)이 통과선 안이고, [api 저장소](api-store.md#postgres에서-옮기기)의 리허설을 한 번 했다.
- [ ] SQLite로 전환한 뒤: `tikk-litestream`·`tikk-backup.timer`·`tikk-watch.timer`가 켜져 있고 `tikk-watch status`에 복제 지연·마지막 스냅샷·스냅샷 검사 통과가 보인다([`multiuser-deploy.md`](multiuser-deploy.md#서버-pc에-설치)).
- [ ] 텔레그램으로 실패 알림을 한 번 받아 봤고, 집 밖에서 `https://tikk.trading/api/server-mode`를 1분마다 보는 감시가 있다.
- [ ] 원격 보관: R2와 age 키가 준비돼 `journalctl --user -u tikk-backup`에 `원격 보관:`이 보인다. 준비 전에는 서버 PC 밖에 사본이 **없다**는 것을 알고 있다.
- [ ] age 개인키가 오프라인 매체와 개발 PC 비밀 저장소에 있고, 서버 PC와 R2에는 없다. R2 수명 주기 규칙(시간별 3일, 일별 30일)을 걸었다.
- [ ] 로컬 복제본에서 되살리는 연습과, 개인키를 꺼내 원격 사본을 되살리는 연습을 한 번씩 했다. 이후 분기마다 한다.
- [ ] 정전에 대비한 UPS가 있다.
- [ ] 배포 되돌리기 전에 [`multiuser-deploy.md`](multiuser-deploy.md#배포-되돌리기)의 "배포 되돌리기"를 읽었다(Postgres 마이그레이션 0025 뒤에는 이전 바이너리가 뜨지 않는다).

## 관측

| 대상 | 경로·수단 | 보는 값 |
|---|---|---|
| `api` | `GET http://127.0.0.1:8790/internal/v1/health` | 모으기 예약 연결 여부, 셀 수, 저장소 통계(`storage`, [읽는 법](api-store.md#상태-확인)) |
| 백업·복제·감시 | `tikk-watch status` | 유닛, 디스크 여유, DB·WAL 크기, 스냅샷·원격 보관·복제 지연, 가입·동시 접속 |
| 게이트웨이 셀 | `GET http://127.0.0.1:8791/internal/v1/health` | 셀 번호, Actor 수, 용량, 임대 키 여부 |
| 시세 노드 | `GET http://127.0.0.1:8792/internal/v1/health` | 허브 번호, 활성 연결 수(`connections`), 연결 상한(`maxConnections`), 거절 누적 수(`rejectedConnections`) |
| 프로세스 | `systemctl --user status 'tikk-*'`, journald | 재시작 횟수, 오류 줄 |

- 상태 경로는 개수와 연결 여부만 답한다. 계정·키·토큰은 싣지 않는다.
- 알림: `tikk-watch`(1분)와 `OnFailure=`가 텔레그램으로 보낸다([감시와 알림](multiuser-deploy.md#감시와-알림)). 게이트웨이 Actor 수가 용량의 80%를 넘을 때와 인증서 만료 30일 전 알림은 아직 없다.
- 로그는 셀 번호·Actor 수·증권사·오류 범주만 남긴다. 합성 비밀값 0회는 시험이 본다(`crates/broker-gw/tests`, `crates/feed-hub/tests/node.rs`).

## 셀 단위 배포

- 새 실행 파일은 셀 하나씩 바꾼다: `systemctl restart tikk-gw@<셀>`. 재시작하면 그 셀의 Actor가 사라지고 브라우저는 금고 봉투로 다시 붙는다. 장중에는 하지 않는다.
- 시세 노드 재시작은 구독이 다시 이어질 때까지 실시간이 끊긴다. 장 마감 뒤에 한다.
- `api`는 상태가 SQLite 파일에 있어 재시작해도 세션과 주문 장부가 남는다. 프로세스는 하나라 재시작하는 몇 초 동안 응답하지 않는다. 모으기 예약은 다음 20초 주기에 이어진다.

## 공개 단계

가입 상한은 `POST /internal/v1/signup`의 `maxAccounts`로 올린다([운영 내부 경로](multiuser-deploy.md#운영-내부-경로)). 단계를 올리는 것은 사용자 승인 뒤에 한다. 앞 단계의 값을 장중에 재고 통과를 확인한 뒤 올린다. 상한 자체는 없애지 않는다.

| 가입 상한 | 올리기 전 조건 | 이 단계에서 잴 값 |
|---|---|---|
| 100 | 운영 주체·보호책임자·연락 이메일을 채우고 `TIKK_API_LEGAL_READY=1`(아니면 100 이상은 거절된다), 두 겹 백업과 복구 연습, 외부 감시 | **사용자당 장중 올라가는 대역폭**(회선의 60%를 동시 접속 상한으로 삼는다), 아래 공통 값의 첫 기준 |
| 1,000 | 100 단계 값 통과, 대역폭으로 동시 접속 상한을 다시 정함(첫 값 300, `TIKK_WATCH_MAX_CONNECTIONS`) | 공통 값, Cloudflare 터널 경유 WebSocket 처리량, 장 시작 몰림의 주문 의도 p99 |
| 10,000 | 1,000 단계 값 통과, 서버 PC를 계속 쓸지 결정 | 공통 값, 쓰기 점유율의 증가 속도, 복구에 걸리는 시간 |

공통 값(단계마다):

- `api` 저장소: 쓰기 점유율(50%가 5분 이어지면 알림), 쓰기 대기·확정 시간 분포, 묶음 크기, 주문 의도 p50·p99(서버 PC 통과선 p50 ≤ 4ms, p99 ≤ 10ms)
- 디스크: DB·WAL·복제본 크기, 여유 비율, 스냅샷 한 번에 걸리는 시간과 압축 크기
- 시세 노드: 동시 연결 수, 연결당 메모리와 처리량(`feed-hub` 측정 예제와 비교)
- 게이트웨이 셀: 상주 메모리와 Actor당 메모리, 증권사 세션 하나의 실시간 등록 상한, IP 단위 호출 한도
- 한도: 계정별 읽기·쓰기 한도에 걸린 429 비율, AI 보조 하루 사용액

## 개시 단계에서 정할 것

- 운영자 키 수와 IP 하나에 실을 수 있는 사용자 키 수
