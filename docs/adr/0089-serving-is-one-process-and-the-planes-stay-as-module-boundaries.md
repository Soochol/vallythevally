# 서빙은 프로세스 하나이고 평면은 모듈 경계로 남는다

사용자가 2026-12-07 서빙 프로세스를 하나로 합치는 목표 구조(작업 `serving-consolidation`, `handoffs/serving-consolidation/design.md`)를 승인했다. 지금 서버 PC의 서빙은 `tikk-api`(계정·문서·주문 장부와 공용 자료 읽기), `tikk-feed`(시세 허브), 입구의 Caddy, `vally-server`(운영자 서버, 은퇴 예정), 게이트웨이, Postgres로 갈라져 있다. [ADR 0085](0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md)와 [ADR 0084](0084-the-api-store-is-one-sqlite-file-held-by-one-process-and-writes-are-serialized-globally.md)로 게이트웨이와 Postgres가 사라지고 `vally-server`가 은퇴하면 남는 서빙은 `tikk-api`와 `tikk-feed` 둘이다. `tikk-api`는 이미 계정과 공용 자료 읽기(`shared-reads`)를 라이브러리로 한 프로세스에서 한다. 새로 합치는 것은 시세 노드(`feed-hub`·`feed-ingest`)와 입구의 호스트 가르기·경로 가드·정적 파일·응답 헤더다.

이 ADR은 [ADR 0060](0060-multi-user-service-splits-three-planes-with-gateway-cells-and-a-separate-vault-origin.md)이 평면을 "서로 다른 프로세스"로 나눈 부분을 **평면은 남기고 프로세스 경계는 모듈 경계로 바꾼다**로 고친다. 이 결정은 구조를 정할 뿐이고 서버 PC의 유닛·env·입구는 전환 작업에서 사용자 승인 뒤에 바꾼다. 그 전까지 서버 PC는 지금 구조로 돈다.

## 정한 것

### 서빙 프로세스는 하나이고 모듈 넷이 든다

- **서빙 프로세스는 `tikk-server` 하나다.** 계정 모듈(`crates/api`), 읽기 모듈(`crates/shared-reads`), 시세 모듈(`crates/feed-hub`·`crates/feed-ingest`), edge 모듈(`crates/tikk-server`의 `edge`)을 담는다. 조립과 감독은 `crates/tikk-server`가 한다.
- **수집층은 합치지 않는다.** 수집기·히스토리·재무 수집기는 장중 무중단이어야 하므로 별 프로세스로 남고, 서빙과는 파일(읽기 전용)과 Unix 소켓(수집 탭·조회 풀)으로만 만난다. 시세 허브가 없으면 수집기는 탭을 버리고 센다([ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md)).
- **합치지 않고 지우는 것이 있다.** 게이트웨이는 코드를 서빙 프로세스에 들이지 않고 지운다([ADR 0085](0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md)). Postgres는 SQLite 전환으로 사라지고([ADR 0084](0084-the-api-store-is-one-sqlite-file-held-by-one-process-and-writes-are-serialized-globally.md)), `vally-server`는 운영자 서버 은퇴로 내려간다([ADR 0087](0087-operators-use-the-front-door-with-read-only-ops-routes-and-ssh-admin-channel.md)).
- **입구의 Caddy는 얇은 앞단으로 남는다.** TLS 종단, 클라이언트 IP 헤더, 압축, HSTS만 Caddy가 맡는다. 호스트 가르기, 경로 가드, 정적 파일, 응답 헤더·CSP는 edge 모듈이 맡는다. TLS를 서빙 프로세스가 직접 끝내지 않는다. 인증서와 개인키가 서빙 프로세스에 들어오지 않게 하려는 것이다.

### 평면은 모듈 경계로 남는다

- **크레이트 의존이 경계다.** `api`와 `feed-hub`는 서로를 의존하지 않는다. 둘을 아는 것은 `tikk-server`뿐이다.
- **모듈 사이의 대화는 계약 크레이트의 모듈 포트 둘뿐이다.** `FeedStats`(시세 모듈 → 계정 모듈, 연결·구독·묶음 지연의 스냅샷)와 `AccountGate`(계정 모듈 → 시세 모듈, 로그아웃·탈퇴·차단 때 그 계정의 연결 끊기와 전역 동시 접속 상한). 포트는 채널 손잡이이고 비우면 지금 동작(입장권 60초, 상태는 HTTP)으로 돌아간다.
- **리스너·호스트 이름·입장권은 합쳐도 그대로다.** 시세 모듈은 자기 포트(`rt.` 호스트, `/v1/feed`만)와 60초 입장권(공개키 검증)을 유지하고 세션 쿠키로 바꾸지 않는다. 계정 모듈의 내부 라우터는 루프백 전용이다. edge 모듈의 공개 리스너와 내부 라우터는 갈라 둔다.
- **env 접두사는 모듈별로 유지한다.** env 파일은 하나지만 `TIKK_API_*`·`TIKK_FEED_*`는 그대로이고 조립용만 `TIKK_SERVER_*`다. 모듈마다 조립 함수 하나를 라이브러리에 두고 서빙 프로세스와 모듈 단독 실행 파일이 같은 함수를 부른다.
- **프로세스 안 격리를 구조로 건다.** 시세 모듈은 전용 런타임과 전용 리스너를 갖고, 모듈 감독자가 시세 모듈의 패닉·오류를 프로세스 안에서 되살린다(웹은 기존 규칙대로 스냅샷부터 다시 받는다). 계정 모듈이 끝나면 프로세스를 끝내 systemd가 다시 띄운다. 메모리 상한은 유닛에 건다. 통과선을 못 넘으면 시세 모듈을 합치지 않는다.

### 떼어낼 이음매를 남긴다

- 시세 모듈은 `feed-hub` 실행 파일(얇은 진입점)로 언제든 별 프로세스가 될 수 있다. 설정 한 줄과 유닛 하나로 되돌아가고 웹·입구·입장권·프레임 형식은 바뀌지 않는다. 그 실행 파일을 지우지 않고, 조합을 도는 시험 하나를 병합 검사에 남긴다.
- 수집기와 다른 호스트로 서빙이 옮겨 가면 시세 모듈은 반드시 수집기 옆에 남겨야 한다. 탭이 Unix 소켓이기 때문이다.
- 무거운 읽기(스크리너·백테스트·유사 패턴)를 별 프로세스로 떼는 자리와 조건은 설계서에 적었고, 이번에는 만들지 않는다.

## 바꾸는 것

- **ADR 0060**: 세 평면이 "서로 다른 프로세스"라는 부분을 평면은 남기고 프로세스 경계는 모듈 경계로 바꾼다. 호스트 이름과 권한의 분리는 그대로다.
- **ADR 0059**: 입구의 Caddy 뒤는 서빙 프로세스 하나이고, Caddy는 TLS와 입구만 맡는다. 입구가 어디서 들어오는지는 이 ADR이 정하지 않는다.

## Considered Options

- **지금처럼 `tikk-api`와 `tikk-feed`를 따로 두기**: 운영 단위가 둘로 남고 로그아웃·탈퇴 때 시세 연결이 입장권 수명(60초)까지 남으며, 전역 동시 접속 상한을 노드마다 따로 집행한다. 합쳐서 얻는 것은 정확한 접속 제어와 운영 단순화이고, 성능이 아니다.
- **Caddy까지 없애고 서빙 프로세스가 TLS를 끝내기**: 인증서 발급·갱신과 개인키가 서빙 프로세스에 들어온다. TLS는 서빙 밖에서 끝낸다는 규칙을 깨므로 버렸다.
- **계정·읽기·시세를 한 모듈로 섞기**: 시세 모듈의 지연과 메모리를 계정 쪽 작업이 직접 흔들 수 있고, 시세 모듈을 다시 떼어낼 이음매가 없어진다. 크레이트 의존과 모듈 포트로 경계를 구조에 박아 두었다.
- **읽기 모듈까지 지금 별 프로세스로 떼기**: 위험의 실체는 시세 모듈보다 읽기 모듈의 메모리 판과 DuckDB에 있지만, 지금도 같은 프로세스(`tikk-api`)에 있던 위험이다. 조건을 적어 두고 필요해지면 뗀다.

## Consequences

- 서빙의 유닛·env·배포 단계가 셋(`tikk-api`·`tikk-feed`·`tikk-gw`)에서 하나로 준다. 시세 허브와 계정 모듈의 버전 어긋남이 없다.
- 메모리 합계가 주로 줄어드는 까닭은 합쳐서가 아니라 `vally-server`·게이트웨이·Postgres를 없애서다. 시세 노드를 `tikk-api`와 합쳐서 줄어드는 메모리는 사실상 0이다. 사용자 경로의 지연도 이 결정으로 줄지 않는다.
- 로그아웃·탈퇴·차단 즉시 시세 연결이 끊기고 동시 접속 상한이 노드 수와 무관하게 정확해진다.
- 시세 모듈의 결함이 같은 프로세스의 메모리와 CPU를 나눠 쓰는 위험이 생긴다. 전용 런타임·감독자·메모리 상한과 통과선으로 막고, 못 막으면 이음매로 뗀다.
- 웹 폴더와 CSP가 한 프로세스의 한 설정이 되어 같이 바뀐다. 웹만 바뀐 배포는 프로세스를 다시 띄우지 않는다.
- SQLite 파일을 여는 프로세스는 서빙 프로세스 하나다([ADR 0084](0084-the-api-store-is-one-sqlite-file-held-by-one-process-and-writes-are-serialized-globally.md)의 "한 호스트의 한 프로세스" 제약과 같다).
- 서버 PC에서 `tikk-api`·`tikk-feed`를 `tikk-server`로 바꾸는 전환과 Caddy의 처리 묶음을 얇게 바꾸는 전환은 이 ADR에 포함하지 않고 운영 승인 뒤 하루에 하나씩 한다.
