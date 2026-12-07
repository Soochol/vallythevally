# 여러 사용자 서비스 운영 점검표

[`multiuser-deploy.md`](multiuser-deploy.md)의 실행 파일을 실제로 켜기 전과 켠 뒤에 볼 항목이다. 켜는 일은 사용자 승인 뒤에 한다. 개시 단계(초대 10~100명)는 호스트 하나에 `api`와 시세 노드 하나를 둔다(Q129, 게이트웨이 셀은 [ADR 0085](adr/0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md)로 퇴역·삭제).

## 인프라 정의

| 항목 | 정의 |
|---|---|
| 리전·망 | 서울 리전(D6) 호스트 하나. 공개 포트는 80·443뿐이다. SSH와 Postgres는 tailnet에서만 받는다 |
| 고정 IP | 호스트에 고정 공인 IP 하나. 수집기와 시세 노드의 운영자 키 호출이 이 IP에서 나간다(사용자 키 주문은 사용자 PC에서 직접 나간다) |
| L4 | 개시 단계는 부하분산 없이 고정 IP로 받는다. TLS는 호스트의 Caddy가 끝낸다(ADR 0060) |
| DNS | `tikk.trading`만 Cloudflare 프록시. `vault.`·`rt.`는 프록시하지 않는 A 레코드로 고정 IP를 가리킨다 |
| Cloudflare 규칙 | `/assets/*`만 캐시한다. `/v1/*`·`/api/*`는 캐시하지 않는다. `/v1/auth/*`·`/v1/session/*/start`에 IP당 요청 수 제한을 건다. 원본 인증서는 Caddy가 받은 것을 쓰고 SSL 모드는 Full(strict) |
| 원본 서버 | `deploy/multiuser/Caddyfile`. `/internal/*`은 어느 공개 호스트에서도 404다 |

## 켜기 전

- [ ] `api`·시세 노드 env가 600이고 `LoadCredential` 경로에 있다.
- [ ] 추천 테마 게시를 쓸 때 `api` env에 `TIKK_API_CATALOG_EDITORS`(계정 ID base64url 쉼표 목록)와 `TIKK_API_CATALOG_TOKEN`(`TIKK_API_INTERNAL_TOKEN`을 둔다면 그와 다른 32자 이상 전용 토큰)을 넣었다.
- [ ] `caddy validate --config deploy/multiuser/Caddyfile`이 통과한다(개발 PC에는 Caddy가 없어 아직 돌리지 않았다).
- [ ] `systemd-analyze verify`로 두 유닛(`tikk-api.service`, `tikk-feed@.service`)을 확인했다.
- [ ] 실제 브라우저로 앱 화면을 열어 CSP 위반 보고가 0이다(e2e `public-csp`가 같은 정책으로 확인한다).
- [ ] 운영자 키움 키에 호스트 고정 IP를 등록했다.
- [ ] Postgres 매일 백업과 되살리기 연습을 한 번 했다. 감사 해시 사슬이 되살린 뒤에도 이어진다.

## 관측

| 대상 | 경로·수단 | 보는 값 |
|---|---|---|
| `api` | `GET http://127.0.0.1:8790/internal/v1/health` | 상태 응답 |
| 시세 노드 | `GET http://127.0.0.1:8792/internal/v1/health` | 허브 번호, 활성 연결 수(`connections`), 연결 상한(`maxConnections`), 거절 누적 수(`rejectedConnections`) |
| 프로세스 | `systemctl status tikk-*`, journald | 재시작 횟수, 오류 줄 |

- 상태 경로는 개수와 연결 여부만 답한다. 계정·키·토큰은 싣지 않는다.
- 알림: 유닛이 실패로 끝나면 기존 수집기와 같은 방식(`vally-collector-alert`의 텔레그램 알림)으로 알린다.
- 로그에는 합성 비밀값을 남기지 않는다. 합성 비밀값 0회는 시험이 본다(`crates/feed-hub/tests/node.rs`).

## 서비스별 재시작

- 시세 노드 재시작은 구독이 다시 이어질 때까지 실시간이 끊긴다. 장 마감 뒤에 한다.
- `api`는 상태가 Postgres에 있어 재시작해도 세션과 주문 장부가 남는다.

## 개시 단계에서 잴 값

계획 6절의 측정 전 값이다. 초대 10명 → 100명 → 공개로 넘어갈 때마다 잰다.

- 시세 노드의 연결당 메모리와 처리량(`feed-hub` 측정 예제와 비교)
- 계정별 공용 읽기 한도(`read_limit.rs`)에 걸린 429 비율
