# 클라우드 이전 목표 구조 — Cloudflare 중심, 원점 재검토 (설계 제안)

작업 cloud-architecture · 2026-12-07 · 설계(구현·운영 변경 없음). 사용자 확인을 받은 뒤에만 구현한다.

- 서버 PC 숫자는 2026-12-07 13:16~13:21 KST(장중, 수집기 가동)에 읽기 전용(ps, ss, du, df, /proc/net/dev, iw, journalctl, 루프백 GET)으로 잰 것이다. 서버 PC·운영 서비스·Cloudflare 계정은 아무것도 바꾸지 않았고 Cloudflare 계정은 조회도 하지 않았다. 바깥에서 본 것은 누구나 여는 공개 주소(`https://tikk.trading/cdn-cgi/trace` 등)뿐이다.
- **실측**이라고 적은 것만 잰 값이다. 나머지는 **추정**이고 5절의 실험으로 확정한다.
- Cloudflare·다른 회사 제품 사실은 2026-12-07에 조사 에이전트 3개가 공식 문서를 열어 확인한 것이다(7절 출처). 내가 한 번 더 대조하지는 않았다. "미확인"은 문서에서 찾지 못한 것이다.

## 한 장 요약

**결론 한 줄: 서버를 Cloudflare 안으로 옮기지 않는다. 서울의 가상 서버(VM) 한 대로 옮기고, Cloudflare는 주소(DNS)·창고(R2)·비상 입구로 쓴다. 그 전에 "입구만" 먼저 서울로 옮긴다.**

### 왜 — 이번에 잰 숫자 세 개

| 잰 것(실측, KT 회선 2곳) | 값 | 뜻 |
|---|---|---|
| 지금 tikk.trading 요청 한 번(연결 유지 상태) | **0.28~0.46초** | 한국에서 보낸 요청이 Cloudflare **미국 LA 거점**으로 갔다가 서울 터널로 돌아온다. 실시간 시세(rt.)도 같은 길이다 |
| 같은 서버를 서버 PC 안에서 직접 부름 | 0.0002초 | 서버는 빠르다. 느린 것은 전부 길이다 |
| 서울 리전 서버(AWS·Oracle 서울)까지 요청 한 번 | **0.005~0.007초** | 서울에 입구를 두면 지금보다 약 50배 빠르다 |

Cloudflare 자체 사이트(cloudflare.com 등)는 같은 회선에서 서울 거점으로 들어간다. 즉 "한국에 거점이 없어서"가 아니라 **우리 도메인(요금제)의 길이 LA로 잡혀 있는 것**이다. 상위 요금제로 서울 경유가 되는지는 공식 문서에 없다(미확인).

### 안 비교 (성능이 첫 축)

| 안 | 한국 사용자 지연 | 수집기·자료 | 월 비용(가입 1,000명) | 판정 |
|---|---|---|---|---|
| (가) Cloudflare 네이티브(Workers·Durable Objects) | 지금 길이면 0.15~0.3초. 서울 고정 불가 | 수집기·무거운 조회는 못 올림 → 서버가 따로 또 필요 | 약 20달러 + 서버 + 상위 요금제 | ✗ 다시 짜는 비용 큼, 성능 보장 없음 |
| (다) Cloudflare Containers에 서버 | (가)와 같음 + 위치가 "아시아 어딘가" | 디스크 20GB·꺼지면 지워짐 → 장부·자료 못 둠 | 약 250달러 | ✗ |
| (라) 지금 그대로(집 서버 + 터널) + R2 | **0.3초(실측)** | 그대로 | 2~7달러 | 기준선. 느리고 집 전기·무선랜에 묶임 |
| (마) 서울 입구 VM + 집 서버 | 0.015~0.02초(추정) | 그대로 | 12~24달러 | **1단계로 추천** |
| **(나) 서울 VM 한 대(수집+서빙) + R2 + Cloudflare 비상 입구** | **0.008~0.012초(추정)** | 코드 그대로 통째로 이사, 오래된 원본은 R2 | 약 90달러 | **최종 추천** |

### 추천 순서

| 단계 | 무엇 | 언제 | 통과선 | 되돌리기 |
|---|---|---|---|---|
| 0 | 이음매(코드·문서만, 운영 무변경) | 승인 뒤 바로 | — | — |
| 1 | **입구만 서울로**(작은 VM이 TLS를 끝내고 집 서버로 넘김) | 가입 상한을 100으로 올리기 전 | 요청 p50 ≤ 0.02초, p99 ≤ 0.06초 | DNS를 터널로 되돌림(1분) |
| 2 | R2에 장부 복제·봉인일 원본 올리기 | 1과 병행 | 봉인 뒤 30분 안 업로드·검증 | 올리기만 하므로 끄면 끝 |
| 3 | VM에서 예행연습(복제본 되살려 그림자 가동·측정) | 2 뒤 | 주문 의도 p99 ≤ 10ms 등 | VM 지움 |
| 4 | **통째 이사**(주말) — 조건이 찼을 때만 | 아래 조건 | 5거래일 무사고 | 집 서버가 그대로 남아 있음 |
| 5 | 집 서버 PC는 예비·보관용으로 | 4 + 5거래일 | — | — |

4단계로 가는 조건(하나라도): 장중 정지 월 1회 이상 또는 한 번 10분 이상 / 직결 주문 활성 계정 200 이상(이상 둘은 이미 정한 것) / 집 회선 송신이 60%를 넘음 / 동시 접속 300을 넘겨야 함.

### 먼저 알릴 사실(전제가 바뀜)

1. **지금 공개 서비스는 요청마다 0.3초씩 느리다(실측).** 주문 감사 왕복도, 실시간 시세도 LA를 돈다. 클라우드 이전과 무관하게 지금 고칠 일이다.
2. ADR 0059·0060은 "실시간·금고는 Cloudflare를 지나지 않는다"고 적었지만 **실제로는 rt.·gw.·vault. 모두 Cloudflare(LA)를 지난다(실측).**
3. 서버 PC의 인터넷은 **USB 무선랜**이다(유선 포트 미사용, 실측). 수집기 수신 초당 2.3MB가 무선으로 들어온다.
4. "Cloudflare에 Rust 서버 둘 곳이 없다"는 이제 틀리다(Containers 정식 출시 2026-04). 다만 **결론은 같다**: 디스크가 휘발성(최대 20GB)이고 서울 고정이 안 된다.
5. "D1은 부적합"은 맞다(10GB, 주 저장소가 아시아 어딘가). Cloudflare식 정답은 D1이 아니라 Durable Objects의 SQLite지만, 길(LA)·위치·재작성 비용 때문에 고르지 않는다.
6. SQLite 설계가 정한 "Litestream의 age 암호화"는 **지금 Litestream(0.5.x)에서 안 된다.** 그 설계의 예비안(시간별 스냅샷을 age로 감싸 올림)을 써야 한다.

결정이 필요한 질문은 6.1절 Q1~Q12다.

---

## 0. 전제 검증 — 맞는 것과 고친 것

| 대화에서 온 전제 | 판정 | 근거 |
|---|---|---|
| 뜨거운 층(로컬 디스크: 최근 원본·history.db·api DB) / 따뜻한 층(R2: 2년 원본 약 900GB, 하루 약 1.8GB) | **맞다** | 실측: 원본 `hoga/store` 최근 5일 1.6~1.8GB/일. 1.8GB × 약 245거래일 × 2년 ≈ 880GB. R2는 범위 읽기·강한 일관성·송신 무료 |
| "봉인일 단위 업로드, DuckDB 범위 읽기 + 로컬 캐시" | **부분 수정** | 원본 저장소 읽기는 `CollectedStore`(파일을 열어 읽는 캐시, 최근 파일 16개)다. 하루 515개 파일, 평균 3.5MB(실측)라 **파일 단위로 내려받아 로컬에 캐시**하는 쪽이 코드가 작다. 범위 읽기는 E5 측정 뒤에 고른다 |
| "Cloudflare에는 상시 Rust 서버를 띄울 곳이 마땅치 않다" | **이유가 바뀜, 결론은 유지** | Containers가 2026-04-13 정식 출시(최대 4 vCPU·12GiB·디스크 20GB). 그러나 디스크는 휘발성(영속 볼륨 없음), 위치는 APAC 단위까지만(서울 지정 불가), 호스트 재시작으로 언제든 끊길 수 있음, 한국 송신 500GB 초과분 GB당 0.05달러 |
| "D1은 쿼리마다 인터넷 왕복·10GB 상한이라 부적합" | **맞다(표현만 수정)** | DB당 10GB 맞다. 왕복은 공용 인터넷이 아니라 Cloudflare 망 안이지만 주 저장소 위치가 `apac` 힌트까지라 서울이 아닐 수 있다. 장부에 맞는 것은 D1이 아니라 Durable Objects SQLite(객체 안 로컬 SQLite, 객체당 10GB, 5곳 중 3곳 확인 뒤 응답)다 |
| ADR 0059(2026-11-30 개정): rt.·gw.·vault.는 Cloudflare를 지나지 않고 서울 원본이 TLS를 끝낸다 | **현실과 다르다** | 실측: 세 호스트 모두 `server: cloudflare`, 경유지 LAX. 서버 PC에는 공개 인바운드 포트가 없고 cloudflared 터널 하나로 다 들어온다 |
| SQLite 설계 Q4: Litestream → R2, age 암호화 | **그대로는 안 된다** | litestream.io 설정 문서: v0.5.1부터 `age:` 블록이 있으면 시작을 거부한다(0.5.19 기준). 3.3절에 대안 |
| SQLite 설계 B-2: "모르는 값은 올라가는 대역폭" | **맞다, 아직 모른다** | 서버 PC 송신은 지금 초당 50KB(사용자 사실상 0명, 실측). 무선 링크 속도는 송신 351Mbps지만 집 회선 상한은 재지 않았다(E7) |

## 1. 지금 구조와 자료 (실측)

### 1.1 서버 PC

| 항목 | 값(실측 2026-12-07 13:16 KST) |
|---|---|
| CPU·메모리 | 16코어, 31GB(여유 23GB), 부하 0.08 |
| 디스크 | Samsung 750 EVO 500GB(SATA) 한 개. 334GB 중 222GB 사용, **여유 96GB(70%)** |
| 네트워크 | USB 무선랜(5GHz 80MHz, 신호 −52dBm, 링크 수신 130·송신 351Mbps). 유선 포트 0바이트. KT 회선(AS4766) |
| 수신·송신(20초 표본, 장중) | 수신 초당 2.33MB(18.7Mbps), 송신 초당 50KB(0.4Mbps) |
| 누적(가동 13.7일) | 수신 687GB(하루 약 50GB), 송신 24.6GB |
| 터널 | cloudflared가 서울 거점(icn05~07)에 QUIC 4줄. 7일 사이 유닛 재시작 1회 |

### 1.2 프로세스

| 층 | 프로세스 | RSS(실측) | 듣는 곳 |
|---|---|---|---|
| 수집 | collector supervise + collect 자식 12 + shared 자식 | 약 0.9GB(자식당 약 65MB) | 바깥으로만 연결 |
| 수집 | collector query 자식 | 0.93GB | Unix 소켓 |
| 수집 | collector financials / history | 0.34GB / 0.11GB | — |
| 서빙 | vally-server(운영자, 은퇴 예정) | 2.62GB | 127.0.0.1:8080 |
| 서빙 | tikk-api(api + 공용 읽기) | 2.00GB | 127.0.0.1:8790 |
| 서빙 | feed-hub | 0.08GB | 127.0.0.1:8792 |
| 서빙 | broker-gw(삭제 예정) | — | 127.0.0.1:8791 |
| 입구 | Caddy(docker) → cloudflared | — | *:8081 |
| DB | Postgres(docker, SQLite로 전환 예정) | 자료 64MB | 127.0.0.1:5432 |

연결 수(실측): 시세 8792에 1, api 8790에 2. **지금 사용자 부하는 사실상 0**이다.

### 1.3 자료 목록

| 자료 | 크기(실측) | 쓰는 쪽 | 쓰기 형태 | 읽기 형태 | 지연 요구 | 층 |
|---|---|---|---|---|---|---|
| 수집 원문 `hoga/raw` | 30GB(8일, 하루 2.8~3.9GB) | 수집기 | 덧붙이기, 초당 약 2MB | 마감 때 변환 | 없음(변환 재료) | 뜨거움, 돌려 씀 |
| 봉인 원본 `hoga/store` parquet | 13GB(11일), **하루 1.7~1.8GB**(호가 0D 1.3GB, 체결 0B 0.32GB, 프로그램 0w 48MB, 거래원 0F 27MB), 하루 515파일 | 수집기(마감 변환) | 하루 한 번, 그 뒤 불변 | 호가복기·미시 지표·이전 체결: 종목·날짜 파일 단위 | 첫 화면 0.1초대, 오래된 날은 1초 허용 | 최근은 뜨거움, 나머지 따뜻함 |
| 옛 보관소 `hoga-archive` | 97GB(2026-11-13에서 멈춤, 하루 약 0.5GB) | — | 불변 | 드묾 | 1초 허용 | 따뜻함 |
| 공용 자료 `hoga/shared` | 15GB(오늘 1분봉 `minute` 8.5GB, `symbol-flow` 2.4GB, 분 호가 1.6GB, `trade-minute` 0.56GB 등) | 수집기 | 장중 계속 덧붙이기·갈아 끼우기 | 서빙이 폴더를 주기적으로 훑음 | **장중 실시간(밀리초~초)** | 뜨거움(로컬 디스크 필수) |
| 시세 창고 `history.db` | 1.43GB(1년 약 3.3GB, 상한 없음) | collector history | 밤 채우기 | 차트 지난 봉 | 0.04~0.1초 | 뜨거움 |
| 재무 `financials.db` | 23.3GB | collector financials | 주기 수집 | 재무·공시 | 0.1초대 | 뜨거움 |
| 스크리너 `screener.duckdb` + 사본 | 268MB + 244MB(메모리 판 849MB) | collector screener | 마감 뒤 갱신·사본 교체 | 스크리너·백테스트(무거운 계산) | 초 단위 | 뜨거움 |
| ETF 폴더 | 271MB | 서버(은퇴 뒤 수집층) | 30분 | 보드 | 초 | 뜨거움 |
| api DB(Postgres → `api.db`) | 64MB(계정 10개) | tikk-api | **주문 장부: 커밋마다 fsync, 단일 쓰기·묶음 확정** | 세션·문서·장부 | **주문 의도 p99 10ms** | 뜨거움(가장 엄격) |
| 운영자 DB `vally.db` | 1.4MB | vally-server | — | — | — | 은퇴(옮기지 않음) |
| 웹 번들 | 8.6MB | 배포 | 배포 때 | 정적 | 첫 화면 | 서빙 메모리 |

합계 `~/vally-data` 177GB. 디스크는 원본이 하루 1.8GB씩 늘어 2027년 2월 중순에 찬다(기존 판단 유지).

### 1.4 길과 지연 (실측)

같은 KT 회선의 개발 PC와 서버 PC 두 곳에서 쟀다. 표본은 5~11개로 작다. SKB·LGU+·이동통신은 재지 않았다(E1).

| 길 | 값 | 비고 |
|---|---|---|
| tikk.trading 경유지 | **colo=LAX**(두 곳 모두). rt.·gw.·vault.도 LAX | 같은 회선에서 cloudflare.com·workers.dev·pages.dev·notion.so 등은 ICN |
| 엣지까지만(`/cdn-cgi/trace`, 연결 유지) | 0.15~0.21초 | 한국↔LA 왕복 |
| 원본까지(`/api/server-mode`, 연결 유지) | **0.28~0.46초**(11회, 중앙 약 0.31초) | 한국→LA→서울 터널→집→되돌아옴 |
| 새 연결 첫 요청 | 0.57~1.16초 | TLS 왕복 포함 |
| 서버 PC 루프백 같은 요청 | 0.0002~0.0004초 | 서버 처리 시간 |
| AWS 서울·Oracle 서울 공개 엔드포인트(연결 유지) | **0.005~0.007초**(가끔 0.02~0.04초) | 서울 리전 직접 연결의 기준 |
| 서버 PC → 1.1.1.1 ping | 평균 5.6ms | KT 집 ↔ 서울 |

실시간 시세가 서버에서 사용자 화면까지 가는 데 더해지는 시간은 집→서울 터널→LA→사용자로 편도 약 0.15초(왕복 실측을 반으로 나눈 추정) + 허브 묶음 0.1초다.

### 1.5 실시간 팬아웃 크기 (추정)

허브는 0.1초마다 스트림별 델타를 한 번 인코딩해 구독자에게 같은 바이트를 보낸다(`docs/feed-hub.md`). 10호가 프레임은 약 295바이트(머리 16 + 본문), 체결은 건당 18바이트다.

| 가정 | 사용자당 송신 |
|---|---|
| 보통: 호가 5종목(초당 5회 갱신) + 체결 30종목 | 약 10KB/초 |
| 무거움: 호가 20종목 초당 10회 | 약 60KB/초 |

| 가입 단계 | 동시 접속(가입의 30%, 1,000명 단계 상한 300과 같음) | 피크 대역폭(보통~무거움) | 월 송신량(보통, 장중 12시간 × 21일) |
|---|---|---|---|
| 100 | 30 | 2.4~14Mbps | 0.27TB |
| 1,000 | 300 | 24~144Mbps | 2.7TB |
| 10,000 | 3,000 | 240Mbps~1.4Gbps | 27TB |

실제 사용자당 송신량은 100명 단계에서 잰다(E6, SQLite 설계 B-2와 같은 측정). 허브 자체는 연결 5,000개·프레임 10만 개 묶음을 12~14ms에 처리한다(개발 PC 실측, `docs/feed-hub.md`). 병목은 CPU가 아니라 **회선과 송신 요금**이다.

### 1.6 사용자 수 단계별 서버 부하 (기존 설계의 추정을 모음)

| 단계 | api 쓰기(SQLite 설계 A-2) | 메모리 | 디스크 | 회선 |
|---|---|---|---|---|
| 100 | 쓰기 연결 점유 수 % | 통합 뒤 서빙 약 2.1GB + 수집 약 2.3GB | 그대로 | 2~14Mbps |
| 1,000 | 약 21%, 주문 의도 p99 약 9ms | + 연결당 10KB | api.db 수백 MB~수 GB | 24~144Mbps |
| 10,000 | Synced 초당 1,500건까지 p99 10ms(묶음 확정) | + 30MB | api.db 수 GB~수십 GB | 240Mbps 이상 → 집 회선 밖 |

## 2. 안 비교

### 2.1 Cloudflare 제품이 이 일에 맞는지 (2026-12 문서 기준)

| 제품 | 확인한 사실 | 이 서비스에서의 판정 |
|---|---|---|
| Workers | 메모리 128MB, CPU 요청당 기본 30초(최대 5분), 송신 요금 없음, 유료 월 5달러부터. Rust는 WASM(스레드·tokio·파일 없음) | 로그인·문서 같은 가벼운 API는 가능. 스크리너 메모리 판(849MB)·DuckDB·parquet 읽기는 불가 |
| Durable Objects | 객체 안 SQLite(객체당 10GB), 5곳 중 3곳 확인 뒤에만 응답(쓰기 확정), 30일 시점 복원, 단일 스레드·객체당 초당 약 1,000요청, WebSocket 송신 메시지 무료·수신 20:1 과금. 위치 힌트 `apac`·`apac-ne`는 최선 노력, 만든 뒤 이동 불가. 서울(ICN)은 DO 가능 거점(where.durableobjects.live) | 계정별 주문 장부에는 뜻이 잘 맞는다(단일 쓰기·확정 뒤 응답). 그러나 서울 고정이 안 되고, 지금 길로는 요청이 LA로 들어온다 |
| D1 | DB당 10GB, 주 저장소 하나(힌트 `apac`), 읽기 복제는 Sessions API | 장부 p99 10ms에 안 맞음 |
| Containers | 정식(2026-04-13). 최대 4 vCPU·12GiB·디스크 20GB, **디스크 휘발성**, 위치 APAC 단위, 호스트 재시작으로 중단 가능, 콜드 스타트 1~3초, 한국 송신 500GB 뒤 0.05달러/GB, 지출 상한 없음 | SQLite 장부·뜨거운 자료 130GB를 둘 수 없음 |
| R2 | 저장 0.015달러/GB·월, 송신 무료, 범위 읽기, 강한 일관성, 조건부 쓰기, 버킷 잠금(보존 기간). **버전 관리·Object Lock 없음**, 위치 힌트 `apac`까지(서울 지정 불가) | 따뜻한 층·백업에 맞음 |
| Queues | 메시지 128KB, 큐당 초당 5,000건 | 쓸 곳 없음(자료 흐름은 파일 업로드로 충분) |
| Hyperdrive | 외부 Postgres·MySQL 연결 풀 | SQLite로 가므로 해당 없음 |
| Tunnel | 무료, 터널당 복제 커넥터 25, WebSocket 지원. 대역폭 한도 문서 없음(미확인) | 지금 입구. 비상 입구로 남김 |
| 프록시 뒤 WebSocket | 모든 요금제 지원. Cloudflare 배포 때 연결이 끊길 수 있음. 서비스별 약관의 CDN 조항은 영상·큰 파일을 겨냥하고 WebSocket을 직접 말하지 않음 | 대량 시세를 무료 요금제 프록시로 흘리는 것은 회색 지대 |
| Spectrum | Free 불가, 임의 TCP는 Enterprise | 해당 없음 |
| Smart Placement | Worker를 백엔드 가까이로. 이미 트래픽이 있던 곳으로만 | 들어오는 길(LA)을 못 바꿈 |
| 고정 송신 IP | Workers·DO·Containers에서 고정 IP 문서 없음(전용 송신 IP는 Enterprise Zero Trust 사용자 트래픽용) | **수집기를 Cloudflare 안에 둘 수 없다**(증권사에 등록한 IP에서만 연결) |
| 한국 길 | 서울 거점 있음. 하위 요금제 트래픽이 KT에서 해외 거점으로 간다는 커뮤니티 보고가 2025~2026 이어짐(공식 근거 없음). 우리 실측과 일치 | Cloudflare를 사용자 길에 두는 모든 안의 공통 약점 |
| WAF·속도 제한 | 속도 제한 규칙 Free 1개·Pro 2개·Business 5개. Turnstile 무료 | 입구 방어는 서버 안 한도가 주력이어야 함 |

### 2.2 다섯 안

| | (가) Cloudflare 네이티브 | (다) Containers | (라) 집 + 터널 + R2(기준선) | (마) 서울 입구 VM + 집 | (나) 서울 VM 한 대 + R2 |
|---|---|---|---|---|---|
| 무엇이 어디서 | 계정·장부=계정별 DO, 팬아웃=DO 조각, 정적=Workers, 수집기·무거운 조회=집 또는 VM | tikk-server를 컨테이너로, 수집기는 집 | 지금 | VM은 TLS·넘겨주기만, 나머지 집 | 수집+서빙 전부 VM, 집은 예비·보관 |
| 사용자 지연 p50(서울, 요청 왕복) | 지금 길: 0.15초(DO가 미국에 생김)~0.3초(DO가 아시아). 서울 경유가 되면 0.01~0.05초 | (가)와 같고 컨테이너 위치에 따라 +0.03~0.08초 | **0.31초(실측)** | 0.015~0.02초(추정: 사용자→VM 6ms + VM↔집 6ms 왕복 + 처리) | **0.008~0.012초**(추정: 서울 왕복 6ms 실측 + 처리 0.2~3ms) |
| p99 | 미확인 | 미확인 | 0.46초 이상(실측 최대) | 0.06초(추정, 집 무선 구간 포함) | 0.02~0.04초(추정) |
| 시세가 화면에 닿는 추가 지연(편도) | 0.08~0.15초 또는 서울 경유 시 수 ms | 같음 | 약 0.15초(추정) | 약 0.01초(추정) | 약 0.005초(추정) |
| 팬아웃 송신 요금 | 없음 | 한국 0.05달러/GB | 없음 | VM 포함량 안이면 없음 | VM 포함량 뒤 사업자별(0.01~0.13달러/GB) |
| WebSocket 연결 한도 | DO 하나에 "수천", 조각 내야 함 | 컨테이너 크기 | 집 회선 | 집 회선 | VM 크기(허브 5,000 연결 실측 여유) |
| 상태·DB | 계정별 DO SQLite. 단일 쓰기·확정 뒤 응답은 성립. **묶음 확정·감사 사슬·규칙 3을 JS/WASM으로 다시 구현** | 디스크 휘발 → 불가 | 지금 설계 그대로 | 그대로 | **그대로**(SqliteStore, 쓰기 연결 하나, 묶음 확정) |
| 수집기와 자료 흐름 | 집→(네트워크 탭 새로)→DO, 공용 읽기는 집에 남아 두 곳 운영 | 집→네트워크→컨테이너, 공용 자료 15GB를 못 둠 | 한 PC 안 파일·소켓 | 한 PC 안 | **한 VM 안 파일·소켓**(지금 구조 그대로), 봉인일은 R2로 |
| 장애 범위 | Cloudflare 장애 = 전부. 집 장애 = 시세·조회 | 호스트 재시작마다 전부 | 집 전기·회선·무선랜·디스크 하나 = 전부 | 집 장애 = 전부, VM 장애 = 입구(터널로 우회 가능) | VM 장애 = 전부(데이터센터 전원·회선), 집은 무관 |
| 이전 비용 | **매우 큼**(api 약 75개 저장소 메서드·허브·세션을 다른 런타임으로) | 큼 | 0 | **작음**(VM 하나, 서버 PC 무변경 가능) | 중간(코드 변경 거의 없음, 운영 이사) |
| 되돌리기 | 어려움(자료가 DO 안) | 쉬움 | — | DNS 1분 | 집 서버가 남아 있는 동안 쉬움 |
| 운영 부담 | 두 세계(Workers + 서버) | 두 세계 | 지금 | 서버 하나 더(작음) | 서버 하나(집 것은 예비) |
| 잠금(lock-in) | **높음**(DO 저장소·API) | 중간 | 낮음 | 낮음 | 낮음(Linux + SQLite + S3 호환) |

### 2.3 월 비용 (추정, 달러)

가정: 1.5절의 보통 송신(사용자당 10KB/초). VM은 100·1,000명 단계 6 vCPU·16GB·320GB, 10,000명 단계 8 vCPU·32GB. R2는 원본이 쌓여 2달러(지금)→7달러(1년)→14달러(2년)로 늘고 사용자 수와 무관하다. 집 전기·장비는 뺐다.

| 안 | 100명 | 1,000명 | 10,000명 | 계산 |
|---|---|---|---|---|
| (가) 네이티브 | 15 + 호스트 | 20 + 호스트 | 약 270 + 호스트 | Workers 5 + DO(박동 쓰기가 지배: 10,000명에서 월 1.8억 행 → 130) + 요청. **호스트**(수집·무거운 조회)는 (라) 또는 (나)가 그대로 든다. 서울 경유용 상위 요금제는 별도(Business 200~250, 효과 미확인) |
| (다) Containers | 약 140 | 약 250 | 약 1,700 | 메모리 12GiB 79 + CPU 1 vCPU 평균 53 + 디스크 4, 송신 0.05/GB(500GB 뒤) |
| (라) 집 + 터널 + R2 | 2~7 | 2~7 | 불가 | 10,000명은 집 회선 240Mbps 이상 필요 |
| (마) 서울 입구 VM + 집 | 7~14 | 14~27 | 불가 | 중계 VM 5~12(전송 1~3TB 포함) + R2 |
| (나) 서울 VM + R2 | 약 85~90 | 약 85~90 | 약 400(초과 전송 0.01/GB 사업자) ~ 약 2,800(0.13/GB 사업자) | VM 80~84 + R2. 10,000명은 VM 160 + (27TB − 포함량) × 단가 |

사업자별 숫자(조사일 기준): Vultr 서울 6 vCPU·16GB·320GB 월 80(전송 5TB, 초과 0.01/GB는 검색 요약), AWS Lightsail 서울 16GB 약 84(전송 6TB, **초과 0.13/GB**), Oracle 서울은 송신 월 10TB 무료(ARM). 10,000명 단계의 비용은 거의 전부 송신 요금이라 **사업자는 초과 전송 단가로 고른다.**

### 2.4 왜 (나)인가

1. **성능.** 사용자 길에서 가장 큰 것은 계산이 아니라 경로다. 서울 직접 연결이 0.006초(실측), Cloudflare 경유가 0.3초(실측)다. Cloudflare 안에 무엇을 두든 들어오는 길이 LA면 0.15초를 먼저 쓴다. 서울 경유를 보장받는 방법은 문서에 없다.
2. **주문 장부.** SQLite 설계(쓰기 연결 하나·묶음 확정·감사 사슬)가 그대로 선다. (가)는 같은 규칙을 다른 런타임으로 다시 만들고 다시 검증해야 한다. 직결 리뷰에서 장부 경합 결함이 얼마나 비쌌는지는 ADR 0083이 적고 있다.
3. **수집기.** 등록한 고정 IP에서 장중 무중단으로 돌아야 한다. Cloudflare에는 고정 송신 IP가 없다. VM은 고정 IP·데이터센터 전원·유선 회선이라 집(USB 무선랜)보다 조건이 낫다.
4. **자료 흐름.** 서빙은 공용 자료 폴더를 로컬 디스크에서 훑고 수집기와 Unix 소켓으로 붙는다(서빙 통합 설계 6.2). 수집과 서빙을 같은 호스트에 두면 **코드를 바꾸지 않는다.** 둘을 가르는 안(계정만 VM, 서빙만 VM)은 네트워크 탭·자료 동기화·읽기 쪽 입장권을 새로 만들어야 하고 그만큼 느려질 자리가 생긴다.
5. **되돌리기와 잠금.** Linux·SQLite·S3 호환 저장소뿐이라 사업자를 바꾸는 일이 "복제본을 다른 호스트에서 되살리기"다.
6. **Cloudflare는 잘하는 곳에만.** 송신 무료 창고(R2), DNS, 공격 때 켜는 방패(프록시·터널), 무료 Turnstile.

(나)의 약점은 그대로 적는다. VM 한 대가 단일 장애점이다(집보다는 낫지만 이중화는 아니다). 운영자 수집 키가 집 밖 서버에 놓인다. 사용자 100명일 때도 월 약 90달러가 든다. 그래서 통째 이사는 조건이 찼을 때만 하고, 그 전에는 (마)로 지연만 먼저 고친다.

### 2.5 고르지 않은 변형

| 변형 | 까닭 |
|---|---|
| 계정·장부만 VM(SQLite 설계 B-3의 B안, 서빙 통합 6.1의 ii) | 주문 가용성은 얻지만 읽기 쪽 세션 확인을 입장권으로 바꿔야 하고, 사용자는 두 호스트를 오간다. (나)가 같은 것을 코드 변경 없이 준다 |
| 서빙만 VM, 수집기는 집(iii) | 네트워크 탭 + 공용 자료 15GB(장중 계속 바뀜) 동기화가 필요. 실시간이 집 회선·무선랜에 다시 묶인다 |
| VM + DO 팬아웃만 | 송신 요금을 0으로 만들 수 있지만 허브(스냅샷·이어 받기·밀림 규칙)를 DO로 다시 만들어야 하고 서울 경유가 전제다. **10,000명 단계에서 송신 요금이 월 200달러를 넘고 E1·E2가 서울 경유를 확인하면** 다시 본다(E8) |
| 상위 요금제로 Cloudflare 경유 유지 | 효과가 미확인이고(E2), 되더라도 수집기·장부 위치 문제는 남는다 |
| VM 두 대 이중화 | SQLite 단일 쓰기·허브 프로세스 메모리 상태와 맞지 않는다. 지금 규모에서 얻는 것보다 잃는 단순함이 크다 |

## 3. 추천 구조

### 3.1 구도

```
                     사용자 브라우저 · 데스크톱 앱 ──(주문·계좌·내 시세)──▶ 증권사   [직결, 서버 무관]
                          │ https / wss  (평시: Cloudflare를 지나지 않음)
                          ▼
 Cloudflare DNS ─ A 레코드(프록시 끔) ─▶ ┌──────────── 서울 VM (고정 IP) ─────────────┐
   tikk.trading · vault. · rt.          │ 입구: Caddy(TLS 종단, 443)                  │
                                        │   └▶ tikk-server (프로세스 하나)             │
 비상(공격·VM 입구 장애):               │        account(api.db) · reads · feed · edge │
   프록시 켬 → cloudflared 터널 ───────▶│   수집층: collector(감독·키별 자식·query)     │
                                        │           history · financials · screener    │
                                        │   로컬 NVMe: 열린 날 + 최근 30일 + DB들       │
                                        └──────┬──────────────────┬───────────────────┘
                                               │ 봉인일 원본·백업   │ tailnet(SSH·복제)
                                               ▼                  ▼
                                    Cloudflare R2 (apac)      집 서버 PC (예비·보관)
                                    원본 2년 · 암호화 백업      전체 한 벌 · 장부 복제본
```

### 3.2 구조

| 층 | 무엇 | 어디 | 비고 |
|---|---|---|---|
| 입구 | Caddy(TLS, HTTP/2·3, 호스트 셋) | VM | 서빙 통합 설계의 "TLS는 서빙 밖에서 끝낸다"를 지킨다. 끝내는 곳이 Cloudflare에서 VM의 Caddy로 바뀔 뿐이다. 인증서는 ACME(TLS-ALPN)라 Cloudflare 토큰을 VM에 두지 않는다 |
| 서빙 | `tikk-server`(account·reads·feed·edge) | VM | 서빙 통합 설계 그대로. 리스너는 루프백만 |
| 수집 | collector 묶음(감독, 키별 자식, query, history, financials, screener) | VM | 지금 유닛 그대로. 등록 IP가 VM 고정 IP가 된다 |
| 뜨거운 저장 | VM NVMe 320GB: 원문 8일(30GB), 봉인 원본 최근 30거래일(54GB), 공용 자료(15GB), 재무(23GB), 창고(1.4GB+), 스크리너(0.5GB), api.db | VM | 합 약 130GB(실측 합산) |
| 따뜻한 저장 | R2 버킷(Standard, 힌트 apac): 봉인 원본 전부(2년), 옛 보관소 | Cloudflare | 30거래일보다 오래된 날은 여기서만. 읽을 때 파일 단위로 내려받아 로컬 캐시(용량 상한 LRU) |
| 백업 | api.db 암호화 스냅샷 → R2, 연속 복제본 → 집 서버 PC | R2·집 | 3.3절 |
| 예비·보관 | 집 서버 PC(2TB 증설): R2 원본을 밤에 내려받아 한 벌 더, 장부 복제본, 비상 때 서빙 예비 | 집 | "다시 못 구하는 자료는 다른 디스크에 한 벌" 결정이 R2 + 집 두 벌이 된다 |
| 운영 통로 | Tailscale(SSH·배포·복제), 운영 페이지는 정문(운영자 은퇴 설계 그대로) | — | VM의 22번은 공개하지 않는다 |

따뜻한 층 읽기의 모양: `CollectedStore`가 날짜 폴더를 열 때 로컬에 없으면 R2에서 그 종목·종류 파일만 받아 캐시 폴더에 두고 연다. 열쇠는 `store/v1/<날짜>/<종류>/<파일>`로 로컬 경로와 같다. 봉인된 날은 불변이라 캐시 무효화가 없다. 첫 읽기만 느리고(E5로 측정) 그 뒤는 로컬이다.

### 3.3 정책

**자료 보관·백업·복제**

| 자료 | 뜨거움(VM) | 따뜻함(R2) | 집 | 규칙 |
|---|---|---|---|---|
| 봉인 원본 parquet | 최근 30거래일 | 전부 2년 | 전부 | 마감 변환이 `complete.json`을 쓴 뒤 올린다. 파일마다 sha256을 적은 목록을 같이 올리고, 올린 뒤 목록과 대조해야 "올림"이다. 대조가 끝난 날만 VM에서 지울 수 있다 |
| 수집 원문 raw | 8일(지금처럼) | 올리지 않음 | — | 변환 재료 |
| 공용 자료·창고·재무·스크리너 | 전부 | 밤마다 스냅샷(창고·재무는 SQLite 온라인 백업, 스크리너는 사본 파일) | 받아 둠 | 다시 만들 수 있지만 재무 23GB·창고는 다시 모으는 데 며칠이라 백업한다 |
| api.db | 본체 | **시간별 age 암호화 스냅샷**(48개 + 일별 30개) | **Litestream 연속 복제본**(tailnet, 10초) | 아래 |
| R2 삭제 방지 | — | 버킷 잠금(원본 접두사 보존 2년), 덮어쓰기 금지 조건부 쓰기 | — | R2에는 버전 관리가 없다. 실수·침해로 지워지는 것을 잠금으로 막는다 |

api.db 복제는 SQLite 설계 Q4("업로드 전 암호화 필수, 복호화 키는 R2와 다른 곳")를 지키면서 고친다. Litestream 0.5.x는 age를 지원하지 않으므로:
- 바깥(R2)에는 **암호문만**: 1시간마다 온라인 백업 → age 공개키로 암호화 → 올림. 복구 시점 간격 1시간.
- 10초 간격 복제는 **우리 장비로만**: Litestream 복제 대상을 tailnet 너머 집 서버 PC(SFTP 또는 파일)로 둔다. 제3자에게 평문이 가지 않는다. Litestream이 이 대상을 지원하는지는 구현 O1에서 확인한다.
- 그래서 VM이 사라지면 집 복제본(최대 10초 유실), 집까지 없으면 R2 스냅샷(최대 1시간 유실)이다. 복구 뒤 장부 버전 올리기(SQLite 설계 A-4)는 그대로다.

**암호화·키 관리**

| 비밀 | 두는 곳 | 규칙 |
|---|---|---|
| 운영자 수집 키 | VM env 파일(600, LoadCredential) | 집에서 VM으로 옮기는 것은 위험 수용 결정(Q6). 이사 때 키를 다시 발급해 옛 값은 폐기 |
| 세션·OAuth·내부 토큰·입장권 시드·AI 키 | VM env 파일 | 지금 규칙 그대로. 이사 때 OAuth secret 외에는 새로 만든다 |
| age 개인키 | 오프라인 매체 + 개발 PC 비밀 저장소 | VM·R2에 없음(SQLite 설계 그대로) |
| R2 토큰 | 버킷별로 따로(원본 업로드용, 백업용). 집 서버는 읽기 전용 토큰 | 계정 전역 토큰을 서버에 두지 않는다 |
| TLS 개인키 | VM(Caddy 자료 폴더) | ACME 자동 갱신 |
| 터널 토큰 | VM env 파일 | 프로세스 인자에 넣지 않는다(서빙 통합 Q19) |
| VM 디스크 | 사업자 저장 암호화 | 스냅샷 기능은 쓰되 R2·집 백업을 대신하지 않는다 |

**개인정보(처리방침에 반영할 것)**

- VM은 **국내(서울) 보관**이다. 호스팅 사업자를 처리 위탁 수탁자로 적는다.
- R2는 위치를 서울로 고를 수 없다(힌트 apac). 그래서 **국외 보관**으로 적고, 올리는 것은 암호화한 장부 백업뿐이다(원본 시세에는 개인정보가 없다). 개인정보 보호법 제28조의8의 "계약 이행에 필요한 처리위탁·보관"으로 처리방침에 다섯 항목(이전 항목, 국가·시기·방법, 이전받는 자와 연락처, 목적·보유 기간, 거부 방법과 효과)을 공개한다. 조문은 현행 판본을 법제처 원문과 대조해 확정한다(조사에서 원문 직접 확인 못 함).
- 평시 사용자 트래픽은 Cloudflare를 지나지 않는다. **방패 모드(아래)를 켠 동안에는 Cloudflare 해외 거점이 TLS를 끝내고 지나간다**고 적는다. DNS 질의는 평시에도 Cloudflare가 받는다.
- 집 서버 PC의 복제본은 운영자 장비 보관으로 적는다.
- AI 보조(Anthropic)·OAuth 공급자는 SQLite 설계 B-1 그대로다. 운영 주체·연락처(공개 차단 조건, TODO.md)도 그대로 남는다.

**보안 경계·방어**

| 겹 | 내용 |
|---|---|
| 방화벽 | VM은 443(TCP·UDP)과 80(인증서·리다이렉트)만 연다. SSH는 tailnet만. nftables로 IP당 새 연결 분당 상한, SYN 쿠키 |
| 입구 | Caddy: 호스트 셋 외 404, `/internal/*` 404, 헤더 크기·본문 크기·유휴 시간 상한. 클라이언트 IP는 Caddy가 넣는 헤더 하나만 믿는다(`TIKK_API_CLIENT_IP_HEADER`) |
| 서버 안 | SQLite 설계 G1의 IP·계정별 한도, 가입 스위치, 동시 접속 상한이 **첫 방어선**이 된다(지금은 Cloudflare 엣지 규칙 1개가 앞에 있다) |
| 로그인 | Turnstile(무료)을 로그인 시작에 붙일지는 Q8. 프록시 없이도 동작한다 |
| 방패 모드 | 대량 공격·VM 입구 장애 때 DNS 레코드를 프록시 켬(터널 경유)으로 바꾼다. 지연이 0.3초로 돌아가지만 서비스는 선다. DNS TTL 60초, 터널은 평시에도 붙여 둔다. 켜고 끄는 절차·기준(예: 5분간 연결 거절률 5% 이상)을 운영 문서에 둔다 |
| 사업자 방어 | 사업자 기본 DDoS 방어 유무를 고를 때 확인(Q4) |

**비용 상한·알림**

| 대상 | 장치 |
|---|---|
| VM 전송량 | 포함량의 60%·80%에서 알림. 동시 접속 상한을 "포함 전송량 ÷ 사용자당 실측 송신"으로 다시 계산해 허브가 집행(중립 문구로 거절) |
| R2 | 지출 상한 기능이 없다. Cloudflare 예산 알림(월 10·25달러)과 버킷 크기 알림. 업로드는 수집기 한 곳만 하므로 폭주 경로가 없다 |
| Workers·DO | 쓰지 않는다. 쓰게 되면 지출 상한을 먼저 건다 |
| AI | 전역 하루 10달러 차단기 그대로 |
| 합계 | 월 150달러를 넘으면 텔레그램 알림(가입 1,000 단계 기준, 단계마다 고침) |

**배포·롤백**

- 배포 스크립트(`deploy/*`)는 대상 호스트만 바뀐다. 빌드는 VM에서 하지 않고 집 서버 PC(16코어)에서 만들어 실행 파일을 올린다(VM CPU를 서빙에 남김, OS 판을 맞춤). 장중(09:00~15:30) 배포 미룸·머지 뒤 검사 통과 규칙은 그대로.
- 직전 실행 파일을 남겨 두고 유닛만 되돌린다. 웹만 바뀌면 재시작 없음(서빙 통합 Q3).
- 수집기 재시작은 지금처럼 정기 단절 시간(월~토 07:50~07:55, 일 05:00~05:15)과 장외에만.

**감시·장애 대응**

| 상황 | 알아채는 길 | 대응 | 목표 |
|---|---|---|---|
| tikk-server 죽음 | 유닛 OnFailure, tikk-watch | systemd 재시작(2초) | 10초 안 |
| VM 재부팅 | 집 서버 PC의 바깥 감시(1분) | 자동 기동, 수집기는 감독이 다시 붙음 | 2~5분 |
| VM 입구만 장애·공격 | 바깥 감시, 연결 거절률 | 방패 모드 | 5분 |
| VM 유실 | 바깥 감시 | 새 VM에 집 복제본 + R2로 되살림. 수집 키 등록 IP 변경이 가장 오래 걸린다(E9로 확인) | 1~2시간(추정) |
| R2 장애 | 업로드 실패 알림 | VM 보관을 30일에서 늘림(디스크 여유 안에서), 오래된 날 조회만 실패 | 서비스 영향 작음 |
| Cloudflare DNS 장애 | 바깥 감시 | 손쓸 수 없음(받아들임). 등록기관에서 네임서버를 바꾸는 절차만 문서화 | — |

**이전 조건과 되돌릴 조건**

- 1단계(입구)는 조건 없이 권한다. 지금 지연이 성능 우선 원칙에 어긋난다.
- 4단계(통째 이사) 조건은 한 장 요약의 네 가지다.
- 되돌릴 조건: 이사 뒤 5거래일 안에 주문 의도 p99 10ms 초과가 하루 3회 이상, 수집 빈틈이 집에서보다 늘어남, 월 비용이 예상의 2배. 되돌리기는 집 서버 PC로 DNS·등록 IP·장부 복제본을 돌리는 것이다. 그래서 5단계 전에는 집 서버의 수집·서빙 유닛을 지우지 않는다.

## 4. 이전 단계

### 4.1 순서 (다른 트랙과 맞춤)

```
#1532 직결 머지
 ├─ public-open-sqlite: store S1..S3 → 전환 P2 → S4,  ops O1(백업) ──┐
 ├─ 운영자 은퇴: 단계 A → 5거래일 → 단계 B(vally-server 정지)        │
 └─ serving-consolidation: 코드 → X2 → X3(집 Caddy 제거) → X4         │
                                                                      │
 cloud 0 이음매(코드·문서)  ── 언제든, 운영 무변경                      │
 cloud 1 서울 입구 VM      ── 다른 트랙과 독립(가입 100 전)             │
 cloud 2 R2 업로드·백업    ── O1과 한 묶음 ◀──────────────────────────┘
 cloud 3 VM 예행연습       ── S4·단계 B·X2 뒤
 cloud 4 통째 이사(주말)   ── 조건 충족 + 3 통과
 cloud 5 집 서버 예비 전환 ── 4 + 5거래일
```

| 단계 | 하는 일 | 서버 PC 변경 | 실측 통과선 | 되돌리기 |
|---|---|---|---|---|
| 0 | 이음매 PR(4.2), 측정 스크립트 | 없음 | 기존 시험 통과 | PR 되돌림 |
| 1 | 작은 서울 VM(1~2 vCPU)을 tailnet에 넣고 Caddy가 세 호스트의 TLS를 끝내 서버 PC의 입구 리스너로 넘긴다. DNS A 레코드를 VM으로(프록시 끔). 터널은 붙여 둔다 | **없을 수 있다**: 지금 Caddy가 `*:8081`로 듣고 있어 tailnet에서 닿는다. Tailscale ACL로 VM→서버 PC 8081만 연다. 서빙 통합 X3 뒤에는 edge 리스너 주소만 맞춘다 | KT·SKB·LGU+ 각각 요청 p50 ≤ 20ms·p99 ≤ 60ms, 시세 추가 지연 ≤ 20ms, 주문 e2e(direct-measure) 기존 통과선, 24시간 WebSocket 끊김 0 | DNS를 터널(프록시 켬)로. 1분 |
| 2 | R2 버킷 둘(원본·백업), 봉인일 업로더, api.db 시간별 암호화 스냅샷, 집 복제본, 복구 연습 1회 | 업로더 유닛·타이머 추가 | 봉인 뒤 30분 안 업로드·목록 대조, 복구 연습에서 전 계정 감사 사슬 검증 통과 | 유닛 끔. 올린 자료는 남겨도 무해 |
| 3 | 본 VM을 만들고 복제본을 되살려 **그림자 가동**(DNS 안 바꿈, 수집기는 미사용 키로 쉬는 시간에만). 측정 | 없음 | 디스크 동기 쓰기 ≤ 2.6ms(집 실측값 이하), 저장소 M1·M2(주문 의도 p50 ≤ 4ms·p99 ≤ 10ms), 서빙 통합 M1~M8, 수집 키 연결·수신 30분 무손실(E9), 따뜻한 층 첫 읽기 ≤ 1초(E5) | VM 삭제 |
| 4 | 금요일 20:05 뒤: 서빙 정지 → 자료 최종 동기화(공용 자료·DB들·최근 30일 원본) → 수집 키 재발급·등록 IP 변경 → VM에서 수집·서빙 기동 → DNS 전환 → 일요일 05:15 뒤 수집 연결 확인 → 월요일 장전(08:00 전) 점검 | 서빙·수집 유닛 정지(지우지 않음) | 월요일 장 시작 30분: 수집 빈틈 0, 요청 p99 ≤ 40ms, 주문 의도 p99 ≤ 10ms. 5거래일 무사고 | 월요일 07:40 전: 집 서버 유닛 기동 + 등록 IP·DNS 되돌림(장부는 복제본을 집으로). 그 뒤는 3.3의 되돌릴 조건 |
| 5 | 집 서버 PC를 예비·보관 역할로: R2에서 밤마다 내려받기, 장부 복제 수신, 바깥 감시 | 유닛 교체 | 내려받은 한 벌이 목록과 일치 | — |

단계 1과 가입 상한: SQLite 설계 P6(가입 100 → 1,000)의 대역폭 측정은 1단계 뒤의 길(중계 VM)에서 잰다. 그 길이 그때의 실제 길이기 때문이다.

### 4.2 지금 바꿔 두면 이전이 쉬워지는 이음매

서빙 통합 설계 6절의 규칙(경로는 env의 절대 경로, A·B·C 자료 종류 표, 소켓 주소 타입 하나, 서빙은 B에 쓰지 않음, TLS는 서빙 밖, 클라이언트 IP 헤더 설정)은 **그대로 채택**한다. 이 설계가 (나)를 골랐으므로 그 6절에서 "만들지 않는다"가 확정되는 것과 새로 더할 것은 다음이다.

| 이음매 | 내용 | 어디 |
|---|---|---|
| 만들지 않음 확정 | 네트워크 탭(hub-tap 네트워크 전송), 읽기 쪽 입장권 전환, 공용 자료 동기화 | 서빙 통합 6.5·6.3 |
| 입구 묶음 | Caddyfile·유닛·설치 스크립트를 `deploy/entry/`로. 서빙 통합 deploy-3이 `deploy/multiuser/Caddyfile`을 지우는 대신 옮긴다. 넘겨줄 주소(상류)를 env로 받아 1단계(집으로)와 4단계(루프백으로)가 같은 파일을 쓴다 | deploy |
| 원본 저장소 두 뿌리 | `CollectedStore`가 "로컬 뿌리 + 따뜻한 뿌리(선택)"를 받는다. 지금 보관소 폴더(`TIKK_API_HOGA_ARCHIVE_DIR`)가 이미 두 번째 뿌리다. 따뜻한 뿌리를 "내려받아 채우는 캐시 폴더"로 일반화하면 읽는 코드는 그대로다 | crates/server/src/collected_store |
| 봉인일 목록 | 날짜 폴더에 파일별 크기·sha256 목록을 마감 때 같이 쓴다(`complete.json` 옆). 업로드 대조·집 내려받기·캐시 검증이 한 형식을 쓴다 | collector finalize |
| 보관 창 설정 | "로컬에 며칠 둘지"를 env로(지금은 지우지 않음). 지우는 코드는 "목록 대조가 끝난 날만"을 타입으로 강제 | collector |
| 호스트 무관 유닛 | 유닛·스크립트에 `/home/server` 같은 경로를 박지 않는다. 서빙 통합 deploy-1과 운영자 은퇴 infra 트랙의 유닛이 이 규칙을 따른다 | deploy |
| 측정 스크립트 | 공개 주소의 경유지·요청 지연 p50/p99·WebSocket 왕복을 재는 스크립트. 1단계 전후·ISP별로 같은 것을 돌린다 | scripts |
| 호스트 이름 | 코드에 `tikk.trading`을 박지 않는다(서빙 통합 6.4). 3단계 그림자 가동이 임시 이름으로 뜬다 | 이미 규칙 |

### 4.3 다른 설계와 충돌하는 곳, 바꿔야 할 것

| 대상 | 충돌 | 바꿀 것 |
|---|---|---|
| ADR 0059·0060 | "rt.·gw.·vault.는 Cloudflare를 지나지 않는다"가 현실과 다름. 공개 입구가 터널 하나라고 정함 | 새 ADR(가칭 0086): 공개 입구는 서울 원본의 TLS 종단이고 Cloudflare 터널은 비상 입구다. 0059·0060에 개정 줄. 서빙 통합 policy 트랙이 같은 파일을 고치므로 그 PR에 한 줄로 싣는다 |
| public-open-sqlite Q4·O1 | Litestream age 불가 | 3.3의 두 갈래(바깥은 시간별 age 스냅샷, 연속 복제는 집으로). 그 설계의 예비안과 같은 방향이라 O1 범위 안 |
| public-open-sqlite B-3 | 이전 대상이 "계정·장부만 VM"(B안) | 이전 대상을 "통째로 VM"으로 바꾼다. 조건(월 1회·10분·활성 200)은 유지하고 회선 60%·동시 300 초과를 더한다. 읽기 쪽 입장권 전환은 필요 없어진다 |
| public-open-sqlite B-2 | 엣지 규칙(로그인 시작 IP당 분당 10회)이 앞에 있다는 전제 | 1단계 뒤 평시에는 엣지 규칙이 없다. G1의 서버 안 한도가 먼저 착지해야 1단계를 한다 → **G1이 1단계의 앞 조건** |
| serving-consolidation X3·deploy-3 | Caddy를 없애고 TLS는 Cloudflare | 집의 Caddy 제거는 그대로. Caddyfile은 지우지 않고 입구 묶음으로 옮긴다. "입구층 = cloudflared 하나"는 "입구층 = 서울 Caddy, 예비 cloudflared"가 된다 |
| serving-consolidation Q7 | 터널 ingress를 대시보드에서 바꿈 | 그대로 하되 터널은 비상 입구로 남는다 |
| 운영자 은퇴 | 없음. 단계 B가 4단계의 앞 조건(vally-server 2.6GB와 운영자 DB를 옮기지 않기 위해) | 순서만 |
| 과거 자료 결정(2TB 증설, 다른 디스크 한 벌) | 없음. R2가 한 벌, 집이 한 벌 | 2단계가 2027년 2월 전에 끝나면 증설은 5단계의 집 보관용으로만 필요하다. 늦어지면 증설이 먼저다 |
| 배포(relay·deploy.json) | 대상 호스트가 서버 PC 하나라고 가정 | 4단계에서 대상 호스트를 VM으로. 3단계 그림자 가동 동안은 두 대상 |

## 5. 측정이 필요한 숫자 — 실험 설계

부하는 정해진 건수·단일 프로세스로만 건다(저장소 규칙). 계정·운영 변경이 필요한 것은 승인 뒤에 한다.

| 실험 | 재는 것 | 방법 | 필요한 승인 | 판정 |
|---|---|---|---|---|
| E1 통신사별 경유지 | SKB·LGU+·이동통신 3사에서 tikk.trading이 어느 거점으로 가나 | 각 회선의 기기에서 `https://tikk.trading/cdn-cgi/trace`를 열어 `colo=` 줄을 적는다(시간대 3번) | 없음(공개 주소) | 모두 ICN이면 문제는 KT 한정. 그래도 KT 점유율 때문에 1단계는 유지 |
| E2 요금제와 경유지 | Pro·Business에서 ICN이 되나 | 영역 요금제를 한 달 올리고 E1 반복 | Cloudflare 계정 변경(월 25달러) | ICN이 되면 방패 모드의 지연이 줄고 E8이 열린다. 추천안은 그대로 |
| E3 서울 입구 지연 | 사용자→서울 VM→집 왕복 p50·p99, 시세 추가 지연 | 1단계 VM을 DNS 전환 전에 임시 이름으로 열고 요청 1,000회·WebSocket 왕복 10분을 통신사별로 | VM 임대(하루 1달러 미만) | 4.1 단계 1 통과선 |
| E4 VM 디스크 | 동기 쓰기 지연, 저장소 M1·M2 | `dd oflag=dsync` 4KB × 300, `store_measure`(SQLite 설계 M1·M2) | VM 임대 | ≤ 2.6ms, 의도 p99 ≤ 10ms. 넘으면 다른 사업자·디스크 등급 |
| E5 R2 읽기·쓰기 | 서울 VM↔R2(apac): 하루치 1.8GB 업로드 시간, 3MB·30MB 파일 첫 바이트·전체 시간, 64KB 범위 읽기 100회 p50·p99 | 시험 버킷에 합성 parquet | R2 버킷 생성 | 파일 내려받기 ≤ 1초면 파일 단위 캐시로 확정. 범위 읽기가 5배 이상 빠르면 범위 읽기 검토 |
| E6 사용자당 송신 | 연결별 초당 바이트 분포 | 허브 통계에 연결별 송신 바이트 히스토그램(100명 단계) | 없음(코드) | 월 송신·동시 접속 상한·사업자 선택의 근거 |
| E7 집 회선 송신 | 집 회선 실제 송신 상한 | 장외에 정해진 크기 한 번 올리기 | 서버 PC에서 실행 | 1단계의 동시 접속 상한 = 상한의 60% ÷ E6 |
| E8 DO 팬아웃(조건부) | `apac-ne` 힌트로 DO가 ICN에 생기는 비율, 소켓 1,000개 방송 CPU | 시제품 Worker | Workers 유료(월 5달러), E2가 ICN일 때만 | 2.5의 재평가 조건 |
| E9 VM에서 수집 | VM 고정 IP로 수집 연결·30분 수신, 등록 IP를 둘 이상 둘 수 있는지 | 미사용 키로 수집기 쉬는 시간에(기존 실측 규칙) | 키 등록 변경 | 4단계 되돌리기 시간과 예비 구성 결정 |
| E10 사업자별 서울 왕복 | 후보 사업자 VM까지 통신사별 왕복 | E3과 같은 스크립트 | VM 임대 | 사업자 확정(Q4) |

지금 가진 실측과 추정의 경계: 경유지·요청 지연·서울 리전 왕복·자료 크기·프로세스 메모리·회선 수신량은 **실측**(표본 작음, KT만). 사용자당 송신량·VM 위 지연·비용·복구 시간은 **추정**이다.

## 6. 결정과 트랙

### 6.1 결정 필요 질문

| Q | 질문 | 권장 | 대안 |
|---|---|---|---|
| Q1 | 목표 구조 | **(나) 서울 VM 한 대(수집+서빙) + R2 + Cloudflare는 DNS·비상 입구** | (라) 집 유지 / (가) Cloudflare 네이티브 |
| Q2 | 1단계(입구만 서울로)를 통째 이사 조건과 무관하게 먼저 할지 | **한다.** 가입 상한 100 전, SQLite 설계 G1 착지 뒤 | 통째 이사 때 한 번에 / E2(요금제)부터 시험 |
| Q3 | 통째 이사 조건 | 기존 둘(장중 정지 월 1회·10분, 직결 활성 200) + 집 회선 60% + 동시 접속 300 초과. 하나라도 | 공개 전에 미리 이사 |
| Q4 | VM 사업자 | E10·E4 뒤 확정. 기준은 서울 왕복, 디스크 동기 쓰기, **초과 전송 단가**, 기본 DDoS 방어. 1단계는 가장 싼 서울 VM으로 시작 | 처음부터 한 사업자로 고정 |
| Q5 | 따뜻한 층 | R2 Standard, 힌트 apac, 봉인 원본 전부 + 옛 보관소. VM에는 최근 30거래일 | 전부 VM 디스크(월 약 90달러 추가, 블록 디스크 0.10/GB) |
| Q6 | 운영자 수집 키를 집 밖 VM에 두는 것 | 받아들인다(이사 때 재발급, env 600, 디스크 암호화, SSH는 tailnet만) | 수집기는 집에 남김(2.5의 iii, 네트워크 탭·동기화 필요) |
| Q7 | api.db 복제 | 바깥은 시간별 age 스냅샷(R2), 연속 복제는 집 서버 PC로 | Litestream 평문을 R2 기본 암호화에 맡김(Q4 결정과 어긋남) / age가 되던 옛 Litestream 고정 |
| Q8 | 로그인 시작에 Turnstile | 가입 1,000 단계에서 붙인다(무료). 100 단계는 서버 안 한도만 | 처음부터 / 안 붙임 |
| Q9 | 방패 모드 | 둔다. 켜는 것은 사람이(알림 뒤 수동) | 자동 전환 |
| Q10 | 집 서버 PC의 뒤 역할 | 예비 + 보관(2TB 증설 유지) + 바깥 감시 + 빌드 | 보관만 / 처분 |
| Q11 | 실험 E2(요금제 한 달 올려 보기) | 한다(25달러). 방패 모드 품질과 E8 판단에 쓴다 | 안 한다 |
| Q12 | 서버 PC를 유선으로 바꾸기 | 권한다(이사 전까지 수집이 무선에 달려 있다). 사용자 작업 | 그대로 |

참고(비차단): Cloudflare 영역의 현재 요금제를 조회하지 않았다. LA 경유는 요금제와 무관하게 실측한 사실이다. 운영자 은퇴 설계의 ADR 번호(0084)·서빙 통합(0085)에 이어 이 설계의 ADR은 0086(가칭)이다.

### 6.2 PR과 트랙 (구현은 승인 뒤)

| PR | 내용 |
|---|---|
| policy-1 | ADR 0086(공개 입구는 서울 원본, 터널은 비상), `docs/cloud.md`(구도·정책·단계·방패 모드 절차) |
| entry-1 | `deploy/entry/`: Caddyfile(상류 env), 유닛, 설치·확인 스크립트, 방화벽 규칙, `docs/cloud-entry.md` |
| entry-2 | 측정 스크립트(경유지·요청 p50/p99·WebSocket 왕복) + 통과선 판정 |
| warm-1 | 봉인일 목록(파일별 크기·sha256)을 마감 때 쓰기 + 검증 |
| warm-2 | 봉인일 업로더(목록 대조, 덮어쓰기 금지), 타이머 유닛, `docs/collector-warm.md` |
| warm-3 | `CollectedStore` 따뜻한 뿌리(내려받아 채우는 캐시, 용량 상한), 로컬 보관 창 |
| host-1 | `deploy/cloud/`: VM 준비(사용자·폴더·유닛·방화벽), 자료 동기화·복제본 되살리기 스크립트, `docs/cloud-host.md` |
| host-2 | 예행연습 절차와 측정 묶음(E4·M1·M2·서빙 M1~M8을 VM에서), 이사·되돌리기 점검표 |

| 트랙 | PR → step 순서 | 앞 step 의존 | touch-set(파일·glob) | 순차/병렬 |
|---|---|---|---|---|
| policy | 1 policy-1 | 서빙 통합 policy:1 뒤(ADR 번호·0059·0060 개정 줄은 그 PR에 실음) | `docs/adr/0086-*`, `docs/cloud.md` | 병렬 |
| entry | 1 entry-1 → 2 entry-2 | 1: 없음. 운영 1단계 실행은 public-open-sqlite guard:1 뒤 | `deploy/entry/**`, `docs/cloud-entry.md`, `scripts/entry-probe.py` | 순차, 다른 트랙과 병렬 |
| warm | 1 warm-1 → 2 warm-2 → 3 warm-3 | 1: 없음. 3: public-open-sqlite store:4·서빙 통합 seam:2 뒤(`crates/api/src/settings.rs` 겹침) | `crates/collector/src/finalize/**`, `crates/collector/src/warm/**`, `crates/collector/src/args.rs`, `crates/collector/src/main.rs`, `crates/collector/Cargo.toml`, `Cargo.lock`, `deploy/systemd/vally-warm-*`, `docs/collector-warm.md`, `docs/collector-store-format.md`, `crates/server/src/collected_store/**`, `crates/api/src/settings.rs` | 순차 |
| host | 1 host-1 → 2 host-2 | 1: 서빙 통합 deploy:1 뒤(유닛 이름). 2: warm:3 뒤 | `deploy/cloud/**`, `docs/cloud-host.md` | 순차, entry·warm과 병렬 |

- 이 작업 안의 트랙 사이 touch-set은 겹치지 않는다. policy.toml `[hot]` 공용 파일은 건드리지 않는다.
- 다른 작업과의 겹침은 둘이다: `Cargo.lock`·`crates/api/src/settings.rs`(public-open-sqlite store·guard, 서빙 통합 seam). warm:3을 그 뒤에 두어 순서로 푼다. `docs/collector-store-format.md`는 목록 형식 한 절만 더한다.

**승인 뒤 오케스트레이터가 실행할 선언**

```
python3 /home/dev/.gemini/antigravity-cli/skills/bolt/bolt.py plan --task cloud-architecture \
  --track policy:1 --track entry:2 --track warm:3 --track host:2 \
  --track-touch 'policy=docs/adr/0086-*' --track-touch policy=docs/cloud.md \
  --track-touch 'entry=deploy/entry/**' --track-touch entry=docs/cloud-entry.md --track-touch entry=scripts/entry-probe.py \
  --track-touch 'warm=crates/collector/src/finalize/**' --track-touch 'warm=crates/collector/src/warm/**' \
  --track-touch warm=crates/collector/src/args.rs --track-touch warm=crates/collector/src/main.rs \
  --track-touch warm=crates/collector/Cargo.toml --track-touch warm=Cargo.lock \
  --track-touch 'warm=deploy/systemd/vally-warm-*' --track-touch warm=docs/collector-warm.md \
  --track-touch warm=docs/collector-store-format.md --track-touch 'warm=crates/server/src/collected_store/**' \
  --track-touch warm=crates/api/src/settings.rs \
  --track-touch 'host=deploy/cloud/**' --track-touch host=docs/cloud-host.md \
  --track-after host:2=warm:3
```

다른 작업과의 순서(policy는 서빙 통합 policy:1 뒤, warm:3은 public-open-sqlite store:4와 서빙 통합 seam:2 뒤, host:1은 서빙 통합 deploy:1 뒤)는 원장의 작업 사이 선언(`--land-after`)이 step 단위를 받는지에 따라 오케스트레이터가 맞춘다.

### 6.3 코드가 아닌 운영 작업 (사용자 승인·수행)

| 순서 | 일 | 누가 | 앞 조건 |
|---|---|---|---|
| C1 | E1(통신사별 경유지 적기) | 사용자(폰으로 주소 열기) | 없음 |
| C2 | 서울 VM 임대(작은 것), tailnet 가입, E3·E10 | 사용자(결제)·오케스트레이터 | Q2·Q4 |
| C3 | DNS A 레코드 전환(1단계) | 사용자(Cloudflare 대시보드), **실행 전 확인** | entry-2 통과, guard:1 |
| C4 | R2 버킷·토큰·잠금, 예산 알림 | 사용자 | Q5, SQLite 설계 P3과 한 묶음 |
| C5 | 본 VM 임대, 예행연습(3단계) | 사용자·오케스트레이터 | host-2, S4, 단계 B |
| C6 | 통째 이사(4단계): 키 재발급·등록 IP 변경 포함 | 사용자·오케스트레이터, **실행 전 확인** | 조건 충족, C5 통과 |
| C7 | 처리방침에 호스팅 수탁자·국외 보관(R2)·방패 모드 문장 반영 | 사용자(운영 주체 값과 함께) | TODO.md 공개 전 필수 |

## 7. 출처

조사일 2026-12-07. 조사 에이전트가 직접 연 공식 문서다. "검색 요약"·"미확인"은 본문에 표시했다.

**Cloudflare**
- Containers: https://developers.cloudflare.com/containers/platform-details/limits/ · https://developers.cloudflare.com/containers/pricing/ · https://developers.cloudflare.com/containers/faq/ · https://developers.cloudflare.com/containers/concepts/placement/ · https://developers.cloudflare.com/changelog/post/2026-04-13-containers-sandbox-ga/
- Durable Objects: https://developers.cloudflare.com/durable-objects/platform/pricing/ · https://developers.cloudflare.com/durable-objects/platform/limits/ · https://developers.cloudflare.com/durable-objects/reference/data-location/ · https://developers.cloudflare.com/durable-objects/best-practices/websockets/ · https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/ · https://blog.cloudflare.com/sqlite-in-durable-objects/ · https://where.durableobjects.live/ (문서가 아닌 현황 사이트)
- D1: https://developers.cloudflare.com/d1/platform/limits/ · https://developers.cloudflare.com/d1/platform/pricing/ · https://developers.cloudflare.com/d1/best-practices/read-replication/ · https://developers.cloudflare.com/d1/configuration/data-location/
- Workers: https://developers.cloudflare.com/workers/platform/pricing/ · https://developers.cloudflare.com/workers/platform/limits/ · https://developers.cloudflare.com/workers/configuration/placement/ · https://developers.cloudflare.com/workers/languages/rust/ · https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/
- Hyperdrive·Queues: https://developers.cloudflare.com/hyperdrive/platform/pricing/ · https://developers.cloudflare.com/queues/platform/pricing/ · https://developers.cloudflare.com/queues/platform/limits/
- R2: https://developers.cloudflare.com/r2/pricing/ · https://developers.cloudflare.com/r2/reference/data-location/ · https://developers.cloudflare.com/r2/reference/consistency/ · https://developers.cloudflare.com/r2/platform/limits/ · https://developers.cloudflare.com/r2/buckets/bucket-locks/ · https://developers.cloudflare.com/r2/api/s3/api/ · https://developers.cloudflare.com/r2/reference/data-security/
- 입구·방어: https://developers.cloudflare.com/network/websockets/ · https://developers.cloudflare.com/cloudflare-one/account-limits/ · https://developers.cloudflare.com/spectrum/ · https://developers.cloudflare.com/waf/rate-limiting-rules/ · https://developers.cloudflare.com/waf/custom-rules/ · https://developers.cloudflare.com/turnstile/plans/ · https://developers.cloudflare.com/cloudflare-one/traffic-controls/egress-policies/dedicated-egress-ips/
- 요금·약관·알림: https://www.cloudflare.com/plans/ · https://www.cloudflare.com/service-specific-terms-application-services/ · https://developers.cloudflare.com/billing/manage/budget-alerts/ · https://developers.cloudflare.com/billing/manage/spend-management/
- 개인정보: https://www.cloudflare.com/cloudflare-customer-dpa/ · https://www.cloudflare.com/gdpr/subprocessors/ · https://developers.cloudflare.com/data-localization/region-support/
- 한국 경유 보고(커뮤니티, 검색 요약만): https://community.cloudflare.com/ 의 2025~2026 글 다수. 공식 입장 미확인

**그 밖**
- Litestream: https://litestream.io/reference/config/ · https://litestream.io/guides/s3-compatible/
- AWS Lightsail 전송량·초과 단가: https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-faq-data-transfer-allowance.html (번들 월액은 가격 파일의 시간 단가를 환산한 추정)
- Oracle 무료 구간: https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm · https://www.oracle.com/cloud/networking/pricing/
- Vultr 플랜·리전(공개 API): https://api.vultr.com/v2/plans · https://api.vultr.com/v2/regions
- Fly.io 리전(서울 없음): https://fly.io/docs/reference/regions/
- 개인정보 보호법 제28조의8: https://www.law.go.kr/ (원문 직접 확인 못 함, 비공식 미러로 읽음. 판본 대조 필요)

**이 저장소**
- `handoffs/serving-consolidation/design.md`(브랜치 bolt/serving-consolidation), `handoffs/public-open-sqlite/design.md`(브랜치 bolt/public-open-sqlite), ADR 0059·0060, ADR 0082·0083(브랜치 bolt/direct-feed-policy-opus), `docs/feed-hub.md`, `docs/shared-reads.md`, `docs/public-operations.md`, `TODO.md`
