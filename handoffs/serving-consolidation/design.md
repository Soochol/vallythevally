# 서빙 프로세스 통합 목표 구조 — 설계 제안

작업 serving-consolidation · 2026-12-07 · 설계(구현 없음). 사용자 승인(2026-12-07) "서빙을 프로세스 하나로 합치는 목표 구조를 설계로 정리"에 따른 제안이고, 사용자 확인을 받은 뒤에만 구현한다. **2026-12-07 21시 개정**: 클라우드 설계 3판(작업 `cloud-architecture`)의 Q20=A 승인에 맞춰 Caddy를 없애지 않고 얇은 앞단으로 남기는 것으로 고쳤다. 바뀐 곳은 결정 기록의 개정 표에 모았다.

코드 인용은 직결 통합 브랜치 `bolt/direct-feed-policy-opus`(#1532) 기준이다. 서버 PC 숫자는 2026-12-07 12:59~13:05 KST(장중, 수집기 가동)에 읽기 전용(ps, ss, /proc, journalctl, 루프백 GET, 집계 SELECT)으로 잰 것이다. 서버 PC는 아직 main 코드(#1532 배포 전)로 돌고 있다. 서버 PC와 운영 서비스는 아무것도 바꾸지 않았다.

숫자 표기: **실측**이라고 적은 것만 잰 값이다. 나머지는 **추정**이고 3.4의 측정으로 확정한다.

## 결정 기록(2026-12-07 사용자 확인)

방향과 Q1~Q12의 권장안을 모두 승인했다. 그 뒤 클라우드 이전 설계 3판이 공개 입구를 "(a) 집 IP 직접 + 터널 예비"로 정했고, 사용자가 그 설계의 Q20=A를 승인했다(12-07 21시). Q2·Q7·Q8은 아래 개정 표대로 바뀐다. 트랙 선언은 원장에 들어가 있다(5.4). 착수 지시는 오케스트레이터가 한다.

| Q | 결정 |
|---|---|
| Q1 | 시세 노드를 서빙 프로세스에 넣는다(전용 런타임·리스너·감독). 통과선 M1~M3을 못 넘으면 넣지 않는다 |
| Q2 | **(개정)** Caddy는 TLS·두 입구·클라이언트 IP·압축만 맡는 얇은 앞단으로 남긴다. 호스트 가르기·경로 가드·정적 파일·응답 헤더·CSP는 계획대로 edge 모듈이 맡는다. 마지막 전환(X3)에서 Caddy의 처리 묶음을 얇은 쪽으로 바꾼다 |
| Q3 | 소켓 인계 + 종료 알림 흩뿌리기 + 장외 배포 + 웹만 바뀌면 재시작 없음. 두 세대 인계는 하지 않는다 |
| Q4 | 코드는 public-open-sqlite store:3·guard:2와 operator-parity ops-api:4 통합 뒤 시작한다(겹침 수용 선언). 단 위 보류가 먼저다 |
| Q5 | X2는 S4 착지·G4 뒤, X3은 X2 + 3거래일, 정리는 X3 + 5거래일. 서버 PC 전환은 하루에 하나 |
| Q6 | 서버 PC 운영 변경은 X1 측정 / X2 / X3 / X4 네 묶음으로 미리 승인받고, X2만 실행 직전 다시 확인한다 |
| Q7 | **(개정)** 필요 없다. 터널 ingress는 계속 `http://localhost:8081`(Caddy 터널 입구)이고 사용자가 대시보드에서 바꿀 것이 없다. X3은 오케스트레이터가 Caddy를 재적재한다 |
| Q8 | **(개정)** docker 데몬은 유지한다(Caddy가 쓴다). Postgres 컨테이너 삭제는 그대로다 |
| Q9 | `tikk-api` 실행 파일은 지우고 `feed-hub` 실행 파일은 이음매로 남긴다 |
| Q10 | 메모리 상한 첫 값 `MemoryHigh=5G`·`MemoryMax=6G`, X1 측정으로 확정 |
| Q11 | G5(게이트웨이 코드 삭제)는 별도 작업으로 두고 seam:3 통합 뒤 지시한다 |
| Q12 | 기존 트랙 수정 세 건 승인: SQLite store S4 touch-set에 `crates/api/src/serve.rs` 추가, 동시 접속 상한 300 구현은 seam:2가 맡음, 운영자 은퇴 infra-3의 `operator-retire check`가 유닛·env 이름을 인자로 받음 |

실측 중 드러난 터널 실행 인자 문제는 오케스트레이터가 따로 처리한다.

### 개정(2026-12-07 21시) — 클라우드 설계 3판 Q20=A

까닭: 1판의 전제는 "TLS는 Cloudflare가 끝낸다"였다. 집 IP 직접 입구에서는 집에서 TLS를 끝내야 하고, 이 설계의 규칙 "TLS는 서빙 밖에서 끝낸다"(6.4)도 그대로다. 그래서 TLS를 끝내는 프로세스(Caddy)가 남는다. 근거는 클라우드 설계서 4.4다.

| 항목 | 1판 | 개정 |
|---|---|---|
| Q2, 2.3 | Caddy를 없앤다 | 얇은 앞단으로 남긴다. Caddy에 남는 일: TLS 종단, 두 입구(직접·터널), 클라이언트 IP 헤더, 압축, HSTS |
| deploy-2 | Caddy 없는 설치 경로, 기대 ingress 문서 | 얇은 처리 묶음(`rt.` → 8792, 그 밖 → 8780)을 Caddyfile에 더하고 X3용 전환·되돌리기 경로와 `serving-cutover check`를 둔다. 기대 ingress 문서는 뺀다 |
| X3 | 사용자가 대시보드에서 터널 ingress 3줄 변경, 이틀에 나눠 | 오케스트레이터가 Caddy 처리 묶음을 얇은 쪽으로 바꾸고 관리 소켓으로 재적재(연결을 끊지 않는다). 하루에 끝난다. 되돌리기는 직전 설정 재적재 |
| Q7 | 사용자가 ingress를 바꾼다 | 필요 없다 |
| deploy-3, X4 | Caddyfile 삭제, Caddy 컨테이너 정지·삭제 | Caddyfile·컨테이너 유지. deploy-3은 Caddyfile에서 옛 처리 묶음만 지운다. 옛 유닛·`multiuser-build`·`multiuser-install` 정리는 그대로 |
| Q8 | docker 비활성 | 유지. Postgres 컨테이너 삭제는 그대로 |
| M6 | edge 경유 p50 ≤ account 직접 + 0.03ms | edge 리스너 직접 기준은 그대로. Caddy 경유는 지금 실측(+0.13ms)보다 느려지지 않을 것 |
| 압축 | Cloudflare가 한다 | 직접 길에서는 Caddy가 한다. 터널 길(방패 모드)은 Cloudflare |
| policy-1의 ADR 0059 개정 줄 | 입구가 Caddy 없이 터널 → 서빙 | 입구 Caddy 뒤가 서빙 프로세스 하나 |
| 성능 숫자(0절, 3.1, 3.2) | Caddy 홉 0.13ms와 Caddy·docker 182MB가 사라짐 | 둘 다 남는다. 서빙 합계 추정은 약 2.08GB에서 약 2.25GB로 고쳤다 |
| 다른 작업과의 순서 | — | `deploy/multiuser/Caddyfile`·`web/src/vault/headers.test.ts`는 cloud-architecture entry:2가 먼저 고치고 이 작업의 edge:1·deploy:2가 그 뒤(4.3의 9) |

트랙 수와 step 수, 트랙별 touch-set, 트랙 사이 의존은 원장 선언과 같다. 달라지는 것은 step의 내용과 다른 작업과의 겹침 선언 한 줄이다(5.4).

## 0. 결론 (한 쪽)

1. **목표 구조는 세 층이다.** 수집층(지금 그대로) / 서빙 프로세스 하나 `tikk-server` / 입구(TLS를 끝내는 얇은 Caddy. 평시는 집 IP 직접, 비상은 `cloudflared` 터널). 서버 PC의 서빙 프로세스는 7개(vally-server, tikk-api, tikk-feed, tikk-gw, Caddy, Postgres, cloudflared)에서 3개(tikk-server, Caddy, cloudflared)가 된다. docker는 Caddy 때문에 남는다.
2. **`tikk-api`는 이미 "api + 공용 자료 읽기"를 한 프로세스에서 한다**(`shared-reads`는 라이브러리이고 `api` 라우터에 합쳐져 있다). 그래서 새로 합치는 것은 시세 노드(`feed-hub` + `feed-ingest`)와 입구 일(Caddy가 하던 호스트 가르기·경로 가드·정적 파일·헤더) 둘뿐이다. Caddy에는 TLS·두 입구·클라이언트 IP·압축만 남는다.
3. **성능 이득은 "합쳐서"가 아니라 "없애서" 나온다.** 있는 그대로 적는다.
   - 메모리: 서빙 합계 약 4.9GB → 약 2.25GB(실측 기반 추정). 줄어드는 2.7GB 가운데 2.6GB는 vally-server 정지(이미 승인된 운영자 서버 은퇴 단계 B), 약 0.07GB는 Postgres·게이트웨이다. Caddy와 docker(합쳐 약 164MB)는 남는다. **시세 노드를 api와 합쳐서 줄어드는 메모리는 10~20MB(추정)로 사실상 0이다.**
   - 지연: **이 작업이 사용자 경로에서 줄이는 지연은 없다.** Caddy 홉(요청마다 p50 +0.13ms, 실측)은 TLS를 집에서 끝내는 값으로 남는다. api와 시세 노드 사이에는 지금도 뜨거운 경로의 왕복이 없다(입장권을 공개키로만 검증). 합쳐도 시세 전달 지연은 그대로다. 입구 지연(터널 0.3초 → 직접 0.01초대)은 클라우드 설계 1단계가 줄인다.
   - 합쳐서 새로 얻는 것은 성능이 아니라 **정확한 접속 제어**(로그아웃·탈퇴 즉시 시세 연결 끊기, 전역 동시 접속 상한)와 **운영 단순화**(유닛·env·배포 단계 3 → 1, 허브와 api의 버전 어긋남 없음)다.
4. **합친 뒤의 위험은 구조로 막는다.** 시세 모듈은 전용 런타임(스레드 2)·전용 리스너·전용 호스트 이름을 그대로 갖고, 모듈 감독자가 시세 모듈의 패닉을 프로세스 안에서 되살린다. 메모리 상한은 유닛에 건다. 통과선(3.4)을 못 넘으면 합치지 않는다.
5. **떼어낼 이음매를 남긴다.** 시세 모듈은 `feed-hub` 실행 파일(얇은 진입점)로 언제든 다시 별 프로세스가 된다. 웹·입구·계약은 바뀌지 않고 설정 한 줄(`TIKK_SERVER_FEED=off`)과 유닛 하나로 끝난다. 떼는 조건은 1.4에 숫자로 적었다. 클라우드로 옮길 때 지킬 이음매는 6절이다.
6. **tikk-gw는 합치지 않고 지운다.** 최근 14일 감사 기록에 게이트웨이 사건이 0건이다(실측). Caddy는 마지막 전환(X3)에서 얇은 앞단이 된다. Postgres는 SQLite 전환으로 사라진다. vally-server는 운영자 서버 은퇴 트랙이 내린다.
7. **순서**: #1532 → SQLite 트랙·운영자 은퇴 트랙(기존) → 이 작업의 코드 13 PR(운영 무변경으로 착지) → 전환 X2(유닛 교체) → X3(Caddy 처리 묶음을 얇게) → 정리. 클라우드 1단계 입구 전환이 X2보다 앞이다. 서버 PC 전환은 하루에 하나만 한다.

## 1. 목표 구조

### 1.1 그림

```
[수집층 — 지금 그대로, 장중 무중단]
  vally-collector(감독 + 키별 자식 + query 자식) · vally-history · vally-financials
  (+ 운영자 은퇴 트랙이 더하는 vally-screener · vally-etf · vally-collector-alert)
        │ 파일(읽기 전용): 공용 자료 폴더, 재무 DB, 스크리너 사본, ETF 폴더, 배정 파일
        │ Unix 소켓: hub-tap-v1/<키>.sock(실시간 원문) · query.sock(지난 자료 조회)
        ▼
[서빙층 — 프로세스 하나: tikk-server]
  ┌ account 모듈 (crates/api)          로그인·세션·문서·감사·주문 장부·키 주인·금고 blob·AI 보조·운영 라우트
  │    └ store                          SQLite 파일 하나, 쓰기 작업자 하나(public-open-sqlite 설계)
  ├ reads 모듈 (crates/shared-reads)   공용 자료 읽기, 스크리너·백테스트·유사 패턴(무거운 계산)
  ├ feed 모듈 (crates/feed-hub + feed-ingest)   수집 탭 → 해석 → 허브 → 사용자 WSS  [전용 런타임·전용 리스너]
  └ edge 모듈 (새로, crates/tikk-server)        호스트 가르기·정적 파일·헤더·공개/내부 리스너 분리
        ▲
[입구층 — tikk-caddy(docker) 하나가 TLS와 두 입구를 맡는다. 클라우드 설계 3.4]
  평시:  사용자 ─ https·wss ─▶ 집 공인 IP:443 ─(공유기 포워딩)─▶ Caddy 직접 입구(TLS 종단, 압축)
  비상:  Cloudflare ─▶ cloudflared-tikk ─▶ Caddy 터널 입구 127.0.0.1:8081(평문, 루프백만)
  두 입구가 같은 처리 묶음을 쓴다
     rt.tikk.trading                   → feed 리스너 8792
     tikk.trading · vault.tikk.trading → edge 리스너 8780
```

### 1.2 모듈과 경계

| 모듈 | 코드 | 리스너 | 런타임 | 쥔 상태 | 비밀값 |
|---|---|---|---|---|---|
| account | `crates/api`(lib) | 내부 전체 라우터 `127.0.0.1:8790`(지금 그대로, 루프백 전용) | 주 런타임 | SQLite 파일, 세션, 입장권 서명 키 | 세션·OAuth·내부 토큰·AI 키 |
| reads | `crates/shared-reads` | account 라우터에 합쳐짐(지금 그대로) | 주 런타임 + 계산은 `spawn_blocking` | 스크리너 메모리 판(849MB), DuckDB 사본, 종목 사전 | 없음 |
| feed | `crates/feed-hub`, `crates/feed-ingest` | `127.0.0.1:8792`(지금 그대로), `/v1/feed`만 | **전용 런타임**(스레드 2) | 스트림 스냅샷·델타 고리, 연결별 보낼 줄 | 없음(입장권 공개키만) |
| edge | `crates/tikk-server/src/edge`(새로) | 공개 리스너 `127.0.0.1:8780`(새로). 앞에 서는 것은 Caddy뿐이다 | 주 런타임 | 웹 폴더 내용(메모리 9MB) | 없음 |
| 조립·감독 | `crates/tikk-server`(새 실행 파일) | — | — | 모듈 수명, 종료 신호, 상태 지표 | — |

경계 규칙 다섯 개. 문서가 아니라 구조가 지키게 한다.

1. **크레이트 의존이 경계다.** `api`와 `feed-hub`는 서로를 의존하지 않는다(지금도 그렇다). 둘을 아는 것은 `tikk-server`뿐이다. 모듈이 서로의 내부 타입을 직접 쥘 수 없다.
2. **모듈 사이 대화는 계약 크레이트의 포트 둘뿐이다**(`crates/contract/src/serving.rs`, 새로).
   - `FeedStats`(feed → account): 연결 수·구독 수·묶음 지연·버린 프레임 수의 스냅샷. `watch` 채널로 읽는다. 운영 라우트 `/v1/ops/status`와 감시가 쓴다. 지금 설계(ops-api-2)의 "허브 `/internal/v1/health`를 HTTP로 부르고 2초 타임아웃"이 메모리 읽기가 된다.
   - `AccountGate`(account → feed): `Revoked(계정)`(로그아웃·탈퇴·차단)과 전역 동시 접속 상한. 허브가 그 계정의 연결을 닫는다. 지금은 입장권을 연결할 때만 보므로 로그아웃한 계정의 시세 연결이 끊길 때까지 남는다.
   - 포트는 채널 손잡이다. 떼어낼 때는 포트를 비워 두면 지금 동작(입장권 60초, 상태는 HTTP)으로 돌아간다.
3. **리스너·호스트 이름·입장권은 합쳐도 그대로 둔다.** feed는 자기 포트(8792)와 `rt.` 호스트와 60초 입장권(`aud=rt`, 공개키 검증)을 유지한다. 같은 프로세스라고 세션 쿠키로 바꾸지 않는다. 이것이 이음매의 본체다.
4. **env 접두사를 모듈별로 유지한다.** env 파일은 하나(`server.env`)지만 `TIKK_API_*`, `TIKK_FEED_*`는 그대로 두고 조립용만 `TIKK_SERVER_*`로 더한다. `service_env::load_values`가 이미 접두사로 가른다.
5. **조립 함수는 모듈마다 하나다.** `api::serve::run(settings, ports, shutdown)`과 `feed_hub::node::run(settings, ports, shutdown)`을 라이브러리에 두고, `tikk-server`와 `feed-hub` 실행 파일이 같은 함수를 부른다. 조립이 두 벌이 되지 않는다.

### 1.3 프로세스 안 격리

| 장치 | 내용 |
|---|---|
| 런타임 분리 | feed는 `tokio` 다중 스레드 런타임(작업 스레드 2, 이름 `feed`)을 따로 갖는다. 허브 루프·탭 읽기·WSS 연결 작업이 모두 여기서 돈다. account·reads·edge는 주 런타임이다. 한쪽 런타임의 긴 작업이 다른 쪽 작업 대기열을 막지 못한다 |
| 무거운 계산 | 지금도 `spawn_blocking` + 세마포어다(`backtest_run.rs:426·479`, `screener/mod.rs:1294·1375`, `screener/memory.rs:684`). 주 런타임의 블로킹 스레드 수에 상한을 두고, 스크리너 판정 동시 수(지금 코어−2 = 14)는 측정 M2 결과로 조정한다 |
| 모듈 감독 | release 프로필은 패닉 때 되감기(unwind)다(`Cargo.toml`에 `panic` 설정 없음). feed 모듈의 작업이 패닉·오류로 끝나면 감독자가 1초 뒤 feed 모듈만 새로 띄운다(새 `epoch` → 웹은 기존 규칙대로 스냅샷부터 다시 받는다). account 모듈이 끝나면 프로세스를 끝내 systemd가 다시 띄운다(주문 장부는 반쯤 산 상태로 두지 않는다) |
| 메모리 | 유닛에 `MemoryHigh`·`MemoryMax`를 건다. feed의 자료 구조는 이미 상한이 있다(연결당 보낼 줄 1MB, 스트림당 고리 600, 계정당 연결 5). 전역 동시 접속 상한(첫 값 300)을 허브가 집행한다 |
| 재시작 | `Restart=on-failure`, `RestartSec=2`(SQLite 설계 B-3과 같음). 리스너는 systemd 소켓 유닛이 쥐어 재시작 동안 연결 거절이 없다(3.3 R4) |
| 설정 검사 | `tikk-server check-config`가 env를 읽어 모든 모듈 설정을 검증만 하고 끝난다. 설치 스크립트가 재시작 전에 돌린다. 설정 실수 하나가 서빙 전체를 못 띄우는 일을 재시작 전에 잡는다 |

### 1.4 이음매 — 나중에 떼어낼 조건과 방법

**(가) feed를 별 프로세스로**

| | |
|---|---|
| 떼는 조건(하나라도) | ① 장중 tikk-server 재시작이 월 1회 이상(배포가 아닌 장애 포함) ② 상시 지표에서 feed 묶음 지연 p99가 20ms(묶음 간격 100ms의 20%)를 5분 넘게 유지하고 같은 시각 PC 전체 부하가 원인이 아님 ③ tikk-server RSS가 `MemoryHigh`의 80%를 넘어 유지 ④ 시세 노드를 둘 이상으로 늘려야 함(동시 접속이 한 노드 한계) ⑤ 장중에 api만 배포해야 하는 일이 생김 |
| 방법 | `TIKK_SERVER_FEED=off`로 tikk-server를 다시 띄우고 `tikk-feed.service`(`feed-hub` 실행 파일, 같은 env 파일, 같은 포트 8792)를 켠다. 웹·입구·입장권·프레임 형식은 바뀌지 않는다 |
| 잃는 것 | `AccountGate` 즉시 끊기(입장권 60초로 돌아감), `FeedStats` 메모리 읽기(HTTP로 돌아감) |
| 썩지 않게 | `feed-hub` 실행 파일을 지우지 않고 얇은 진입점으로 남긴다. "feed를 끈 tikk-server + 따로 뜬 feed-hub" 조합을 합성 탭 소켓으로 도는 시험 하나가 병합 검사에 남는다 |
| 되돌리기 | 반대로: `tikk-feed`를 끄고 `TIKK_SERVER_FEED=on` |

**(나) 무거운 읽기(스크리너·백테스트·유사 패턴)를 별 프로세스로** — 이번에 만들지 않고 자리만 적는다.

- 실제로 서빙 프로세스의 메모리와 크래시 위험을 쥔 것은 feed가 아니라 reads다(메모리 판 849MB, DuckDB는 C++ 라이브러리라 그 안의 abort는 되감기로 못 막는다). 이 위험은 **지금도** 주문 장부와 같은 프로세스(tikk-api)에 있다.
- 떼는 조건: reads 쪽 abort·OOM으로 장중에 주문 장부가 한 번이라도 멈췄을 때, 또는 M2(굶김) 통과선을 런타임 분리로도 못 지킬 때.
- 방법: `shared-reads`에 이미 있는 넘겨주기(`query.rs`의 `QueryForward`가 `QUERY_PATHS`를 수집기 query 자식의 Unix 소켓으로 넘긴다)와 같은 모양으로 `/api/screener/*`·`/api/backtest/*`·`/api/patterns/*`를 `tikk-reads` 프로세스의 소켓으로 넘긴다. 세션 확인(`signed_in`)은 앞단에 그대로라 인증은 안 바뀐다.

**(다) 계정·장부만 다른 호스트로**(SQLite 설계 B-3의 B안) — 합쳐도 이 문은 닫히지 않는다. 그 이음매는 account ↔ reads 사이(읽기 쪽 세션 확인을 입장권으로)이고 별도 설계다.

## 2. 각 프로세스의 운명

| 지금 | 운명 | 근거 | 누가·언제 |
|---|---|---|---|
| vally-collector(감독·키별 자식·query 자식) / vally-history / vally-financials | **유지(분리)** | 장중 무중단 전제. 서빙과의 접점은 파일과 Unix 소켓뿐이고, 허브가 없으면 수집기는 탭을 버리고 센다(ADR 0082). 서빙 재시작이 수집 쓰기에 닿지 않는다 | 변경 없음 |
| vally-server (RSS 2.6GB) | **삭제(서버 PC 배포만)**, 합치지 않음 | 2.2 | 운영자 서버 은퇴 단계 A → 5거래일 → B(기존 트랙) |
| tikk-api (RSS 2.0GB) | **합침** → tikk-server의 account·reads 모듈 | 이미 라이브러리 조립(`api::router_with_assist`). 진입점만 옮긴다 | 이 작업 X2 |
| tikk-feed (RSS 76MB) | **합침** → tikk-server의 feed 모듈(전용 런타임·리스너) | 1.3, 1.4. `feed-hub` 실행 파일은 이음매로 유지 | 이 작업 X2 |
| tikk-gw (RSS 14MB) | **삭제**, 합치지 않음 | 2.1 | G4(#1532 배포 뒤 10거래일) 정지 → G5 삭제(별도 작업) |
| tikk-caddy (docker) | **유지(얇게)**. 호스트 가르기·가드·정적·헤더·CSP는 edge 모듈로 | 2.3 | 두 입구는 cloud-architecture entry:2, 얇게 만드는 것은 이 작업 X3(마지막 전환) |
| cloudflared-tikk | **유지** | 방패 모드의 예비 입구(클라우드 설계 3.4). ingress는 지금처럼 `http://localhost:8081`(Caddy 터널 입구) | 변경 없음 |
| tikk-postgres (docker) | **삭제** | 2.4 | public-open-sqlite P2 → 30일 뒤 컨테이너 삭제(기존 계획) |
| dockerd·containerd | **유지** | Caddy가 쓴다. Postgres 컨테이너가 빠지면 컨테이너는 Caddy 하나다 | Q8(개정) |

### 2.1 tikk-gw — 남은 역할 판정

**코드 근거(#1532 브랜치)**

- G2·G3에서 웹은 `TIKK_DIRECT=on`, 셀은 `TIKK_GW_KIWOOM=drain`·`TIKK_GW_KIS=drain`·`TIKK_GW_BARS=off`다. `drain`의 셀은 신규 주문·정정·모으기 실행을 `unsupported`로 거절하고 조회·취소·불확정 대조만 받는다(`docs/broker-gw.md` "G0 동결과 운전 모드").
- 직결을 켠 웹은 게이트웨이를 부르지 않는다. 첫날 점검표에 "게이트웨이 호스트 요청 0"이 있다(`docs/direct-rollout.md` 7).
- 웹 모으기는 공개 모드에서 숨기고 `TIKK_API_ACCUMULATE`를 끈다(ADR 0082). 셀의 임대 실행이 불릴 일이 없다.
- 키 봉투는 셀 메모리뿐이라 넘겨받을 상태가 없고, 불확정 주문의 원본은 `api` 기록이다(ADR 0082 "넘겨받는 상태").
- 그래서 G2·G3 뒤 셀의 역할은 **되돌리기 대상**(직결에 문제가 났을 때 `on`으로 돌릴 곳) 하나다. G4(10거래일 무사용 확인 뒤 정지) 뒤에는 역할이 없다.

**실측(서버 PC, main 코드 — 아직 게이트웨이가 `on`인 상태)**

| 항목 | 값 |
|---|---|
| RSS / PSS / 익명 메모리 | 14.2MB / 5.8MB / 4.2MB |
| 07:43 재시작 뒤 CPU 누적 | 2.1초(5시간 16분 동안) |
| 8791 포트의 연결 수 | 0 |
| 오늘 로그 | 23줄, 모두 시작·정지 |
| 최근 14일 `audit_log` | 28건: `login` 10, `device_key_bound` 10, `logout` 8. **`broker_connected`·`order_intent` 0건** |
| 계정 / 세션 / 문서 | 2 / 2 / 12 |

게이트웨이를 켜 둔 지금도 쓰이지 않는다. G4 판정(`deploy/gw-stop check --days 10`)은 첫 확인에서 통과할 가능성이 높다.

**판정**: tikk-server에 게이트웨이 코드를 들이지 않는다. G4에서 프로세스를 멈추고 G5에서 지운다. 함께 사라지는 것: `gw.` 호스트 이름, 루트 키·인증서 의식, 봉투·임대, `api`의 게이트웨이 쪽 코드(`accumulate.rs`의 `HttpGateway`·예약 실행, `gateway_drain.rs`, `/internal/v1/audit`, 키 주인 표의 게이트웨이 경로, `aud=gw` 입장권, 셀 배정). 남길 것은 G5에서 `broker-core`로 옮기기로 한 대조 코드뿐이다(#1532 Q226).

주의 하나: 지금 서버 PC의 `tikk-api`는 모으기 예약 실행이 켜져 있다(시작 로그 "모으기 예약 실행을 켰다"). #1532 배포 절차 4(G1 확인)가 끄게 돼 있다.

### 2.2 vally-server — 운영자 은퇴 트랙과의 관계

- **합칠 것이 없다.** vally-server의 운영자 기능은 이미 정문으로 옮기거나(운영 라우트·일지·셋업 묶음) 사용자 PC·수집기로 보내기로 정해졌다(op-policy의 ADR, 운영자 은퇴 설계). 이 작업은 그 결정을 전제로 쓰고 바꾸지 않는다.
- **코드는 남는다.** `crates/server`는 데스크톱 앱의 개인 엔진이고 `api`·`shared-reads`·`feed-*`가 라이브러리로 쓴다. 없어지는 것은 서버 PC의 `vally-server.service`다.
- **메모리 중복의 실체가 여기 있다(실측).** 두 프로세스가 같은 스크리너 메모리 판을 각자 올린다.

  | | vally-server | tikk-api |
  |---|---|---|
  | 시작 로그 | `스크리너 메모리 판을 올렸습니다 stocks=4337 bars=13790940 bytes=849364578` | 같은 줄(같은 값) |
  | 익명 메모리(지금) | 2,549MB | 1,939MB |
  | 최고치 | 3,477MB(cgroup) | 3,699MB(cgroup), 사본이 바뀌어 판을 다시 올릴 때 |

  사본이 바뀌면 둘이 거의 같은 때 판을 다시 올린다(07:43~07:44). 순간 합계는 약 7.2GB다. 단계 B 뒤에는 한 벌(최고 3.7GB)이다.
- **순서 관계**: 단계 A·B와 이 작업의 X2·X3은 서로의 되돌리기 수단이 아니다. 같은 날 하지 않는다는 규칙만 지킨다(4.1).
- **은퇴 트랙이 고쳐야 할 것**: 4.3의 3·4번.

### 2.3 Caddy — 얇은 앞단으로 남긴다 (12-07 개정)

**지금 경로(실측)**: Cloudflare 엣지 → `cloudflared` → `http://127.0.0.1:8081`(Caddy, docker host 네트워크, `auto_https off`) → `8790`(api)·`8792`(feed)·`8791`(gw). TLS는 Cloudflare가 끝내고 Caddy는 평문 HTTP만 다룬다.

**클라우드 1단계 뒤 경로**(entry:2·C11, 이 작업보다 앞): 평시는 집 공인 IP → Caddy 직접 입구(TLS 종단), 비상은 터널 → Caddy `127.0.0.1:8081`. 두 입구가 같은 처리 묶음(snippet)을 쓴다. 이때의 처리 내용은 지금과 같다.

**1판과 달라진 점**: 1판은 "cloudflared만으로 된다"고 보고 Caddy를 없앴다. 집에서 TLS를 끝내야 하므로 Caddy가 남는다. tikk-server가 TLS를 직접 끝내는 안은 인증서 발급·갱신과 개인키가 서빙 프로세스에 들어와 6.4의 규칙을 깨므로 버렸다(클라우드 설계 4.4의 C).

**일을 누가 맡나**(서버 PC의 Caddyfile을 읽었다)

| 일 | 목표 구조에서 |
|---|---|
| TLS 종단, 인증서(Let's Encrypt), 두 입구(직접·터널 평문) | **Caddy.** cloud-architecture entry:2가 만든다 |
| 클라이언트 IP를 한 헤더로 덮어써 넘기기(직접: 원격 주소, 터널: 루프백에서 온 `CF-Connecting-IP`) | **Caddy.** edge와 account는 그 헤더 하나만 읽는다(6.4) |
| 압축 | **Caddy**(직접 입구의 `encode zstd gzip`). 터널 길은 Cloudflare가 한다. edge는 압축하지 않는다 |
| HSTS, Caddy가 스스로 붙이는 헤더 떼기 | **Caddy.** HSTS는 TLS를 끝내는 곳의 일이다(클라우드 설계 부록 A.1) |
| 호스트로 가르기 | Caddy는 "`rt.` → 8792, 그 밖 → 8780" 두 줄만 한다. `tikk.`과 `vault.`를 가르고 모르는 호스트를 404로 닫는 것은 **edge** |
| `/internal/*`·`/vault.html`(앱 호스트)·`/vault-csp.caddy` 404 | **edge.** 공개 리스너(8780)에는 `/internal/*`가 없고, 내부 경로는 루프백 전용 8790에만 있다. Caddy는 8790을 가리키지 않는다 |
| 응답 헤더(nosniff·Referrer-Policy), CSP 3종, `Origin-Agent-Cluster` | **edge.** CSP는 Rust 한 곳에서 만들고 `web/src/vault/headers.ts`와 바이트 대조 시험 |
| 정적 파일(`index.html` SPA 대체, `/assets/*`, `vault.html`, `vault-config.json`) | **edge.** 웹 폴더(9.1MB, 실측)를 시작 때 메모리에 읽는다. 모양은 `crates/server/src/http.rs`의 `static_file`(자산은 파일 아니면 404, 그 밖은 index.html)과 같다 |
| 캐시 헤더 | **edge.** 해시가 붙은 `/assets/*`에 `immutable`. 평시에는 브라우저 캐시, 방패 모드에서는 Cloudflare 캐시 적중도 늘린다. 지금 Caddy는 `Cache-Control`이 없다(ETag만, 실측) |

**edge로 옮겨서 얻는 것**(Caddy가 남아도 그대로)

- #1532 caddy 트랙이 만든 "CSP 선반영 → 관리 소켓 확인 → 웹 폴더 확정, 실패하면 Caddy까지 되돌림" 절차가 배포마다 도는 일이 없어진다. CSP와 웹 폴더가 한 프로세스의 한 설정이 되어 같이 바뀐다. X3 뒤 Caddy를 재적재하는 때는 Caddyfile 자체를 고칠 때뿐이다.
- 웹 폴더가 Caddy의 bind mount가 아니게 되므로 "폴더를 바꿔치지 못하고 rsync로 내용만 맞춤" 제약이 사라져 이름 바꾸기 한 번으로 원자 교체한다.
- 웹만 바뀐 배포는 프로세스를 다시 띄우지 않고 웹 폴더만 다시 읽는다(시세 연결 유지).
- 얇은 Caddyfile은 웹 폴더·금고 설정·CSP를 모른다. 입구를 서울 VM으로 옮길 때(클라우드 2단계) 같은 파일을 그대로 들고 간다.

**1판이 셌지만 얻지 못하는 것**

- 프록시 홉 하나(실측 p50 +0.13ms, 3.1). `rt.`의 WSS 프레임도 계속 Caddy를 거친다.
- docker 의존. Caddy 54MB + dockerd 59MB + containerd 40MB + shim·docker-proxy 가운데 Caddy 몫(실측 RSS).

**Caddyfile에 처리 묶음을 두 벌 두는 기간**

deploy:2는 다른 코드와 함께 X2보다 몇 주 앞서 착지한다(4.1의 3). 그 사이에도 서버 PC의 Caddy는 지금 처리(api 8790·feed 8792·정적 파일)로 돌아야 하고, 입구 쪽 수정(한도·인증서·포트)은 저장소 Caddyfile로 계속 나가야 한다. 그래서 저장소 파일 하나에 처리 묶음을 두 벌 둔다.

| | 내용 |
|---|---|
| 옛 묶음(가칭 `routes-legacy`) | entry:2가 만든 호스트별 처리 그대로. deploy:2는 손대지 않는다 |
| 얇은 묶음(가칭 `routes-edge`) | deploy:2가 더한다. `rt.` → 8792, 그 밖 → 8780. `gw.`는 없다(X3은 G4 뒤) |
| 고르는 곳 | 한 군데. 두 입구가 같은 값을 본다. 기본은 옛 묶음이다. 값은 #1532의 `vault-csp.caddy`처럼 설치 스크립트가 쓰는 한 줄 import 파일이라, 컨테이너를 다시 만들지 않고 관리 소켓 재적재로 바뀐다 |
| X3 | 값을 얇은 쪽으로 쓰고 `caddy validate` → 재적재 → `serving-cutover check`. 실패하면 값을 되돌려 재적재한다. 직접 입구와 터널 입구가 같이 바뀌므로 방패 모드도 같은 처리로 간다 |
| X3 전 거절 조건 | edge 리스너(8780)가 호스트별 가드 표를 통과하지 못하면 설치 스크립트가 전환을 거절한다 |
| 끝 | deploy:3(X3 + 5거래일)이 옛 묶음, `vault-csp-*` snippet, `vault-csp.caddy` import를 지운다. 그 뒤 Caddyfile은 얇은 묶음 하나다 |

**위험과 대책**

- 금고 출처 분리는 브라우저의 출처 격리에 기대는 것이지 프로세스 분리에 기대는 것이 아니다. edge는 `Host`를 닫힌 목록으로만 받고 모르는 호스트는 404다. 호스트별 허용 경로를 시험으로 고정한다(`vault.`에서 `/v1/*` 404, `tikk.`에서 `/vault.html` 404 등 Caddyfile의 모든 가드를 그대로 옮긴 표).
- X2와 X3 사이에는 CSP가 두 곳(옛 묶음의 Caddyfile, edge)에 있다. 그동안 `headers.test.ts`는 둘 다 `headers.ts`와 대조한다(edge-1).
- `rt.`는 edge를 거치지 않는다. feed 리스너가 `/v1/feed`만 받도록 seam-1이 `/internal/v1/health`를 공개 라우터에서 뗀다. 가드 표 시험에 `rt.`의 다른 경로 404를 넣는다.
- `deploy/serving-cutover check`가 "두 입구(직접·터널)에서 `rt.`·`tikk.`·`vault.`가 기대 응답을 주는지"를 입구 쪽 `curl`로 확인한다.

**권장(개정)**: 얇은 앞단으로 남긴다. #1532가 Caddy 배포 절차를 방금 고쳤고 `gw.` 호스트가 G4까지 Caddy 뒤에 있어야 하므로 얇게 만드는 전환은 **마지막(X3)** 에 둔다.

### 2.4 Postgres

- public-open-sqlite 설계대로 사라진다(P2 전환 → 5거래일 → S4에서 코드 삭제 → 컨테이너는 멈춘 채 30일 뒤 삭제). 이 작업이 더하는 것은 없다.
- 실측: DB 크기 8.9MB, 컨테이너 33MB, api가 쥔 연결 3개(docker-proxy 경유). 사라지는 왕복 지연은 SQLite 설계 A-2가 이미 셌다(주문 의도 한 건에 문장 9~11개 왕복). 여기서 두 번 세지 않는다.
- 합친 뒤 SQLite 파일을 여는 프로세스는 tikk-server 하나다(쓰기 작업자는 account 모듈 안). SQLite 설계 A-5의 "한 호스트의 한 프로세스" 제약과 같다. 전환 X2 때 옛 `tikk-api`와 `tikk-server`가 같은 파일을 동시에 열지 못하게 유닛에 `Conflicts=`를 걸고 설치 스크립트가 확인한다.

## 3. 성능 근거

### 3.1 프로세스 사이 왕복 — 지금 무엇이 있고 무엇이 사라지나

| 경로 | 지금 | 목표 | 줄어드는 지연 |
|---|---|---|---|
| 모든 HTTP 요청: 입구 → Caddy → api | 프록시 홉 둘(cloudflared → Caddy → api) | 평시 Caddy(TLS) → edge(같은 프로세스 안에서 account 라우터 호출). 방패 모드는 cloudflared → Caddy → edge | **0.** Caddy 홉은 남는다. **실측**: 같은 GET(`/api/server-mode`, keepalive, 200회 × 3)을 api 직접 p50 0.065~0.069ms·p99 0.09~0.11ms, Caddy 경유 p50 0.19~0.21ms·p99 0.25~0.53ms(홉 하나에 p50 +0.13ms, p99 +0.15~0.43ms). edge가 더하는 것은 M6으로 0.03ms 안에 묶는다. 평시 길에서 cloudflared 홉과 해외 경유가 빠지는 것은 클라우드 설계 1단계의 이득이다 |
| 시세 프레임: feed → Caddy → 입구 | 프레임마다 Caddy 복사 한 번 | 그대로 | 0 |
| 시세 연결 인증: api `POST /v1/tickets` → 허브가 공개키 검증 | 프로세스 사이 왕복 **없음**(이미) | 그대로 | 0 |
| 운영 상태: api → feed `/internal/v1/health`(HTTP, 2초 타임아웃, 5초 캐시 — ops-api-2 설계) | 루프백 HTTP | `FeedStats` 메모리 읽기 | 요청 한 번이 수백 µs → 수십 ns. 사용자 경로는 아님 |
| api ↔ Postgres | 문장마다 docker-proxy 경유 왕복 | 프로세스 안 SQLite | SQLite 설계가 셈(추정 1~2ms/주문 의도) |
| gw → api `/internal/v1/audit`·키 주인, api → gw 모으기 | 루프백 HTTP | 없음(G4·G5) | 사용 0이라 체감 0 |
| api → 수집기 query 자식(`query.sock`) | Unix 소켓 | **그대로**(수집층 경계) | 0 |
| feed ← 수집 탭(`hub-tap-v1`) | Unix 소켓 | **그대로** | 0 |

읽는 법: **api와 시세 노드를 합쳐서 줄어드는 지연은 사용자 경로에 없다.** 사용자 경로에서 줄어드는 것은 Postgres 왕복(다른 설계가 이미 셈)뿐이다. Caddy 홉(실측 0.13ms)은 TLS를 집에서 끝내는 값으로 남는다. 직렬화도 같다. 두 프로세스는 지금도 뜨거운 경로에서 JSON이나 바이트를 주고받지 않는다.

### 3.2 메모리 — 중복 제거량

**지금(실측, 접속 0인 상태)**

| 프로세스 | RSS | 그 가운데 익명 | 최고치 |
|---|---|---|---|
| vally-server | 2,615MB | 2,549MB | 3,477MB |
| tikk-api | 1,987MB | 1,939MB | 3,699MB |
| feed-hub | 76MB | 67MB | 80MB |
| broker-gw | 14MB | 4MB | 21MB |
| caddy | 54MB | — | — |
| Postgres(컨테이너) | 33MB | — | — |
| dockerd + containerd + shim 2 + docker-proxy | 128MB | — | — |
| cloudflared | 32MB | — | — |
| **합계** | **약 4.94GB** | | |

**목표(추정)**

| 프로세스 | RSS |
|---|---|
| tikk-server | 약 2.05GB(= tikk-api 1,987 + feed-hub 76 − 공유분 10~20) |
| caddy | 54MB |
| dockerd + containerd + shim 1 | 약 110MB |
| cloudflared | 32MB |
| **합계** | **약 2.25GB** |

**줄어드는 약 2.69GB의 출처**

| 출처 | 양 | 성격 |
|---|---|---|
| vally-server 정지(단계 B) | 2,615MB | 실측. 그 안에 메모리 판 849MB의 두 번째 벌 |
| Postgres 컨테이너 + 그 shim·docker-proxy | 약 51MB | Postgres 33MB는 실측, 딸린 shim·docker-proxy 약 18MB는 추정 |
| broker-gw | 14MB | 실측 |
| feed를 api와 합침 | 10~20MB | **추정.** 런타임·할당기·종목 사전 한 벌. 사실상 0 |

- 서버 PC는 30.9GB 가운데 23.1GB가 여유(대부분 페이지 캐시)라 메모리가 모자란 상태는 아니다. 돌려받는 2.7GB는 수집 자료(공용 폴더 15GB, 재무 DB 24GB)의 페이지 캐시로 쓰인다.
- 확인하지 못한 것: tikk-api의 익명 1.94GB 가운데 메모리 판 849MB를 뺀 약 1.1GB의 내역(DuckDB 버퍼와 판 교체 뒤 할당기 잔류로 추정). 판을 다시 올릴 때 3.7GB까지 오르는 것이 `MemoryMax`를 정한다. M4에서 잰다.
- 실행 파일: tikk-api 112MB, feed-hub 60MB, broker-gw 61MB, vally-server 120MB → tikk-server 하나(추정 120MB 안팎). 서버 PC 배포의 링크 단계가 넷에서 하나로 준다.

### 3.3 합친 뒤 위험과 대책 비교

| # | 위험 | 대책 후보 | 고른 것 |
|---|---|---|---|
| R1 | **한 모듈의 메모리 폭주가 전체를 죽임.** reads가 판을 다시 올릴 때 3.7GB까지 오른다(실측) | (a) 유닛 `MemoryHigh`·`MemoryMax` (b) 모듈 안 상한(연결·줄·고리·동시 접속) (c) 프로세스 분리 | **a + b.** 첫 값 `MemoryHigh=5G`·`MemoryMax=6G`(M4로 확정). 지금은 모든 유닛이 상한 없음(`infinity`, 실측)이라 지금보다 나빠지지 않는다. c는 1.4 (나)의 조건이 찰 때 |
| R2 | **한 모듈의 패닉이 전체를 죽임** | (a) 되감기 + 작업 단위 격리 (b) 모듈 감독자가 feed만 되살림 (c) 프로세스 분리 | **a + b.** 되감기로 못 막는 것(C++ abort, 스택 넘침, OOM kill)은 지금도 tikk-api에 있는 위험이고 `RestartSec=2` + 소켓 인계로 공백을 줄인다. 방향별로 보면: reads·account가 죽으면 지금도 주문이 멈춘다(바뀌는 것은 공용 실시간이 2~3초 같이 끊기는 것). feed의 버그가 주문 장부를 멈추는 길은 새로 생기므로 b로 막고 M3으로 확인한다 |
| R3 | **런타임 굶김.** 스크리너·백테스트가 돌 때 허브의 100ms 묶음이 밀림 | (a) 한 런타임 + `spawn_blocking`(지금 계산 경로) (b) feed 전용 런타임 (c) b + 코어 고정(feed 스레드 몫을 남김) (d) 프로세스 분리 | **b.** 같은 PC라 OS 차원의 코어 경합은 지금(별 프로세스)과 같다. 합쳐서 새로 생기는 것은 런타임 작업 대기열 공유뿐이고 b가 그것을 없앤다. M2를 못 넘으면 c, 그래도 못 넘으면 d(합치지 않음) |
| R4 | **배포 때 실시간 연결 끊김** | (A) systemd 소켓 인계 + 종료 알림 흩뿌리기 + 장외 배포 (B) 두 세대 인계(새 프로세스가 뜬 뒤 옛 프로세스가 연결을 넘김) (C) feed 분리 | **A.** 지금도 `deploy/multiuser-install`이 `tikk-api`·`tikk-feed`·`tikk-gw`를 모두 다시 띄우므로 배포마다 시세 연결이 끊긴다. 합쳐서 나빠지지 않는다. A의 내용: ① 리스너를 소켓 유닛이 쥐어 재시작 동안 새 연결이 거절되지 않고 기다린다 ② 종료 때 `closing{server_shutdown}`(계약에 이미 있음)을 보내고 웹 워커는 이 사유면 물러서지 않고 0~2초 흩어져 다시 붙는다 ③ 배포는 장외(이미 규칙) ④ 웹만 바뀐 배포는 재시작 없음. B는 SQLite 쓰기 작업자가 하나여야 한다는 제약과 부딪혀(두 세대가 장부를 동시에 못 쥠) 복잡도가 크다. 하지 않는다. C는 1.4 (가)의 조건 ⑤ |
| R5 | **비밀값과 공개 WSS 파서가 한 주소 공간.** feed는 비밀값이 없었다 | (a) 받아들임 (b) 프로세스 분리 | **a.** Rust 메모리 안전에 기대고, 공개 입력 파서는 4KB JSON 메시지 하나뿐이다. reads의 C++(DuckDB)는 이미 비밀값과 같은 프로세스에 있다 |
| R6 | **재시작 공백이 길어짐** | — | 실측: tikk-api 정지 1.03초 + 시작~리슨 0.53초, feed-hub 시작~리슨 0.21초, 메모리 판은 리슨 2.4초 뒤 준비. 합쳐도 리슨까지는 api 값(약 1.6초)이 지배하고 소켓 인계로 거절 0 |
| R7 | **설정 실수 하나가 전부를 못 띄움** | `check-config`를 재시작 전에 | 1.3 |

### 3.4 측정과 통과선(제안)

부하는 정해진 건수·지연 주입으로만 건다. 무한 루프, `stress`, 같은 시험 여러 벌 동시 실행은 쓰지 않는다. 컴파일과 실행 제한은 `docs/development-builds.md`를 따른다. 실제 증권사는 부르지 않는다(합성 탭 소켓).

| 측정 | 방법 | 통과선(제안) |
|---|---|---|
| M1 시세 처리량 | `cargo run --release -p tikk-server --example measure`: `docs/feed-hub.md`와 같은 조건(종목 2,000·연결 5,000·연결당 구독 20)으로 ① 따로 뜬 feed-hub ② tikk-server 안 feed(다른 모듈은 한가함)를 같은 PC에서 | ②의 묶음 p50·p99 ≤ ①의 1.10배, 연결당 메모리 ≤ ①의 1.05배 |
| M2 굶김 | M1 ②를 돌리는 동안 reads에 정해진 일을 건다: 스크리너 실행 1 + 백테스트 동시 2 + 합성 메모리 판 다시 올리기 1회(크기 고정). account에는 SQLite 설계 M2의 주문 의도 50건/초 + 박동 67건/초 | 허브 묶음 간격의 밀림(실제 간격 − 100ms) p99 ≤ 10ms·최대 ≤ 50ms. 같은 동안 주문 의도 저장소 시간 p99 ≤ 10ms(SQLite 설계 통과선 그대로). **못 넘으면 R3의 c → d 순으로 물러선다** |
| M3 격리 | 시험 훅으로 ① 허브 작업 패닉 ② reads 요청 처리 패닉 ③ 탭 읽기 작업 패닉을 주입 | ①③: feed 모듈이 2초 안에 다시 뜨고 그동안 api 요청 성공률 100%. ②: 그 요청만 500, 시세 프레임 순번 빠짐 0 |
| M4 메모리 | 서버 PC, 장 마감 뒤, 임시 포트·DB 사본으로 tikk-server를 띄워 실제 스크리너 사본을 읽힘 | 정상 RSS ≤ (같은 날 tikk-api + feed-hub RSS) × 1.05. 판 교체 최고치 ≤ `MemoryHigh`. 이 값으로 상한 확정 |
| M5 재시작 공백 | M4 환경에서 연결 300개(합성 클라이언트)를 붙이고 SIGTERM → 재시작 | 새 연결 거절 0. 종료 신호부터 연결 300개가 모두 다시 구독될 때까지 p95 ≤ 3초. api 첫 성공 ≤ 1.5초 |
| M6 입구 | edge 리스너(8780) 직접과 account 직접(8790)을 같은 GET 200회로, 정적 `index.html` 200회. X3 전후로 Caddy 경유(터널 입구 8081)를 같은 GET 200회 | edge 직접 p50 ≤ account 직접 + 0.03ms. Caddy 경유 p50·p99가 X3 전 실측(직접 +0.13ms·+0.15~0.43ms)보다 느려지지 않음. 직접 입구에서 정적 자산이 압축되어 나감. CSP·헤더 바이트가 `headers.ts`와 같음. 호스트별 가드 표 전부 통과 |
| M7 상시 | 허브 묶음 밀림 히스토그램, 런타임별 바쁜 비율, RSS, 연결 수를 `FeedStats`와 `/internal/v1/health`·`/v1/ops/status`에 | 1.4 (가)의 조건 ②③을 `tikk-watch`(SQLite 설계 O2)가 알림으로 |
| M8 e2e | `feed-hub`·`realtime`·`direct-measure`·`public-mode` spec을 tikk-server 조립으로 | 기존 통과선 그대로 |

지금 운영에는 부하 자료가 없다(계정 2, 접속 0). 처리량 숫자는 모두 개발 PC 측정이고, 서버 PC 절대값은 M4·M5에서 처음 나온다.

## 4. 순서

### 4.1 끼워 넣는 자리

| # | 일 | 소속 | 앞 조건 | 되돌리기 |
|---|---|---|---|---|
| 0 | policy:1(ADR·용어·정책 문서) | 이 작업 | 사용자 확인 | 문서 revert |
| 1 | #1532 머지 → 전체 e2e → 통합 배포(F2·F3·G2·G3) | 기존 | — | `docs/direct-rollout.md` 8 |
| 1a | 클라우드 1단계: entry:1~3 머지 → 입구 전환(집 IP 직접 + 터널 예비, 클라우드 설계 C11) | cloud-architecture | 12-08 직결 전환, guard G1 배포 | 그 설계 4.1.1 |
| 2 | SQLite store S1~S3·guard·ops·web, 운영자 은퇴 ops-api·ops-web-1·infra | 기존 | 1 | 각 설계 |
| 3 | **seam:1~3, compose:1~3, edge:1~2, deploy:1~2** — 코드만 착지. 새 실행 파일이 빌드되고 Caddyfile에 얇은 처리 묶음이 더해질 뿐 서버 PC의 유닛·env·입구는 그대로 | 이 작업 | store:3·guard:2·ops-api:4가 통합된 뒤(4.3의 1). edge:1·deploy:2는 cloud-architecture entry:2 통합 뒤(4.3의 9) | PR revert. 운영 영향 0 |
| 4 | P2(PG → SQLite) → 5거래일 → S4 / G4(#1532 배포 뒤 10거래일) / 단계 A | 기존 | 각 설계 | 각 설계 |
| 5 | **X1 측정**(M4·M5, 장 마감 뒤, 임시 포트·DB 사본) | 이 작업 | 3, 승인 | 임시 프로세스 종료·임시 파일 삭제 |
| 6 | **X2 전환 1 — 유닛 교체.** `tikk-api`·`tikk-feed` 정지 → `tikk-server`(+소켓 유닛) 시작. 포트(8790·8792)·Caddy·터널·DB 파일 그대로 | 이 작업 | X1 통과, S4 착지(P2 관찰 끝), G4 끝, 그날 다른 전환 없음, 장 마감 뒤, 승인 | `tikk-server` 끄고 `tikk-api`·`tikk-feed` 켬(옛 실행 파일·env 사본 그대로). 자료 이전이 없어 시한 없음 |
| 7 | 3거래일 관찰(M7 지표, 재시작 0, 묶음 밀림) | 이 작업 | X2 | — |
| 8 | **X3 전환 2 — Caddy 처리 묶음을 얇게.** 고르는 값을 얇은 묶음으로 쓰고 `caddy validate` → 관리 소켓 재적재(연결을 끊지 않는다) → `serving-cutover check`. `rt.`는 전후 모두 8792라 바뀌는 것은 `tikk.`·`vault.`(8790·정적 파일 → 8780)와 `gw.` 삭제다. 하루에 끝난다 | 이 작업 | 7 통과, G4 끝, 1a 끝, 장 마감 뒤, 승인 | 값을 옛 묶음으로 되돌려 재적재(옛 묶음은 deploy:3까지 Caddyfile에 남는다) |
| 9 | 단계 B(vally-server 정지) | 기존 | 기존 조건. X2·X3과 같은 날 금지 | 기존 |
| 10 | **X4 정리.** seam:4·deploy:3 착지(Caddyfile에서 옛 처리 묶음 삭제 → 재적재), 배포 설정에서 `multiuser-build`·`multiuser-install` 단계를 `serving-build`·`serving-install`로. Caddy 컨테이너와 docker는 그대로 둔다 | 이 작업 | X3 뒤 5거래일 | PR revert + 재적재 |
| — | G5(게이트웨이 코드 삭제) | 별도 작업(기존 결정) | G4. seam 트랙과 동시에 열지 않음(`crates/api/src/app.rs`) | — |

규칙: **서버 PC 전환은 하루에 하나.** P2, G4, 단계 A, 단계 B, X2, X3, 클라우드 설계의 C4(HDD)·C11(입구 전환)을 같은 날 하지 않는다. 문제가 났을 때 어느 전환인지 가르기 위해서다(`docs/direct-rollout.md`와 운영자 은퇴 설계가 쓰는 규칙과 같다). 전환은 모두 장 마감 뒤, 키움 정기 단절 시간 밖에서 한다.

### 4.2 X2가 왜 안전한가

- account·reads·feed의 코드는 같은 라이브러리다. 바뀌는 것은 진입점과 런타임 배치뿐이다.
- 포트·호스트·env 이름·DB 파일·웹 폴더·Caddy·터널이 모두 그대로다. 웹 번들을 다시 깔지 않는다.
- 되돌리기에 자료 이전이 없다. 옛 유닛 둘을 켜면 끝이다.
- 그래서 X2의 위험은 3.3의 R1~R4뿐이고 X1(M4·M5)과 개발 PC의 M1~M3이 미리 본다.

### 4.3 기존 트랙을 고치거나 합쳐야 하는 것

| # | 대상 | 고칠 것 | 필수/권장 |
|---|---|---|---|
| 1 | public-open-sqlite **store S4** | seam:1이 `crates/api/src/main.rs`의 조립을 `crates/api/src/serve.rs`로 옮긴다. S4(PgStore·MemoryStore 삭제)의 touch-set에 `crates/api/src/serve.rs`를 더한다. seam 트랙은 store:3·guard:2 통합 뒤에 시작해 S1~S3과는 안 겹친다 | 필수 |
| 2 | public-open-sqlite **ops O1·O2** | O1이 `deploy/multiuser/tikk-api.service`에 넣는 `StateDirectory`·`RestartSec=2`·Litestream 설정을 deploy:1이 `tikk-server.service`에 같은 값으로 옮겨 적는다. O2의 `tikk-watch`는 감시할 유닛 이름을 설정값으로 받게 한다(`tikk-api`·`tikk-feed`·`tikk-gw`를 코드에 박지 않음) | 권장(O2 착수 전 전달) |
| 3 | 운영자 은퇴 **ops-api-2** | `/v1/ops/status`가 허브 통계를 얻는 곳을 한 함수 뒤에 둔다(HTTP 구현 하나). seam:2가 메모리 읽기 구현을 더한다. 이미 구현됐다면 seam:2가 바꾼다 | 권장 |
| 4 | 운영자 은퇴 **infra-3** | `deploy/operator-retire check --stage b`의 B4가 "`tikk-api` env의 경로들"을 읽는다. 유닛·env 파일 이름을 인자로 받게 한다. 단계 B가 X2 뒤에 오면 `tikk-server`의 env를 읽어야 한다 | 필수(순서에 따라) |
| 5 | #1532 **배포 문서** | `docs/direct-rollout.md`·`docs/broker-gw.md`의 G4 절차가 `TIKK_SERVICES="tikk-api.service tikk-feed.service"`를 쓴다. G4를 X2보다 먼저 하면 그대로 맞다(4.1 순서). deploy:3이 문서를 새 이름으로 고친다 | 순서로 해결 |
| 6 | **ADR 번호** | #1532의 ADR 0083(주문 장부)과 op-policy의 ADR 0083(운영자 정문)이 같은 번호다. op-policy가 착지할 때 0084로 올려야 하고, 이 작업의 ADR은 0085(가칭)다 | 필수(번호만) |
| 7 | public-open-sqlite **동시 접속 상한** | 설계 B-2가 "동시 접속 첫 상한 300, 넘으면 허브가 새 연결을 거절"을 정했지만 트랙 표의 어느 step에도 구현이 없다. **seam:2가 맡는다**(`AccountGate`의 전역 상한). 합친 프로세스에서는 노드 수와 무관하게 정확하다 | 합침 |
| 8 | 운영자 은퇴·SQLite의 **`crates/api/src/{app,settings,main}.rs` 겹침** | 두 기존 작업(ops-api 트랙과 store·guard 트랙)이 서로 같은 파일을 쥔다. 이 작업이 만든 겹침은 아니지만 seam 트랙의 시작 조건이 두 쪽 모두에 걸려 있어 적어 둔다 | 참고 |
| 9 | cloud-architecture **entry:2** | `deploy/multiuser/Caddyfile`과 `web/src/vault/headers.test.ts`를 entry:2가 먼저 고친다(두 입구, 호스트별 처리를 snippet으로, 시험은 snippet 이름으로 읽음). 이 작업의 edge:1·deploy:2는 그 통합 뒤에 지시한다. deploy:2는 entry:2가 만든 처리 snippet을 고치지 않고 얇은 묶음을 더한다. 고르는 한 줄 파일의 자리가 Caddy 컨테이너 실행 정의(`deploy/entry/**`, entry 트랙)를 바꿔야 하면 touch-set을 넓히지 않고 보고한다 | 필수(순서) |
| 10 | cloud-architecture **policy:1·2** | ADR 0059·0060은 이 작업 policy:1 → 클라우드 policy:1(사실 정정 줄) → policy:2(입구 개정) 순서로 고친다. 이 작업의 0059 개정 줄은 입구 구조를 다시 적지 않고 "입구 Caddy 뒤가 서빙 프로세스 하나"만 적는다 | 필수(순서) |
| 11 | cloud-architecture **host:1**, **warm:3** | host:1은 이 작업 deploy:1 뒤(유닛 이름). warm:3이 `Cargo.lock`을 고칠 때는 열려 있는 compose step 통합 뒤(잠금 파일은 다시 만든다) | 참고 |

## 5. 트랙 표와 결정 필요 질문

### 5.1 PR 목록(13개)

| ID | 내용 |
|---|---|
| policy-1 | ADR 0085(가칭) "서빙은 프로세스 하나이고 평면은 모듈 경계로 남는다". 개정 줄: ADR 0060(세 평면이 "서로 다른 프로세스"라는 문장), ADR 0059("입구 Caddy 뒤가 서빙 프로세스 하나이고, Caddy는 TLS와 입구만 맡는다". 입구가 터널인지 집 IP 직접인지는 적지 않는다. 그것은 클라우드 policy:1·2가 적는다). `GLOSSARY.md`(서빙 프로세스, 모듈 포트, edge), `docs/POLICIES.md` |
| seam-1 | `api::serve::run`·`feed_hub::node::run` 추출, 두 실행 파일을 얇은 진입점으로. feed-hub의 `/internal/v1/health`를 공개 라우터에서 분리. 동작 변화 없음 |
| seam-2 | 계약 `serving.rs`(`FeedStats`·`AccountGate`), 허브의 계정 끊기·전역 동시 접속 상한(`FeedCloseReason`에 사유 추가), api의 로그아웃·탈퇴 때 알림, 운영 상태가 `FeedStats`를 읽음 |
| seam-3 | 종료 알림 흩뿌리기: 허브가 종료 때 `closing{server_shutdown}`을 보내고 웹 연결 워커가 그 사유면 0~2초 흩어져 즉시 다시 붙음. e2e |
| seam-4 | 정리(코드): `tikk-api` 실행 파일 삭제(`crates/api/src/main.rs`, `[[bin]]`) |
| compose-1 | `crates/tikk-server` 뼈대: 런타임 둘, 모듈 감독자, 종료 순서, env 하나에서 모듈 설정 읽기, `TIKK_SERVER_FEED`, `check-config`, `edge` 모듈 자리(빈 등록 한 줄) |
| compose-2 | systemd 소켓 인계(`LISTEN_FDS`)와 준비 알림, 블로킹 스레드 상한, 상태 지표(M7) |
| compose-3 | 측정 예제(M1~M3)와 결정적 시험(패닉 주입, 지연 주입), "feed 끈 tikk-server + 따로 뜬 feed-hub" 이음매 시험 |
| edge-1 | 호스트 가르기(닫힌 목록), 경로 가드, 정적 파일, 응답 헤더·CSP 단일 출처, 공개(8780)/내부(8790) 리스너 분리, Caddy가 넘긴 클라이언트 IP 헤더 읽기, 가드 표 시험. `headers.test.ts`: Rust edge 출력과의 바이트 대조를 더하고, Caddyfile 대조는 "Caddyfile에 남아 있는 CSP 값은 모두 `headers.ts`가 만든 값"으로 바꾸며(옛 묶음이 지워져도 깨지지 않는다), `deploy/multiuser-install` 원문 대조는 뺀다. HSTS와 압축은 하지 않는다(Caddy) |
| edge-2 | 웹 폴더 원자 교체와 재시작 없는 다시 읽기, `/assets/*` 캐시 헤더(`immutable`) |
| deploy-1 | `tikk-server.service`·`.socket`, `server.env.example`, `deploy/serving-build`, `deploy/serving-install`(X2용: Caddy 그대로), 설치 시험, `docs/serving.md`. edge-1이 `headers.test.ts`에서 빼는 `multiuser-install`의 snippet 이름 확인은 `scripts/test-multiuser-install.py`로 옮긴다 |
| deploy-2 | X3용: `deploy/multiuser/Caddyfile`에 얇은 처리 묶음(`rt.` → 8792, 그 밖 → 8780)을 더하고 두 입구가 고르는 곳을 한 군데로(기본은 옛 묶음, 2.3). `deploy/serving-install`의 X3 경로(값 쓰기 → `caddy validate` → 관리 소켓 재적재 → 확인, 실패하면 되돌려 재적재. 8780이 가드 표를 통과하지 못하면 거절). `deploy/serving-cutover`(check: X2·X3 판정, 읽기 전용, 두 입구 모두). X3 뒤의 웹 배포는 Caddy를 건드리지 않는다. 기대 ingress 문서는 없다 |
| deploy-3 | 정리(배포): Caddyfile에서 옛 처리 묶음·`vault-csp-*` snippet·`vault-csp.caddy` import 삭제(파일과 컨테이너는 유지), `tikk-api.service`·`tikk-feed@.service`(선택 유닛으로 남길 것만 남김)·`multiuser-build`·`multiuser-install` 삭제·개정, `docs/multiuser-deploy.md`·`docs/direct-rollout.md`·`docs/feed-hub.md` 개정 |

### 5.2 DAG

```
(#1532 머지·배포) ─ (다른 작업의 store:3 · guard:2 · ops-api:4 통합)
        │
policy-1 (지금 가능)

seam-1 ─▶ seam-2 ─▶ seam-3
              │
              └▶ compose-1 ─▶ compose-2 ─▶ compose-3
                     │            │
                     │            └▶ deploy-1 ─▶ deploy-2 ─▶ seam-4 ─▶ deploy-3
                     └▶ edge-1 ─▶ edge-2 ──────────┘

다른 작업: cloud-architecture entry:2 ─▶ edge-1, deploy-2   (Caddyfile · headers.test.ts)
           policy-1 ─▶ cloud-architecture policy:1 ─▶ policy:2   (ADR 0059 · 0060)

운영: (클라우드 1단계 입구 전환) … deploy-1 ─▶ X1 ─▶ X2 ─▶ 3거래일 ─▶ (deploy-2) X3 ─▶ 5거래일 ─▶ X4(seam-4 · deploy-3)
```

### 5.3 트랙 표

| 트랙 | PR → step 순서 | 앞 step 의존 | touch-set(파일·glob) | 순차/병렬 |
|---|---|---|---|---|
| policy | 1 `serving-adr` | 없음. cloud-architecture policy:1이 이 step 뒤를 기다린다 | `docs/adr/0085-*`, `docs/adr/0060-*`, `docs/adr/0059-*`, `docs/POLICIES.md`, `GLOSSARY.md`[hot] | 단일, 병렬 |
| seam | 1 `serve-entrypoints` → 2 `serving-ports` → 3 `shutdown-spread` → 4 `drop-tikk-api-bin` | 차례로. 1은 다른 작업의 store:3·guard:2·ops-api:4 뒤. 4는 deploy:2 뒤(운영으로는 X3 + 5거래일) | `crates/api/src/main.rs`, `crates/api/src/serve.rs`, `crates/api/src/lib.rs`, `crates/api/src/app.rs`, `crates/api/src/ops/**`, `crates/api/Cargo.toml`, `crates/api/tests/serving_gate.rs`, `crates/feed-hub/**`, `crates/contract/src/serving.rs`, `crates/contract/src/lib.rs`, `crates/contract/src/feed/**`, `crates/contract/tests/feed_fixture.rs`, `web/src/api/generated/contract/Feed*.ts`, `web/src/feed/**`, `web/e2e/feed-hub.spec.ts`, `web/e2e/fixtures/feed-hub.ts` | 순차 |
| compose | 1 `tikk-server-skeleton` → 2 `socket-handover` → 3 `serving-measure` | 차례로. 1은 seam:2 뒤 | `crates/tikk-server/Cargo.toml`, `crates/tikk-server/src/main.rs`, `crates/tikk-server/src/lib.rs`, `crates/tikk-server/src/compose/**`, `crates/tikk-server/examples/**`, `crates/tikk-server/tests/compose_*.rs`, `Cargo.toml`, `Cargo.lock`, `docs/development-builds.md` | 순차 |
| edge | 1 `edge-routing` → 2 `web-swap` | 차례로. 1은 compose:1 뒤이고 cloud-architecture entry:2 통합 뒤 | `crates/tikk-server/src/edge/**`, `crates/tikk-server/tests/edge_*.rs`, `web/src/vault/headers.ts`, `web/src/vault/headers.test.ts` | 순차, compose와 병렬 |
| deploy | 1 `serving-units` → 2 `serving-cutover` → 3 `retire-old-serving` | 차례로. 1은 compose:2 뒤, 2는 edge:2 뒤이고 cloud-architecture entry:2 통합 뒤, 3은 seam:4 뒤 | `deploy/multiuser/tikk-server.service`, `deploy/multiuser/tikk-server.socket`, `deploy/multiuser/server.env.example`, `deploy/serving-build`, `deploy/serving-install`, `deploy/serving-cutover`, `scripts/test-serving-install.py`, `docs/serving.md`, `deploy/multiuser/Caddyfile`, `deploy/multiuser/tikk-api.service`, `deploy/multiuser/tikk-feed@.service`, `deploy/multiuser/api.env.example`, `deploy/multiuser/feed.env.example`, `deploy/multiuser-build`, `deploy/multiuser-install`, `scripts/test-multiuser-install.py`, `docs/multiuser-deploy.md`, `docs/direct-rollout.md`, `docs/feed-hub.md`, `docs/multiuser-ops-checklist.md` | 순차, 다른 트랙과 병렬 |

- **트랙 사이 touch-set은 겹치지 않는다.**
  - `crates/tikk-server`는 파일로 나눴다. compose는 `main.rs`·`lib.rs`·`compose/**`·`examples/**`·`tests/compose_*`, edge는 `edge/**`·`tests/edge_*`. compose:1이 `lib.rs`에 `edge` 모듈 등록 한 줄과 필요한 의존을 미리 넣어 edge가 `lib.rs`·`Cargo.toml`을 건드리지 않는다(이음매).
  - `crates/api`와 `crates/feed-hub`·`crates/contract`는 seam만 쥔다. compose·edge는 그 크레이트의 공개 함수만 부른다.
  - `deploy/**`·`docs/**`(ADR·용어 제외)는 deploy만, ADR·용어·정책은 policy만 쥔다.
  - `[hot]`(`policy.toml`): `GLOSSARY.md` 하나를 policy가 쥔다. `crates/server/src/{api,http,app,lib}.rs`와 웹 hot 파일은 어느 트랙도 건드리지 않는다. edge는 `server::http::static_file`을 고치지 않고 같은 모양을 새로 쓴다.
- **다른 작업과 겹치는 것**
  - `direct-feed-policy-opus`(#1532): 거의 모든 트랙의 바탕이다. 머지 뒤에 시작한다(`--land-after`).
  - `public-open-sqlite`: seam이 `crates/api/src/{main,app}.rs`·`Cargo.toml`에서 store·guard와, deploy:3이 `deploy/multiuser/tikk-api.service`·`deploy/multiuser-install`·`docs/multiuser-deploy.md`에서 ops와 겹친다. bolt의 `--land-after`는 작업 단위라 step 단위 순서를 선언할 수 없다. 그래서 겹침을 수용으로 선언하고 **오케스트레이터가 seam:1을 store:3·guard:2 통합 뒤에, deploy:3을 ops:2 통합 뒤에 지시한다.** 남는 실제 겹침은 4.3의 1번(S4가 `serve.rs`를 고침) 하나다.
  - `operator-parity-fable`: seam이 `crates/api/src/{main,app}.rs`·`crates/api/src/ops/**`·`crates/feed-hub/src/main.rs`에서 ops-api와 겹친다. seam:1을 ops-api:4 통합 뒤에 지시한다. compose가 `Cargo.toml`·`Cargo.lock`에서 userdata-3(새 크레이트)과 겹친다. 작업공간 멤버 한 줄씩이라 수용한다.
  - `cloud-architecture`: entry 트랙이 `deploy/multiuser/Caddyfile`(이 작업 deploy)과 `web/src/vault/headers.test.ts`(이 작업 edge)를, policy 트랙이 `docs/adr/0059-*`·`0060-*`(이 작업 policy)를, warm 트랙이 `Cargo.lock`(이 작업 compose)을 쥔다. 겹침을 수용으로 선언하고 오케스트레이터가 4.3의 9~11 순서로 지시한다. 그쪽 원장에는 같은 내용의 수용 선언이 이미 있다.
  - G5(별도 작업): `crates/api/**`가 seam과 겹친다. seam:3 통합 뒤에 지시하고 동시에 열지 않는다.
  - `kis-*` 홀딩 브랜치는 건드리지 않는다.
- touch-set의 새 파일 이름(`serve.rs`, `serving.rs`, `compose/**`, `edge/**`, `serving-*`)은 설계상 이름이다. 구현자가 바꾸면 선언을 고친다.

### 5.4 오케스트레이터가 실행할 선언

**원장 선언(12-07)과 달라지는 점**

| 항목 | 원장에 선언된 것 | 개정 |
|---|---|---|
| 트랙과 step 수 | policy 1, seam 4, compose 3, edge 2, deploy 3 | **같다** |
| 트랙별 touch-set | 5.3과 같음 | **같다.** `deploy/multiuser/Caddyfile`은 deploy에 그대로 있다(지우지 않고 고친다). `web/src/vault/headers.test.ts`도 edge에 그대로 있다 |
| 트랙 사이 의존(`--track-after`) | 6줄 | **같다** |
| `--land-after` | `direct-feed-policy-opus` | **같다** |
| 겹침 수용 | public-open-sqlite, operator-parity-fable, kis-secondary-feed-opus, market-data-direction-fable, sector-rotation, multi-broker-opus | **`cloud-architecture` 한 줄을 더한다.** 나머지는 그대로 |
| step 내용 | edge:1 "대조 대상 전환", deploy:2 "Caddy 없는 설치 경로·기대 ingress 문서", deploy:3 "Caddyfile 삭제", policy:1 "0059: Caddy 없이 터널 → 서빙" | 5.1의 edge-1·deploy-2·deploy-3·policy-1 |
| 지시 순서 | — | edge:1·deploy:2는 cloud-architecture entry:2 통합 뒤. policy:1은 cloud-architecture policy:1보다 먼저 |
| 운영 | X3: 사용자 대시보드 ingress, 이틀. X4: Caddy 컨테이너 정지·삭제, docker 비활성 | X3: 오케스트레이터가 Caddy 재적재, 하루. X4: Caddy·docker 유지 |

원장에 더할 것은 아래 한 줄이다(`--accept-overlap`은 기존 선언에 더해진다).

```
python3 /home/dev/.gemini/antigravity-cli/skills/bolt/bolt.py plan --task serving-consolidation \
  --accept-overlap 'cloud-architecture=Caddyfile·headers.test.ts는 entry:2가 먼저 고치고 edge:1·deploy:2가 그 뒤. ADR 0059·0060은 policy:1이 먼저, 클라우드 policy:1·2가 그 뒤. Cargo.lock은 warm:3을 열린 compose step 통합 뒤에 지시'
```

선언 전체(처음부터 다시 선언할 때 쓴다. `--track`은 트랙 선언을 통째로 바꾸고 `--track-after`는 쌓이므로, 원장에 이미 있는 지금은 위 한 줄만 실행한다)

```
python3 /home/dev/.gemini/antigravity-cli/skills/bolt/bolt.py plan --task serving-consolidation \
  --land-after direct-feed-policy-opus \
  --track policy:1 --track seam:4 --track compose:3 --track edge:2 --track deploy:3 \
  --track-touch 'policy=docs/adr/0085-*' --track-touch 'policy=docs/adr/0060-*' --track-touch 'policy=docs/adr/0059-*' \
  --track-touch policy=docs/POLICIES.md --track-touch policy=GLOSSARY.md \
  --track-touch seam=crates/api/src/main.rs --track-touch seam=crates/api/src/serve.rs \
  --track-touch seam=crates/api/src/lib.rs --track-touch seam=crates/api/src/app.rs \
  --track-touch 'seam=crates/api/src/ops/**' --track-touch seam=crates/api/Cargo.toml \
  --track-touch seam=crates/api/tests/serving_gate.rs --track-touch 'seam=crates/feed-hub/**' \
  --track-touch seam=crates/contract/src/serving.rs --track-touch seam=crates/contract/src/lib.rs \
  --track-touch 'seam=crates/contract/src/feed/**' --track-touch seam=crates/contract/tests/feed_fixture.rs \
  --track-touch 'seam=web/src/api/generated/contract/Feed*.ts' --track-touch 'seam=web/src/feed/**' \
  --track-touch seam=web/e2e/feed-hub.spec.ts --track-touch seam=web/e2e/fixtures/feed-hub.ts \
  --track-touch compose=crates/tikk-server/Cargo.toml --track-touch compose=crates/tikk-server/src/main.rs \
  --track-touch compose=crates/tikk-server/src/lib.rs --track-touch 'compose=crates/tikk-server/src/compose/**' \
  --track-touch 'compose=crates/tikk-server/examples/**' --track-touch 'compose=crates/tikk-server/tests/compose_*.rs' \
  --track-touch compose=Cargo.toml --track-touch compose=Cargo.lock --track-touch compose=docs/development-builds.md \
  --track-touch 'edge=crates/tikk-server/src/edge/**' --track-touch 'edge=crates/tikk-server/tests/edge_*.rs' \
  --track-touch edge=web/src/vault/headers.ts --track-touch edge=web/src/vault/headers.test.ts \
  --track-touch deploy=deploy/multiuser/tikk-server.service --track-touch deploy=deploy/multiuser/tikk-server.socket \
  --track-touch deploy=deploy/multiuser/server.env.example --track-touch deploy=deploy/serving-build \
  --track-touch deploy=deploy/serving-install --track-touch deploy=deploy/serving-cutover \
  --track-touch deploy=scripts/test-serving-install.py --track-touch deploy=docs/serving.md \
  --track-touch deploy=deploy/multiuser/Caddyfile --track-touch deploy=deploy/multiuser/tikk-api.service \
  --track-touch 'deploy=deploy/multiuser/tikk-feed@.service' --track-touch deploy=deploy/multiuser/api.env.example \
  --track-touch deploy=deploy/multiuser/feed.env.example --track-touch deploy=deploy/multiuser-build \
  --track-touch deploy=deploy/multiuser-install --track-touch deploy=scripts/test-multiuser-install.py \
  --track-touch deploy=docs/multiuser-deploy.md --track-touch deploy=docs/direct-rollout.md \
  --track-touch deploy=docs/feed-hub.md --track-touch deploy=docs/multiuser-ops-checklist.md \
  --track-after compose:1=seam:2 --track-after edge:1=compose:1 \
  --track-after deploy:1=compose:2 --track-after deploy:2=edge:2 \
  --track-after seam:4=deploy:2 --track-after deploy:3=seam:4 \
  --accept-overlap 'public-open-sqlite=seam:1은 store:3·guard:2 통합 뒤, deploy:3은 ops:2 통합 뒤에 지시. 남는 겹침은 S4가 serve.rs를 고치는 한 곳' \
  --accept-overlap 'operator-parity-fable=seam:1은 ops-api:4 통합 뒤에 지시. Cargo.toml·Cargo.lock은 작업공간 멤버 한 줄' \
  --accept-overlap 'cloud-architecture=Caddyfile·headers.test.ts는 entry:2가 먼저 고치고 edge:1·deploy:2가 그 뒤. ADR 0059·0060은 policy:1이 먼저, 클라우드 policy:1·2가 그 뒤. Cargo.lock은 warm:3을 열린 compose step 통합 뒤에 지시'
```

원장에는 위 셋 말고도 오케스트레이터가 선언한 수용 넷(kis-secondary-feed-opus, market-data-direction-fable, sector-rotation, multi-broker-opus)이 있다. 다시 선언할 때는 그 넷도 함께 준다.

작업 ID는 원장 이름으로 맞춘다(#1532는 `direct-feed-policy-opus`, 운영자 은퇴는 `operator-parity-fable`).

### 5.5 코드가 아닌 운영 작업(사용자 승인)

| 순서 | 일 | 누가 | 앞 조건 |
|---|---|---|---|
| X1 | 서버 PC 측정 M4·M5(장 마감 뒤, 임시 포트·DB 사본, 운영 유닛 무변경) | 오케스트레이터, 승인 뒤 | compose:3, deploy:1 |
| X2 | 유닛 교체(`tikk-api`·`tikk-feed` → `tikk-server`) | 오케스트레이터, **실행 전 사용자 확인** | 4.1의 6 |
| X3 | Caddy 처리 묶음을 얇은 쪽으로 바꾸고 관리 소켓 재적재, `serving-cutover check` | 오케스트레이터, 승인 뒤. 사용자가 할 일은 없다 | 4.1의 8 |
| X4 | 정리: 배포 설정 단계 교체, deploy:3 뒤 Caddy 재적재(옛 묶음 삭제 반영). Caddy 컨테이너와 docker는 유지 | 오케스트레이터, 승인 뒤 | 4.1의 10 |

### 5.6 결정 필요 질문

Q1~Q11은 모두 권장안으로 닫혔다(맨 위 결정 기록). 아래는 그때의 질문과 대안 기록이다. Q2·Q7·Q8은 클라우드 설계 Q20=A로 개정됐고, 이번 개정으로 새로 묻는 것은 없다.

- **[Q1] 시세 노드를 서빙 프로세스에 넣는다(전용 런타임·전용 리스너·모듈 감독).** 권장: 넣는다. 성능 이득은 없지만(3.1·3.2) 접속 제어가 정확해지고 유닛·env·배포가 하나가 되며, 통과선 M1~M3을 못 넘으면 넣지 않는다. 대안: 서빙을 둘로 둔다(`tikk-server` = api + 읽기, `tikk-feed`는 지금처럼 따로). 이 경우 배포 때 실시간이 안 끊기고 위험 R2·R3이 없지만 `AccountGate`를 내부 HTTP로 만들어야 하고 유닛이 둘이다.
- **[Q2] (12-07 개정: 얇은 앞단으로 남긴다)** 1판의 질문: Caddy를 없애고 edge 모듈이 대신한다. 권장: 없앤다, 마지막 전환(X3)으로. 대안: Caddy 유지(이 작업에서 edge 트랙과 deploy:2가 빠져 10 PR이 되고, 홉 0.13ms와 docker가 남는다).
- **[Q3] 무중단 재시작의 수준.** 권장: A(소켓 인계 + 종료 알림 흩뿌리기 + 장외 배포 + 웹만 바뀌면 재시작 없음). 두 세대 인계(B)는 하지 않는다. 장중 api 배포가 필요해지면 feed를 뗀다(1.4).
- **[Q4] 코드 착수 시점.** 권장: store:3·guard:2·ops-api:4가 통합되면 바로 시작해 P2·G4 관찰 기간과 나란히 간다(겹침 수용 선언). 대안: public-open-sqlite와 operator-parity-fable이 모두 끝난 뒤 시작(겹침 0, 약 1~2주 늦음).
- **[Q5] 전환 간격.** 권장: X2는 S4 착지와 G4 뒤, X3은 X2 뒤 3거래일, 정리는 X3 뒤 5거래일. 서버 PC 전환은 하루에 하나.
- **[Q6] 서버 PC 운영 변경의 승인 묶음.** 권장: X1(측정) / X2 / X3 / X4 네 묶음으로 미리 승인받고, X2만 실행 직전 한 번 더 확인한다(운영자 은퇴 Q6과 같은 방식).
- **[Q7] (12-07 개정: 필요 없다)** 1판의 질문: 터널 ingress를 누가 바꾸나. 지금 터널은 토큰으로 도는 원격 관리형이라 ingress가 Cloudflare 대시보드에 있다. 권장: X3 때 사용자가 대시보드에서 3줄을 바꾸고(값은 `docs/serving.md`에 적음) 저장소에는 기대 ingress와 확인 스크립트만 둔다. 대안: 터널을 로컬 설정 파일 방식으로 바꿔 ingress를 저장소에 둔다(터널 자격 파일을 서버 PC에 새로 둬야 함).
- **[Q8] (12-07 개정: 유지한다)** 1판의 질문: docker 데몬을 끌까. Caddy와 Postgres 컨테이너가 사라지면 서버 PC에서 docker를 쓰는 것이 없다(실측 컨테이너 2개). 권장: Postgres 컨테이너 삭제(P2 + 30일) 뒤 `docker.service`를 비활성한다. 다른 용도로 쓸 계획이 있으면 둔다.
- **[Q9] 실행 파일 정리.** 권장: `tikk-api` 실행 파일은 지우고(`TIKK_SERVER_FEED=off`인 tikk-server와 같다) `feed-hub` 실행 파일은 이음매로 남긴다.
- **[Q10] 메모리 상한 첫 값.** 권장: `MemoryHigh=5G`·`MemoryMax=6G`, X1의 M4로 확정. 판 교체 최고치(실측 3.7GB)에 여유를 둔 값이다.
- **[Q11] G5(게이트웨이 코드 삭제)를 이 작업에 넣을까.** 권장: 기존 결정대로 별도 작업으로 두고 seam:3 통합 뒤에 지시한다. Caddyfile의 `gw.` 블록은 옛 처리 묶음에만 있어 deploy:3이 그 묶음을 지울 때 함께 빠진다. G5가 먼저 오면 G5가 지운다.

### 5.7 참고만 할 미정 사항

- **서버 PC의 실제 유닛은 저장소 유닛과 다르다.** 저장소의 `deploy/multiuser/*.service`는 시스템 유닛(`DynamicUser`, 샌드박스 지시어, `/etc/tikk`·`/opt/tikk`)인데 서버 PC는 사용자 유닛(샌드박스 없음, checkout의 `target/release`를 직접 실행, 유닛 이름도 `tikk-feed.service`)이다. deploy:1은 **지금 서버 PC와 같은 사용자 유닛**으로 쓰고 샌드박스 적용은 다루지 않는다. 저장소 유닛을 실제에 맞추는 일은 별도다.
- tikk-api 익명 메모리 가운데 약 1.1GB의 내역을 확인하지 못했다(3.2). M4에서 잰다.
- 시세 프레임이 Caddy를 거치는 비용은 재지 않았다(접속 0). Caddy가 남으므로 이 비용도 남는다. X2 뒤 M7 지표로 본다.
- 직접 입구에서 Caddy가 정적 자산을 요청마다 압축한다. 웹 번들이 8.6MB라 첫 방문의 CPU가 Caddy에 실린다. edge가 웹 폴더를 읽을 때 미리 압축한 벌을 메모리에 두면(Caddy는 이미 압축된 응답을 다시 압축하지 않는다) 이 비용이 0이 된다. M6에서 정적 자산 응답 시간을 재고, 값이 크면 edge-2에 넣는다.
- X3 뒤 Caddy 컨테이너는 웹 폴더와 금고 설정 폴더를 볼 필요가 없다. 묶음을 빼려면 컨테이너를 다시 만들어야 해서(연결이 끊긴다) 서두르지 않는다. 실행 정의는 cloud-architecture entry 트랙의 `deploy/entry/**`라 그쪽에서 다음 재생성 때 뺀다.
- HSTS를 Caddy에 남겼다. Q20의 문구는 "헤더는 edge"지만 클라우드 설계 부록 A.1이 "HSTS는 Caddy가 붙인다"고 적었고, TLS를 끝내는 곳이 붙여야 `rt.`까지 한 번에 덮는다. edge는 HSTS를 붙이지 않는다.
- 서버 PC의 Caddyfile은 저장소의 `deploy/multiuser/Caddyfile`과 다르다(`admin off`, `:8081` 평문). #1532 배포 절차가 바꾸게 돼 있다. 클라우드 1단계(entry:2·C11) 뒤에는 서버 PC 파일이 저장소 파일과 같다.
- `tikk-api`의 모으기 예약 실행이 지금 켜져 있다(2.1). #1532 배포 절차 4에서 꺼진다.
- 운영자 은퇴 설계가 "주인을 확인하지 못했다"고 적은 `*:8081` 리스너는 Caddy다(터널 로그의 대상이 `http://127.0.0.1:8081`이고 컨테이너가 host 네트워크다). 단계 B 점검 B4의 미확인 항목이 풀린다.
- 수집층의 메모리(`vally-collector` cgroup 6.1GB, query 자식 RSS 914MB, `vally-financials` 2.0GB)는 이 설계의 범위 밖이다.

## 6. 클라우드로 옮길 때 깨지지 않을 이음매

이 설계는 서버 PC 기준 통합안이다. 클라우드 이전 자체는 별도 작업(`cloud-architecture`)이 정한다. 여기서는 그 작업이 어떤 배치를 고르든 이 통합이 걸림돌이 되지 않도록, 구현 때 지킬 규칙과 남겨 둘 이음매만 적는다. 새 PR은 없고 아래 규칙이 seam-1·compose-1·edge-1·deploy-1의 수락 조건에 들어간다.

### 6.1 배치 후보와 걸리는 이음매

| 배치 | 뜻 | 걸리는 이음매 |
|---|---|---|
| (i) 전부 서버 PC | 이 설계 | 없음 |
| (ii) 계정·장부만 클라우드 | account는 VM, reads·feed·수집기는 서버 PC(SQLite 설계 B-3의 B안) | account ↔ reads(6.3), account ↔ feed(6.5) |
| (iii) 서빙 전부 클라우드, 수집기는 서버 PC | 수집 키의 IP 등록 때문에 수집기만 남는 경우 | 수집층 ↔ 서빙층의 파일·소켓(6.2) |
| (iv) 전부 클라우드 | 수집기까지 이전 | 자료 경로와 설정(6.2·6.4)만 |

### 6.2 자료 경로

서빙이 읽고 쓰는 것을 세 종류로 가른다. 종류마다 옮길 때의 값이 다르다.

| 종류 | 무엇 | 지금 | 옮길 때 |
|---|---|---|---|
| A. 서빙이 쥔 상태 | `api.db`(+WAL), 웹 폴더, 금고 설정 | 로컬 파일, tikk-server만 쓴다 | 그대로 들고 간다. `api.db`는 Litestream 복제본을 새 호스트에서 되살리는 것이 곧 이전이다(SQLite 설계 B-3) |
| B. 수집층이 만든 읽기 전용 파일 | 공용 자료 폴더(15GB), 재무 DB(24GB), 스크리너 사본(255MB), ETF 폴더, 배정 파일, 달력 | 같은 디스크를 읽기 전용으로 연다 | (iv)는 같이 옮긴다. (iii)은 동기화하거나 reads를 수집기 옆에 둔다(= 배치 ii). 폴더를 주기적으로 훑는 읽기라 지연이 큰 네트워크 파일 시스템 위에서는 성능이 깨진다. 이 판단은 cloud-architecture가 한다 |
| C. 수집층의 살아 있는 소켓 | `hub-tap-v1/<키>.sock`(실시간 원문), `query.sock`(지난 자료 조회) | 같은 PC의 Unix 소켓 | 호스트가 갈리면 그대로는 안 된다. **feed와 query 넘겨주기는 수집기와 같은 호스트에 있어야 한다**(6.5) |

구현 때 지킬 규칙:

1. **경로는 모두 env의 절대 경로로 받는다.** `$HOME`, checkout 위치, 현재 폴더에서 경로를 만들지 않는다. 지금 `TIKK_API_*`·`TIKK_FEED_*`가 이미 이렇고, 새로 더하는 것(웹 폴더, 금고 설정 폴더, DB 경로)도 같게 한다.
2. **A·B·C를 설정 이름으로 구분한다.** `docs/serving.md`에 env마다 종류(A·B·C)를 적은 표를 둔다. 이전 설계가 "무엇을 들고 가고 무엇을 동기화하고 무엇이 같은 호스트여야 하는지"를 이 표에서 읽는다.
3. **C의 연결 대상은 주소 타입 하나로 받는다.** 탭(`TapConfig`)과 query 넘겨주기(`QuerySettings`)가 소켓 경로를 문자열로 흩어 쥐지 않고 "어디에 붙나"를 나타내는 타입 하나를 쓴다. 지금은 Unix 소켓 변형 하나뿐이다. 네트워크 변형을 지금 만들지는 않는다. 코덱(`crates/hub-tap`)은 이미 전송과 분리돼 있다.
4. **서빙은 B에 쓰지 않는다.** 지금도 읽기 전용으로 열지만, 유닛의 읽기 전용 경로 지정과 시험으로 고정한다. 쓰는 주체가 수집층 하나여야 동기화·복제가 한 방향이다.

### 6.3 저장소 추상화

- **계정 저장소는 `Store` 타입 하나가 경계다.** SQLite 설계의 S4 뒤 `Store`는 구조체 하나가 된다. 이 통합은 `Store` 밖에서 SQLite를 직접 만지지 않는다(edge·feed·조립 코드는 DB를 모른다). 클라우드에서 저장소를 바꿔야 하면 바꿀 곳이 `crates/api/src/store/**` 한 곳이다. 미리 trait로 만들지는 않는다. 구현이 하나인 동안 trait는 비용만 든다(SQLite 설계가 enum 갈래를 줄이는 것과 같은 판단).
- **"한 호스트의 한 프로세스가 파일을 쥔다"는 제약은 클라우드에서도 같다.** VM 하나 + 블록 디스크 + Litestream이면 그대로 성립한다. 여러 인스턴스로 늘리는 배치는 이 설계와 SQLite 설계 둘 다의 재검토 조건이다.
- **읽기 쪽 세션 확인이 (ii)의 걸림돌이다.** reads 라우트는 지금 account의 세션 확인(`signed_in`, 저장소 조회) 뒤에 있다. account와 reads가 다른 호스트면 이 확인을 입장권(공개키 검증) 방식으로 바꿔야 한다. 이 통합은 그 길을 막지 않도록 reads 라우터를 account 라우터 **안에 섞지 않고** 지금처럼 합치기(merge) 한 곳과 미들웨어 한 겹으로만 잇는다(`app.rs:117`의 모양 유지).
- **공용 자료 읽기는 추상화하지 않는다.** `shared-reads`의 읽기는 파일 형식에 붙어 있고 그것이 성능의 근거다. 이음매는 저장소 인터페이스가 아니라 6.2의 "B는 로컬 디스크에 있어야 한다"는 배치 규칙이다.
- **백업 대상은 A뿐이다.** B는 수집층이 다시 만들거나 수집층의 백업이 맡는다. 서빙 호스트를 새로 세울 때 필요한 것은 `api.db` 복제본, env 파일, 웹 폴더(빌드 산출물)다.

### 6.4 설정과 실행 환경

| 규칙 | 까닭 |
|---|---|
| systemd 기능은 있으면 쓰고 없으면 스스로 한다. `LISTEN_FDS`가 없으면 env의 주소에 직접 묶고, 준비 알림 소켓이 없으면 건너뛴다 | 컨테이너·다른 초기화 시스템에서 같은 실행 파일이 뜬다 |
| 로그는 표준 출력, 종료는 SIGTERM에 연결을 마저 끝내고 멈춤(`service_env::shutdown_signal`, 지금 그대로) | 어디서든 같은 수명 주기 |
| 공개 호스트 이름 셋(앱·금고·시세)과 내부·공개 리스너 주소를 env로 받는다. 코드에 `tikk.trading`을 박지 않는다 | 스테이징·이전 중 병행 운영 |
| 클라이언트 IP 헤더를 설정으로 받는다(SQLite 설계 B-2의 `TIKK_API_CLIENT_IP_HEADER`와 같은 값을 edge도 쓴다). 그 헤더는 Caddy가 덮어쓴 것만 믿고, 공개 리스너는 루프백에만 묶는다 | 입구가 직접·터널·서울 VM 어느 것이어도 한도 계산이 같다 |
| TLS는 서빙 밖에서 끝낸다(Caddy. 방패 모드에서는 Cloudflare 엣지). edge는 평문 HTTP와 `Host`만 본다 | 입구를 바꿔도 서빙은 그대로 |
| 비밀값은 env 파일 하나, 권한 600, 값은 메모리에만(지금 그대로). 파일을 넘기는 방법(`LoadCredential`, 비밀 마운트)은 유닛 쪽 일이다 | 비밀 저장 방식이 바뀌어도 코드가 안 바뀐다 |
| 상태 확인은 내부 리스너의 `/internal/v1/health` 하나로 모은다(모듈별 상태를 한 응답에) | 부하분산기·감시가 한 곳만 본다 |
| docker는 요구하지 않지만 컨테이너에 넣어도 돌아야 한다. 실행 파일 하나 + env + 폴더 둘(A, B) | 배치 선택을 열어 둔다 |

### 6.5 feed 분리 조건(클라우드 쪽)

1.4 (가)의 조건 ①~⑤에 배치 조건을 더한다.

- **⑥ 서빙(account)과 수집기가 다른 호스트가 되면 feed는 반드시 뗀다.** 탭이 Unix 소켓이라 feed는 수집기 옆에 있어야 한다. 방법은 1.4 (가)와 같다(`feed-hub` 실행 파일 + `TIKK_SERVER_FEED=off`). `rt.` 호스트 이름이 따로 있으므로 입구만 그 호스트를 feed가 있는 곳으로 보내면 웹은 바뀌지 않는다.
- 떼어도 성립하는 것: 입장권은 공개키 검증이라 호스트가 달라도 된다(`TIKK_FEED_TICKET_PUBLIC_KEY`). 프레임 형식·순번·이어 받기는 feed 안의 일이다.
- 떼면 다시 만들어야 하는 것: `AccountGate`(즉시 끊기·전역 상한)와 `FeedStats`를 호스트 사이로 넘기는 길. 포트가 채널 손잡이라(1.2의 2) 구현을 네트워크로 바꿔 끼울 자리는 있지만 이번에는 만들지 않는다. 그동안은 입장권 60초와 노드별 상한으로 돌아간다.
- feed를 클라우드로 올리고 싶으면(사용자와 가까운 곳에서 WSS를 끝내려는 경우) 탭을 네트워크로 넓혀야 한다. `hub-tap-v1` 코덱은 그대로 쓰고 전송만 바꾸는 일이며 6.2의 규칙 3이 그 자리를 남긴다. 수집기 쓰기 경로를 늦추지 않는다는 ADR 0082의 조건(막히면 버리고 센다)은 네트워크에서도 같아야 한다.
- query 넘겨주기(`query.sock`)도 같은 성질이다. reads가 수집기와 다른 호스트면 지난 자료 조회가 끊긴다. reads는 B(파일)와 C(query) 둘 다 때문에 수집기 옆이 기본 자리다.

### 6.6 이 설계가 cloud-architecture에 넘기는 것

- 정해 둔 것: 모듈 경계와 포트(1.2), 호스트 이름 셋, env 종류 표(6.2), feed·reads·account를 가르는 세 이음매의 위치와 떼는 방법.
- 넘기는 판단: 어느 배치(ii~iv)인지, B 자료의 동기화 방식, 탭의 네트워크 전송, 읽기 쪽 세션 확인의 입장권 전환. 입구는 클라우드 설계 3판이 정했다(집 IP 직접 + 터널 예비, Caddy가 TLS).
- 바뀌면 이 설계를 다시 봐야 하는 것: 서빙 인스턴스를 둘 이상으로 늘리는 배치(SQLite 단일 쓰기, 허브 상태가 프로세스 메모리), B를 원격 저장소에서 직접 읽는 배치.
