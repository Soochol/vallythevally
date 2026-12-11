# 백엔드·프론트엔드 아키텍처 제안

기준: `refactor/web-api-no-features` (f78651831), 2026-12-12. 이미 정한 결정(ADR 0043·0082~0088: 수집기 단일 작성자, 사용자 PC 직결, 서버 주문 장부, SQLite 한 파일, 운영자 서버 퇴역)은 바꾸지 않는다. 이 문서는 그 결정들이 **코드 구조에 아직 반영되지 않은 곳**을 정리하는 제안이다. 첫 축은 성능이다.

## 1. 한 줄 결론

런타임 구조(프로세스·평면·자료 흐름)는 이미 맞다. 어긋난 것은 **컴파일 단위와 의존 방향**이다.

- 백엔드: 퇴역할 프로세스의 크레이트 `server`(약 23.6만 줄)가 사실상 공용 라이브러리라서 `api`·`collector`·`feed-ingest`·`feed-hub`·`shared-reads`·`rest-pool`이 모두 그 위에 선다.
- 프론트엔드: 계층이 이름으로만 있고 방향이 강제되지 않는다. `stores → features` 26건, `persist → features` 12건, `gateway → features` 9건 같은 역방향이 있다. 시작 번들 크기는 다시 재야 한다(`web/dist`는 2026-11-28 빌드로 낡았고 그때 진입 청크는 JS 2.59MB였다).

## 2. 지금 구조 (확인한 사실)

### 프로세스

| 프로세스 | 역할 | 상태 |
|---|---|---|
| `collector supervise` + 자식(`collect`·`shared`·`query`), `screener`·`etf`·`financials`·`history` 서비스 | 증권사에 붙는 유일한 서버 쪽 프로세스. 공용 자료를 파일·DuckDB 사본·SQLite로 쓴다 | 유지 |
| `feed-hub`(+`feed-ingest` 한 프로세스) | 수집기 탭 소켓을 받아 이진 프레임(v2, 머리 16바이트)으로 재분배. 비밀값 없음 | 유지 |
| `tikk-api` | 정문. 로그인·세션·문서·주문 장부·공용 읽기(`shared-reads`). SQLite 한 파일, 쓰기 작업자 하나 | 유지 |
| `vally-server` | 옛 1인용·운영자 서버 | 퇴역 진행(ADR 0087) |
| 브라우저/Tauri | UI + 금고 출처 엔진 워커(WASM `direct-engine`)가 주문·계좌·내 실시간 직결 | 유지 |

### 크레이트 의존 (dev 제외)

```
domain, contract, hoga-format, hub-tap, setup, service-env, pattern      ← 잎
broker-core → kiwoom-core, kis-core → direct-engine → engine-wasm         ← sans-IO 코어 (좋음)
indicators, script → backtest, journal-core, accumulate-core             ← 계산 코어 (좋음)
server  → 위 거의 전부 + account-server                                   ← 23.6만 줄
api, collector, feed-ingest, feed-hub, shared-reads, rest-pool → server  ← 문제
```

다른 크레이트가 `server`에서 실제로 쓰는 모듈(`server::<모듈>` 참조 횟수):

| 쓰는 쪽 | 주로 쓰는 것 |
|---|---|
| collector | `shared_data` 93, `kiwoom` 84, `clock` 46, `config` 28, `api` 28, `screener` 27, `collected_store` 21, `market_source` 19, `kis` 18 |
| rest-pool | `kiwoom` 39 |
| api | `script_assist` 20, `api` 16, `shared_reads` 11 |
| shared-reads | `quote_minutes`·`saved_bars`·`calendar`·`screener`·`pattern_run`·`financials` 등 소량 |
| feed-ingest | `market_source` 7, `market`·`clock` 3 |
| feed-hub | `clock` 1 |

### 웹

- `web/src` 최상위: `api`·`lib`·`stores`·`persist`·`layout`·`chart`·`feed`·`gateway`·`vault`·`vault-client`·`public-mode`·`journal`·`accumulate-engine`·`wasm`·`features`(약 90개 폴더).
- 좋은 것: 계약 타입 생성(`api/generated`), 실시간은 SharedWorker(`tikk-feed`·`tikk-gateway`·금고 엔진), 지표·호가 복기·저널은 전용 Worker, 창 종류는 닫힌 표(`layout/kinds.ts`).
- 계층 강제는 `api/importBoundary.test.ts` 하나(`api`·`lib` → `features` 금지)뿐이다.
- 코드 분할: 창 16종은 `features/workspace/contents.tsx`의 `lazyWindow`로 지연 로드하고 차트·관심종목·스크리너만 정적이다. Vite 입력은 `index.html`·`vault.html` 둘, 청크 설정 없음. `persist`·`stores`가 창 폴더를 정적으로 가져와 지연 경계가 새는지는 재지 않았다.

## 3. 백엔드 제안

### B1. `server` 크레이트를 해체해 의존 방향을 뒤집는다 (가장 큰 것)

`vally-server` 프로세스가 퇴역해도 크레이트는 남아 모든 실행 파일이 23.6만 줄을 끌고 간다. 빌드 시간, 증분 컴파일 범위, worktree `target` 크기(디스크 문제의 뿌리), "이 프로세스가 무엇을 할 수 있나"의 경계가 모두 여기서 나빠진다.

목표 층:

```
L0 어휘      domain · contract · hoga-format · hub-tap · setup · service-env
L1 코어      broker-core · kiwoom-core · kis-core · direct-engine        (sans-IO)
             indicators · script · backtest · pattern · journal-core · accumulate-core
L2 플랫폼    market-time   ← server::{clock, calendar, kst}
             shared-data   ← server::shared_data (형식·읽기·쓰기)
             broker-io     ← server::{kiwoom, kis, market_source} + rest-pool (tokio·reqwest 쪽)
L3 자료 기능  screener-store · collected-store · quote-minutes · financials-store · etf-book · market-overview
L4 서비스    shared-reads(HTTP 읽기) · account(account-server 흡수분) · script-assist
L5 실행 파일  tikk-api · feed-hub · collector            (vally-server는 단계 B 뒤 삭제)
```

규칙 셋:

1. 실행 파일 크레이트(L5)는 누구에게도 의존받지 않는다. `cargo metadata`로 검사하는 시험 하나로 강제한다.
2. 증권사에 접속하는 코드(`broker-io`)를 링크하는 것은 `collector`뿐이다. `tikk-api`·`feed-hub`가 증권사 클라이언트를 링크조차 하지 않으면 "서버는 사용자 키를 받지 않는다"(ADR 0082)가 타입·링크 수준에서 참이 된다. 예외는 지금 있는 운영자 REST 키 시세 경로(`MarketReads`)이고, 이것도 수집기 조회 풀 소켓으로 옮기면 예외가 없어진다.
3. `shared-reads`의 `OverviewHost`·`EtfHost` 같은 "옛 `AppState`와 새 `Reads` 둘 다 구현" 일반화는 `vally-server` 삭제와 함께 구체 타입으로 접는다.

순서는 **빼기 먼저**: 단계 B(프로세스 정지) → `server`에서 운영자 전용 모듈(`trading`·`account`·`ws`·`http`·`public`·`engine_host` 등) 삭제 → 남은 것을 위 표대로 이름만 옮김. 삭제 전에 쪼개면 죽을 코드를 옮기는 일이 된다. 먼저 해도 되는 것은 참조가 가장 많고 독립적인 `market-time`·`shared-data`·`broker-io` 셋이다.

### B2. 자료 평면: "단일 작성자 → 불변 판 → 메모리 교체"를 유일한 규칙으로

지금도 이 모양이다(파일 rename, DuckDB 사본, `stat` 폴링 뒤 메모리 판 교체). 제안은 통일과 요청 경로 단축이다.

- **응답을 판마다 한 번만 만든다.** 순위·시장 개요·히트맵 보드처럼 계정과 무관한 응답은 판이 바뀔 때 직렬화+압축한 바이트를 만들어 두고, 요청은 바이트와 `ETag`만 낸다. 사용자 수가 늘어도 CPU가 판 수에만 비례한다. 지금 `api`·`server`에 ETag 처리는 있으나 어느 경로까지 적용됐는지는 확인하지 않았다.
- **판 교체는 잠금 없는 포인터 교체**(`ArcSwap`류)로. 워크스페이스에 `ArcSwap` 사용은 없다. 읽기 경로의 `RwLock`이 실제 병목인지는 측정이 먼저다.
- **형식 버전 규칙을 `shared-data` 한 곳에.** "읽는 쪽은 현재 판과 직전 판을 받는다"(스크리너 사본에만 있는 규칙)를 모든 종류에 적용해, 서버 즉시 배포와 수집기 마감 뒤 교체가 어긋나도 깨지지 않게 한다.
- 저장소는 늘리지 않는다: 계정·문서·장부는 SQLite(ADR 0084), 분석은 DuckDB 사본, 실시간·당일은 파일+메모리. Postgres·Redis·메시지 큐는 서버가 한 대인 동안 얻는 것이 없다.

### B3. 실시간 평면

- 수집기 → (Unix 소켓 `hub-tap-v1`) → `feed-ingest` → `feed-hub` → 이진 프레임. 이 경로는 그대로 둔다. 수집기 쓰기 경로가 허브 때문에 느려지지 않는다는 조건(ADR 0082)이 핵심이다.
- `feed-hub`가 `server`에서 쓰는 것은 `clock` 하나뿐이라 B1의 `market-time`만 나와도 `server` 의존이 끊긴다. `feed-ingest`는 `market_source`·`market` 정리가 필요하다.
- 확장은 수직(코어 고정·연결당 상한 줄) 먼저, 그다음 `tikk-feed@` 인스턴스를 탭 소켓에 여럿 붙이는 수평. 허브에 상태 공유가 없으므로 설계 변경 없이 된다.

### B4. `tikk-api`

- 이 프로세스의 책임을 넷으로 고정: ①로그인·세션·기기 키 ②문서 ③주문 장부 ④공용 읽기 마운트. 운영(`ops`)은 읽기 전용(ADR 0087).
- ④는 B2의 미리 만든 바이트를 내는 얇은 층이 되고, 계정이 필요한 것(히트맵 테마 문서, 읽기 한도)만 핸들러에서 합친다.
- 쓰기 작업자 하나·묶음 커밋은 유지. 여러 대로 늘릴 필요가 생기면 먼저 ④를 별도 프로세스로 떼는 것이 싸다(상태가 파일뿐이라 복제가 자유롭다). ①~③은 끝까지 한 대로 둔다.

### B5. 수집기

8.1만 줄로 두 번째로 크지만 프로세스 격리(감독 데몬·자식·`PR_SET_PDEATHSIG`)가 이미 경계 노릇을 한다. B1에서 `broker-io`·`shared-data`·`screener-store`가 나오면 수집기는 "일 실행기 + 일 목록"으로 줄어든다. 따로 쪼개는 것은 권하지 않는다.

## 4. 프론트엔드 제안

### F1. 계층을 넷으로 정하고 방향을 시험으로 강제한다

```
L0 kernel     lib · api(generated, http, queries) · wasm · shell(Tauri 다리) · session(public-mode의 상태 쪽)
L1 runtime    feed · direct(지금의 gateway) · vault-client · persist · stores · layout
L2 engines    chart · journal · replay-core · accumulate-engine        (React 없이 도는 것)
L3 features   창(windows/*) · 페이지(pages/*) · 휴대폰(phone/*) · 공용 UI(ui/*)
L4 app        App · public-mode(화면 쪽)
```

아래 층은 위 층을 가져오지 않는다. 지금 고쳐야 할 역방향(비시험 코드 import 수):

| 역방향 | 건수 | 고치는 법 |
|---|---|---|
| `stores → features` | 26 | 타입·순수 함수를 `stores`나 `lib`로 내림 |
| `persist → features` | 12 | 같음 |
| `gateway → features` | 9 | `features/order/unresolved`의 장부 울타리는 runtime 것이다. `direct/`로 옮김 |
| `chart → features` | 14 | 차트는 engine. 필요한 UI는 주입 |
| `public-mode → features` | 37 | `public-mode`를 둘로 가른다. 화면은 L4(정방향), 세션·모드 상태는 L0 `session/`으로 내려 `api → public-mode` 10건을 없앰 |
| `lib → api` 57, `api → stores` 11 | | `lib`와 `api`를 L0 한 층으로 보고, `api → stores`는 이번 브랜치처럼 구독 방향을 뒤집음 |

지금 브랜치의 `importBoundary.test.ts`를 층 표 하나를 읽는 시험으로 일반화하면 규칙이 문서가 아니라 구조가 된다. 허용 목록(남은 위반)을 파일에 두고 줄어들기만 하게 한다.

### F2. `features` 90개를 종류로 묶고 창을 플러그인 단위로

- `features/windows/<kind>`: `layout/kinds.ts`의 닫힌 표 한 줄 = 폴더 하나 = 지연 로드 청크 하나. 폴더는 `{ spec, Component(lazy), settings schema }`만 내보낸다.
- `features/pages/<route>`, `features/phone/*`(지금 `phone-*` 12개), `features/ui`(대화상자·토스트·아이콘·오버레이).
- feature끼리는 직접 가져오지 않고 L1(`stores`·`layout` 연동 색)로만 만난다. feature 간 import 그래프는 이번에 재지 않았다. 옮기기 전에 재서 상호 참조 쌍부터 푼다.

### F3. 시작 성능: 번들을 쪼갠다

2026-11-28 빌드의 진입 청크는 2.59MB(JS)·610KB(CSS)였다. 지금 값과 구성은 재지 않았다. 아래는 측정 뒤에 고를 후보다.

- 창 종류·페이지·휴대폰 셸을 `lazy` 경계로. F2의 폴더 규칙이 그대로 청크 경계다.
- 무거운 의존(`@codemirror/*`, 백테스트·저널·유사 패턴)은 그 창 청크에만.
- 저장된 레이아웃에 있는 창 종류는 부팅 때 `modulepreload`로 미리 받는다. 첫 그림은 빨라지고 창 여는 지연은 생기지 않는다.
- 데스크톱/휴대폰 셸은 서로의 코드를 받지 않는다(ADR 0081).
- 목표 수치는 측정 뒤에 정한다. 먼저 번들 분석기로 2.59MB의 구성을 본다.

### F4. 상태의 주인을 셋으로 고정

| 종류 | 주인 | 규칙 |
|---|---|---|
| 서버 스냅샷(REST) | TanStack Query | zustand에 복사하지 않는다 |
| 실시간 스트림 | 워커 → 종목·채널 키의 외부 저장소 | 행 컴포넌트가 선택자로 직접 구독, React 트리로 흘리지 않음. 그리기는 프레임당 한 번으로 접음(`useFrameFold`를 표준으로) |
| 문서(레이아웃·관심종목·설정) | `persist` + zustand | 서버 문서가 진실, 낙관적 반영 + 버전 |

`stores/`의 40여 개를 이 표로 분류해 실시간 캐시(`quoteBook`·`viBook`·`whaleBook`·`watchQuote` 등)를 `feed` 쪽 저장소 하나의 규약으로 모은다. 주문 장부는 이미 "버전 있는 스냅샷 통째 교체"(ADR 0083)이고, 이것을 계좌·잔고에도 같은 모양으로 쓴다.

### F5. 워커 경계

- `gateway/`는 게이트웨이 퇴역(ADR 0085) 뒤에도 이름과 SharedWorker(`tikk-gateway`)가 남아 직결 호출을 실어 나른다. `direct/`로 이름을 바꾸고 죽은 경로(`closed.ts`류)를 지운다. 무엇이 실제로 죽었는지는 확인하지 않았다.
- 워커 메시지는 전부 `contract`에서 생성한 타입 + 버전. 탭은 그리기만 하고, 파싱·정규화·접기는 워커에서 끝낸다.
- 금고 출처(`vault.html`)는 지금처럼 별도 진입점·별도 번들로 두고 앱 코드(`features`·`stores`)를 가져오지 않게 F1 시험에 넣는다(`vault → features` 1건, `vault → api` 87건 중 계약 타입 외의 것).

### F6. 데스크톱

ADR 0086대로 셸은 로그인·한투 다리·업데이트만. 웹과 다른 화면 코드를 두지 않는다. 셸 다리는 L1 `runtime`의 포트 하나(`appBridge`) 뒤에 숨겨 features가 Tauri를 모르게 한다.

## 5. 순서

| # | 일 | 얻는 것 | 선행 |
|---|---|---|---|
| 1 | 웹 층 표 + 일반화한 경계 시험(허용 목록 포함) | 역방향이 더 늘지 않음 | 지금 브랜치 |
| 2 | 번들 분석 → 창·페이지 `lazy` 분할 | 첫 로드 | 없음 |
| 3 | `market-time`·`shared-data`·`broker-io` 추출 | `feed-hub`·`rest-pool`이 `server`에서 떨어짐 | 없음 |
| 4 | 운영자 서버 단계 B → `server` 운영자 모듈 삭제 | 죽은 코드 제거 | 퇴역 일정 |
| 5 | `server` 나머지 L3·L4로 이름 옮김, 실행 파일 의존 시험 | 빌드 범위·경계 | 4 |
| 6 | 판별 미리 만든 응답 바이트 | 사용자당 CPU 0에 가깝게 | 측정 |
| 7 | 웹 역방향 허용 목록 0, `features` 재배치, `gateway → direct` | 구조 완결 | 1 |

1·2·3은 서로 독립이라 함께 갈 수 있다.

## 6. 하지 않는 것

- 마이크로서비스·메시지 큐·Postgres·Redis: 서버 한 대, 작성자 하나인 동안 홉과 운영만 는다.
- 서버 쪽 주문·사용자 키 경로 되살리기(ADR 0085).
- 프레임워크 교체(React·zustand·TanStack Query·lightweight-charts 유지), SSR.
- 트레이트 객체 기반 증권사 추상화(ADR 0080의 닫힌 열거형 유지).

## 7. 확인하지 않은 것

- 모듈·폴더별 줄 수와 feature 간 import 그래프(조사 중단).
- `web/dist`가 최신 빌드인지, 2.59MB의 구성.
- 공용 읽기 경로의 실제 병목(직렬화·잠금·압축 중 무엇인지). B2의 두 항목은 측정 뒤에 정한다.
- `gateway/` 안에서 실제로 죽은 코드 범위.
