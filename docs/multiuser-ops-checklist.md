# 여러 사용자 서비스 운영 점검표

[`multiuser-deploy.md`](multiuser-deploy.md)의 실행 파일을 실제로 켜기 전과 켠 뒤에 볼 항목이다. 켜는 일은 사용자 승인 뒤에 한다. 개시 단계(초대 10~100명)는 호스트 하나에 `api`, 게이트웨이 셀 하나(`TIKK_API_GW_CELLS=1`), 시세 노드 하나를 둔다(Q129).

## 인프라 정의

| 항목 | 정의 |
|---|---|
| 리전·망 | 서울 리전(D6) 호스트 하나. 공개 포트는 80·443뿐이다. SSH와 Postgres는 tailnet에서만 받는다 |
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
- [ ] Postgres로 도는 동안: Postgres 매일 백업과 되살리기 연습을 한 번 했다. 감사 해시 사슬이 되살린 뒤에도 이어진다.
- [ ] SQLite로 전환한 뒤: `tikk-backup.timer`가 켜져 있고 `journalctl --user -u tikk-backup`에 `원격 보관:`이 보인다([`multiuser-deploy.md`](multiuser-deploy.md)의 "api DB 백업과 복구").
- [ ] age 개인키가 오프라인 매체와 개발 PC 비밀 저장소에 있고, 서버 PC와 R2에는 없다. R2 수명 주기 규칙(시간별 3일, 일별 30일)을 걸었다.
- [ ] 개인키를 꺼내 오는 단계부터 원격 사본 복원까지 복구 연습을 한 번 했다. 이후 분기마다 한다.
- [ ] 배포 되돌리기 전에 [`multiuser-deploy.md`](multiuser-deploy.md)의 "배포 되돌리기"를 읽었다(Postgres 마이그레이션 0025 뒤에는 이전 바이너리가 뜨지 않는다).

## 관측

| 대상 | 경로·수단 | 보는 값 |
|---|---|---|
| `api` | `GET http://127.0.0.1:8790/internal/v1/health` | 모으기 예약 연결 여부, 셀 수 |
| 게이트웨이 셀 | `GET http://127.0.0.1:8791/internal/v1/health` | 셀 번호, Actor 수, 용량, 임대 키 여부 |
| 시세 노드 | `GET http://127.0.0.1:8792/internal/v1/health` | 허브 번호 |
| 프로세스 | `systemctl status tikk-*`, journald | 재시작 횟수, 오류 줄 |

- 상태 경로는 개수와 연결 여부만 답한다. 계정·키·토큰은 싣지 않는다.
- 알림: 유닛이 실패로 끝나면 기존 수집기와 같은 방식(`vally-collector-alert`의 텔레그램 알림)으로 알린다. Actor 수가 용량의 80%를 넘을 때와 인증서 만료 30일 전 알림은 상태 경로를 읽는 점검으로 만들어야 한다(아직 없다).
- 로그는 셀 번호·Actor 수·증권사·오류 범주만 남긴다. 합성 비밀값 0회는 시험이 본다(`crates/broker-gw/tests`, `crates/feed-hub/tests/node.rs`).

## 셀 단위 배포

- 새 실행 파일은 셀 하나씩 바꾼다: `systemctl restart tikk-gw@<셀>`. 재시작하면 그 셀의 Actor가 사라지고 브라우저는 금고 봉투로 다시 붙는다. 장중에는 하지 않는다.
- 시세 노드 재시작은 구독이 다시 이어질 때까지 실시간이 끊긴다. 장 마감 뒤에 한다.
- `api`는 상태가 Postgres에 있어 재시작해도 세션이 남는다. 모으기 예약은 다음 20초 주기에 이어진다.

## 개시 단계에서 잴 값

계획 6절의 측정 전 값이다. 초대 10명 → 100명 → 공개로 넘어갈 때마다 잰다.

- 셀 하나의 상주 메모리와 Actor당 메모리
- 증권사 세션 하나의 실시간 등록 상한(키움), 운영자 키 수
- 증권사 IP 단위 호출 한도와 IP 하나에 실을 수 있는 사용자 키 수
- 시세 노드의 연결당 메모리와 처리량(`feed-hub` 측정 예제와 비교)
- 계정별 공용 읽기 한도(`read_limit.rs`)에 걸린 429 비율
