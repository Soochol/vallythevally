# 증권사 능력별 건강 상태와 증거 창 판정

상태: **승인됨(2026-12-08, 사용자가 Q1~Q8 모두 권장안으로 결정. 6절).** core 트랙 1단계(판정 기계 확장·타입·ADR 0089·용어)는 구현됐다. ADR 번호는 그 사이 0088이 다른 ADR에 쓰여 0089로 정했다. 아래 5절 선언 명령은 실행한 그대로 남긴다.

2026-12-08 09:37 사건을 계기로 한 구조 재설계다. core 트랙 첫 PR이 이 문서의 3절과 6절을 ADR 0089로 옮기고 [ADR 0078](../adr/0078-kiwoom-upstream-down-is-a-gate-that-heals-itself.md)의 해당 항목을 고친다. 최소 완화(`kiwoom-502-gate`)는 따로 진행 중이며 이 제안의 0단계로 본다.

## 1. 사건

09:37:38 `ka10004` 한 건이 HTTP 502(HTML 138바이트)로 답했다. 판정표가 `(Phase::Market, UpstreamDown) => p(Never, Outage)`라서 공유 관문이 34초 닫혔고 그동안 모든 조회가 나가지 않았다. 실시간 소켓은 한 번도 끊기지 않았고 수집기도 정상이었다. 웹은 `upstream_maintenance` 응답 하나로 "실시간 시세가 잠시 멈췄습니다 … 실시간 호가·주문은 잠시 쉽니다" 배너를 띄웠다.

## 2. 진단 확인

오케스트레이터가 본 다섯 가지를 코드로 확인했다. 둘은 그대로 맞고, 셋은 고쳐야 정확하다.

| # | 진단 | 판정 | 근거 |
|---|---|---|---|
| 1 | 응답 1개가 곧 전체 판정 | **절반만 맞다** | 증거 창 판정은 이미 있다(`broker-core/src/health.rs` `REST_POLICY`: 45초 안 증인 둘). 그런데 이 판정은 알림·운영자 경로·소켓 재연결 간격에만 쓰이고, 요청을 막는 관문은 판정을 묻지 않는다. `server/src/kiwoom/rest.rs:1577` `settle`이 `Stop::Outage`를 보면 첫 응답에서 바로 `close_gate`를 부른다. 09:37에 `BrokerHealth`는 Suspect까지만 갔는데 관문은 닫혔다. 문제는 "판정이 없다"가 아니라 "막는 장치와 화면이 판정이 아닌 응답 하나를 따른다"이다 |
| 2 | 차단기가 여러 벌 | **맞다(목록 수정)** | 아래 2.1 |
| 3 | 조회·실시간·주문이 한 불리언 | **맞다(더 나쁘다)** | 서버는 이미 실시간 상태를 따로 내려준다(`ConnectionStatus.realtime`: live·reconnecting·halted·notConnected). 배너는 이것을 보지 않고 REST 사유로 "실시간이 멈췄다"고 말한다(`web/src/api/http.ts:255`, `upstreamOutage.ts:179`). "주문은 잠시 쉽니다"도 사실이 아니다. `outageStore`가 멈추는 것은 잔고·주문 목록 폴링뿐이고(`useOrderData.ts:108`, `useAccountBalance.ts:91`) 주문 전송은 막지 않는다 |
| 4 | 한 api_id 실패가 전체를 막음 | **맞다** | 관문이 닫히면 `fail_queued`가 대기 중인 모든 시세 요청을 같은 오류로 끝낸다(`rest.rs:1264`). 수집기 조회 풀은 차선마다 대기열이 달라 한 차선만 식는다. 단일 서버(운영자·사용자 PC `vally-server`)는 전체가 멈춘다 |
| 5 | 공용 crate라 직결·공개 피드도 같은 반응 | **틀린 부분이 있다** | 관문은 `kiwoom-core`가 아니라 `server` crate에 있고 `rest-pool`·`collector`가 그것을 쓴다. 직결 엔진(`direct-engine`)은 관문이 아예 없고 `policy()`도 부르지 않는다. 그런데 화면 반응은 같다. `kiwoom_code`가 UpstreamDown·Transient·Protocol을 모두 `BrokerUnavailable`로 바꾸고(`kiwoom-core/src/classify.rs:13`), 웹이 그것을 `upstream_maintenance`로 바꿔(`web/src/gateway/bars.ts:21`) 같은 배너가 뜬다. 공개 피드(`feed-hub`)에는 상류 장애 처리가 없다. 수집기 스트림을 다시 나눌 뿐이라 영향이 없다 |

### 2.1 지금 있는 장치

| 장치 | 위치 | 닫는 기준 | 여는 기준 |
|---|---|---|---|
| 공유 관문 | `server/src/kiwoom/rest.rs` | UpstreamDown 응답 1건(즉시), Transient·RateLimit는 요청 재전송 예산 소진 뒤 | 30초→1분→2분→5분 뒤 확인 요청 1건 |
| 경로 관문·경로 멈춤 | 같은 파일 | Unknown·Protocol 1건(TR 단위) | 시간 또는 사람 |
| 차선 차단기 | `rest-pool/src/breaker.rs` | Transient·UpstreamDown 연속 3회, 분당 한도 초과 10회 초과, 또는 차선 관문 닫힘 | 60초 또는 관문 시각 |
| 증권사 상태 | `broker-core/src/health.rs` | 45초 안 증인 둘 | 확인 성공 뒤 2분 무장애 |
| 수집기 감시 | `collector/src/query/health.rs` | 위 기계에 차선을 증인으로 넣음 | 같음 |
| 한투 REST | `server/src/kis/rest.rs` | 관문 없음. 아래 2.2-가 | 없음 |
| 직결 엔진 | `direct-engine/src/engine/{reads,orders}.rs` | 장치 없음. 실패마다 오류 코드 | 해당 없음 |
| 웹 | `web/src/features/status/outageStore.ts` | `upstream_maintenance` 1건 또는 저장 봉 1쪽 | 상류 경로 성공 1건, 또는 최대 300초 |

차선 차단기는 차선의 공유 관문 위에 한 겹 더 얹혀 있다. 한 실패가 두 번 세어진다.

### 2.2 빠져 있던 것

- **가. 한투는 5xx 한 번에 그 경로가 재시작 전까지 멈춘다.** `kis-core/src/error.rs:152`는 HTTP 200이 아니고 코드가 없는 응답을 `Unknown`으로 보고, `Unknown`의 정책은 `HaltPath`다. `server/src/kis/rest.rs:442`가 `stopped`에 넣고, 이 표에서 빼는 코드는 없다. 키움이 ADR 0078 이전(12-05)에 겪은 것과 같은 결함이다. 한투에는 상류 장애 범주 자체가 없다.
- **나. 실시간 건강 판정이 없다.** `STREAM_POLICY`는 정의만 있고 쓰는 곳이 없다. 거꾸로 소켓 재연결 간격은 REST 판정을 본다(`stream.rs`의 `outage_backoff`). 조회 판정이 실시간 동작으로 새어 들어간다.
- **다. 증거의 세기를 가리지 않는다.** HTTP 200 점검 HTML(강한 증거)과 502 한 건(게이트웨이 한 대의 순간 실패일 수 있는 약한 증거)이 같은 범주다.
- **라. 증인의 뜻이 프로세스마다 다르다.** 서버는 TR이 증인이고 수집기는 차선이 증인이다.
- **마. 정기 단절 시간표를 쓰지 않는다.** 07:50~07:55의 예정된 실패도 P1 알림과 배너가 된다.
- **바. `upstream_maintenance` 한 사유에 원인 다섯이 섞여 있다.** 닫힌 관문, 상류 장애로 닫힌 연결, 직결 엔진의 `BrokerUnavailable`, 저장 자료 대체, 그리고 조회 풀 소켓에 닿지 못한 경우(우리 쪽 장애)다. 마지막은 ADR 0078 본문 기준이며 구현 단계에서 다시 확인한다.
- **사. 회복이 한 건으로 뒤집힌다.** 웹은 성공 1건에 배너를 지우고 실패 1건에 다시 띄운다.

## 3. 목표 모델

### 3.1 낱말

| 낱말 | 뜻 |
|---|---|
| 능력(`Capability`) | `Stream`(실시간 수신), `Query`(조회), `Trade`(주문 전송) |
| 범위(`HealthScope`) | 증권사 + 키. `Trade`는 계좌까지. 수집기 풀은 키마다 한 범위 |
| 증거(`Evidence`) | 증인, 결과(`Served` 또는 `Fault`), 세기(`Strong`·`Weak`), 시각 |
| 능력 상태(`CapState`) | `Ok`·`Degraded`·`Down`·`Paused`·`Unknown` + 시작 시각 + 다음 확인 시각 + 원인 |
| 원인(`HealthCause`) | `Upstream`·`Scheduled`·`Limited`·`Auth`·`Ours`. 증권사 이름은 없다 |

코드에서 능력의 타입 이름은 `HealthCapability`다. `broker-core::capability`(주문 종류, `TradingCapabilities`)와 다른 개념이다.

`Degraded`는 일부 경로만 실패하는 상태이고 전역 표시를 하지 않는다. `Paused`는 정기 단절 시간 안의 실패다. `Unknown`은 증거가 아직 없는 상태다.

### 3.2 판정은 한 곳

`broker-core::health`의 기계를 넓혀 (범위, 능력)마다 하나씩 둔다. 지금 기계가 가진 증인·유예·확인 대기·회복 유예·뒤집힘 고정은 그대로 쓴다. 증권사 어댑터(`kiwoom-core`, `kis-core`)는 응답을 `Evidence`로 바꾸는 일만 한다. 관문·차선 차단기·화면은 판정을 읽기만 한다.

조회(`Query`) 규칙의 첫 값이다. 그림자 기간 기록으로 조정한다.

| 증거 | 결과 |
|---|---|
| 약한 실패 1건 | 그 요청만 300~800ms 뒤 한 번 다시 보낸다. 관문은 닫지 않는다. 상태는 그대로 |
| 같은 증인이 20초 안에 성공 없이 연속 3회 실패 | 그 TR만 경로 관문(5초→15초→30초). 상태는 `Degraded` |
| 강한 실패 1건, 또는 20초 안에 서로 다른 증인 둘 | `Down`. 이때만 공유 관문을 닫는다. 대기는 지금과 같다(30초→1분→2분→5분, ±20%) |
| 확인 요청 성공 | 관문을 열고 2분 무장애 뒤 `Ok`. 그 사이 화면에는 `Ok`로 보인다 |

- 강한 증거: 점검 HTML, 빈 본문, JSON이 아닌 글, HTTP 503. 약한 증거: HTTP 502·504 한 건, 시간 초과, 끊긴 본문.
- 공유 관문을 첫 실패에 닫지 않으므로 다른 TR이 계속 나가고, 진짜 장애라면 몇 초 안에 둘째 증인이 생긴다. 지금 45초 유예는 "관문이 닫혀 다른 증인이 없다"는 사정 때문에 길었다.
- `Down` 뒤의 불변식은 ADR 0078 그대로다. 한 키가 5분에 한 건 넘게 보내지 않는다. `Down` 전에 더 나가는 요청은 TR마다 재전송 1건과 연속 3회까지다.
- 주문 쓰기는 지금처럼 다시 보내지 않고 관문도 닫지 않는다.

실시간(`Stream`)은 소켓 자신의 증거만 본다. 연결됨 + 마지막 수신이 침묵 한도(30초) 안이면 `Ok`, 재연결 중이면 `Down`이다. REST 결과는 넣지 않는다. 재연결 간격을 늘리는 근거도 소켓 핸드셰이크 실패로 바꾼다.

주문(`Trade`)은 주문 TR 자신의 증거, 인증 상태, 세션 상태만 본다. 조회가 `Down`이어도 주문은 `Down`이 아니다.

### 3.3 정기 단절 시간표

증권사마다 `ScheduledWindows`를 `broker-core`에 둔다(키움: 월~토 07:50~07:55, 일 05:00~05:15, 앞뒤 60초 여유). ADR 0078이 버린 "시간표로 미리 닫기"는 하지 않는다. 시간표는 관측된 실패에 붙이는 이름표로만 쓴다.

- 창 안의 실패는 `Down` 대신 `Paused`다. 관문 동작은 같다. P1 알림을 보내지 않고 화면 배너도 띄우지 않는다.
- 창이 끝나면 확인 대기를 처음 칸으로 되돌려 바로 확인한다.
- 창이 끝나고 유예(2분)가 지나도 실패하면 보통 `Down`으로 넘어간다.
- 시간표가 틀려도 손해는 알림 한 번 늦는 것뿐이다.

### 3.4 내려주기

판정한 쪽이 `HealthSnapshot`을 만들어 내려주고 화면은 표시만 한다.

```
HealthSnapshot { seq, at, sources: [SourceHealth] }
SourceHealth   { source: Shared | Own { key, account? }, stream, query, trade: CapState }
CapState       { state, since, retryAt?, cause }
```

- 서버 경로: 상태가 바뀔 때와 접속 인사(hello) 때 기존 WebSocket으로 보낸다. 주기 전송은 없다.
- 직결 경로: 같은 판정 기계가 직결 엔진(WASM) 안에서 키마다 돌고 엔진 이벤트로 낸다. 사용자 PC의 연결은 서버가 볼 수 없으므로 "서버가 판정"은 "요청을 보낸 쪽이 판정"으로 읽는다.
- 조회 풀 → tikk-api → 브라우저 구간의 `x-tikk-source-health` 머리글은 프로세스 사이 전달용으로만 남긴다.
- 공개 응답에는 증권사 이름을 싣지 않는다. 운영자 경로만 싣는다.
- 요청 오류의 사유(`upstream_maintenance`)는 그 칸의 오류 문구에만 쓴다. 전역 배너와 폴링 멈춤은 스냅샷에서만 나온다. `outageStore`의 추정(`reportOutage`·`noteServed`·`clearOutage`)은 지운다.

### 3.5 화면 문구

증권사 이름, "점검", "장애"를 쓰지 않는다.

| 상태 | 표시 |
|---|---|
| `query: Down`, `stream: Ok` | 배너: "새 자료 조회가 잠시 늦어지고 있습니다. 실시간 시세는 정상입니다" |
| `stream: Down` | 배너: "실시간 시세가 잠시 멈췄습니다(HH:MM부터)" |
| `trade: Down` | 주문 창: "지금은 주문을 보낼 수 없습니다. 잠시 뒤 다시 시도하세요" |
| `Paused` | 배너 없음. 상태 단추 툴팁에만 "정해진 쉬는 시간입니다. HH:MM에 다시 받습니다" |
| `Degraded` | 전역 표시 없음. 실패한 칸의 오류 문구만 |

### 3.6 성능

- 판정은 대기열이 이미 쥔 잠금 안에서 맵 한 칸을 고치는 일이다. 잠금·할당·시스템 호출이 늘지 않는다.
- 스냅샷은 상태가 바뀔 때만 `watch`로 낸다. 뒤집힘 고정이 시간당 전송 수를 묶는다.
- 웹은 응답마다 머리글을 읽던 일(`noteSourceHealth`)과 성공마다 스토어를 건드리던 일(`noteServed`)이 없어진다.
- 09:37 같은 약한 실패의 비용이 "모든 조회 34초 정지"에서 "그 요청 하나 1초 이내 지연"으로 줄어든다.

## 4. 설계 공간

| 안 | 내용 | 오탐 내성 | 진짜 점검 때 보호 | 능력 분리 | N증권사·직결 | 변경량 |
|---|---|---|---|---|---|---|
| A. 문턱만 고치기 | 구조는 두고 Outage 관문을 "연속 N회"로, 배너는 머리글 phase가 outage일 때만 | 중 | 유지 | 없음 | 장치 5벌 그대로, 한투·직결은 따로 또 고침 | 작음 |
| **B. 판정 중심 능력별 건강** | 3절. 판정 한 곳, 관문·차단기·화면은 판정을 읽음 | 높음 | 유지(불변식 그대로) | 있음 | 어댑터가 증거만 바꿔 주면 됨. 직결 엔진도 같은 기계 | 중(PR 10개) |
| C. 중앙 건강 서비스 | 한 프로세스가 모든 관측을 모으고 스스로 확인 요청을 보내 모두에게 배포 | 높음 | 유지 | 있음 | 사용자 PC의 키·IP 경로는 서버가 볼 수 없어 직결에 못 씀. ADR 0082·0085의 서빙 분리와 어긋남 | 큼. 조회 경로에 IPC 한 홉과 새 장애 지점, 확인 요청이 TR 한도를 씀 |
| D. 차단기 없애기 | 요청마다 재전송 예산만 두고 관문을 없앰. 건강은 관측값일 뿐 | 가장 높음 | **없음**. 점검 중 모든 요청이 헛되이 나가고 대기열이 쌓임 | 있음 | 단순 | 중 |

**권장은 B다.** A는 이번 사건만 막고 한투·직결·문구 문제를 남긴다. C는 직결 구조에서 성립하지 않는다. D는 ADR 0078이 지키려던 "점검 중 5분에 한 건"을 버린다. D에서 "약한 실패는 그 요청만 다시 보낸다"는 생각만 B에 가져온다.

## 5. 이행

각 PR은 혼자 되돌릴 수 있다. 되돌리기는 그 PR의 revert다. 동작이 바뀌는 PR(server 2·3, pool 1, direct 1)은 장 마감 뒤에 배포한다.

| 트랙 | PR → step 순서 | 앞 step 의존 | touch-set(파일·glob) | 순차/병렬 |
|---|---|---|---|---|
| core | 1. 판정 기계 확장(능력·범위·증거 세기·시간표·스냅샷 타입), ADR 0089, 용어 → 2. 어댑터: 키움·한투 응답을 `Evidence`로(더하기만, 동작 불변) | `kiwoom-502-gate` 머지 뒤 | `crates/broker-core/src/health.rs`, `crates/broker-core/src/health/**`, `crates/broker-core/src/lib.rs`, `crates/contract/src/health.rs`, `crates/contract/src/lib.rs`, `web/src/api/generated/contract/Health*.ts`, `crates/kiwoom-core/src/error/**`, `crates/kiwoom-core/src/classify.rs`, `crates/kis-core/src/error.rs`, `crates/kis-core/src/classify.rs`, `docs/adr/0088-*.md`, `docs/adr/0078-*.md`, `docs/kiwoom-scheduled-disconnects.md`, `GLOSSARY.md` | 순차 |
| server | 1. 그림자: 새 판정을 대기열에 붙이고 지금 관문과 다른 결정을 로그로만 남김 → (1거래일 기록으로 3.2 숫자 확정) → 2. 키움 전환: 관문이 판정을 따름, 소켓이 `Stream` 증거를 냄, 시간표 → 3. 한투: 별도 작업이 먼저 고친 5xx 처리를 판정으로 옮김 → 4. 내려주기: WS 메시지, 운영자 경로, 머리글 전달 | core:2 | `crates/server/src/kiwoom/{rest,upstream,stream,link,operations}.rs`, `crates/server/src/market_source/health.rs`, `crates/server/src/kis/{rest,market_rest,stream,feed}.rs`, `crates/server/src/{api,ws,http}.rs`, `crates/shared-reads/src/query.rs`, `crates/api/src/ops/status.rs`, `crates/contract/src/ops.rs`, `web/src/api/generated/ServerMessage.ts` | 순차 |
| pool | 1. 차선 차단기를 판정 읽기로 줄이고 수집기 감시를 같은 기계로 | server:2 | `crates/rest-pool/src/**`, `crates/rest-pool/tests/**`, `crates/collector/src/query.rs`, `crates/collector/src/query/health.rs`, `crates/collector/src/protocol.rs`, `crates/collector/src/supervise/status*.rs` | server와 병렬(server:2 뒤) |
| direct | 1. 직결 엔진에 키별 판정과 건강 이벤트, 약한 실패 재전송 1회 | core:2 | `crates/direct-engine/src/**`, `crates/direct-engine/tests/**`, `crates/engine-wasm/src/**` | server와 병렬 |
| web | 1. 스냅샷 스토어(WS·엔진 두 입력), 배너·문구를 스냅샷에서 → 2. `outageStore` 추정 삭제, 폴링 멈춤·저장 모드를 스냅샷에서, e2e | server:4, direct:1 | `web/src/features/status/**`, `web/src/api/{socket,http,bars}.ts`와 그 시험(`http.test.ts`, `barsFallback.test.ts`, `outageFlap.test.ts`, `outageRecovery.test.ts`), `web/src/gateway/{bars,orders}.ts`, `web/src/gateway/orders.test.ts`, `web/src/features/order/{useOrderData,useAccountBalance}.ts`와 `*.outage.dom.test.tsx`, `web/src/features/grid/{savedMode,cellError}.ts`, `savedMode.dom.test.ts`, `web/src/chart/ChartController.ts`와 `ChartController.{cutoff,keptBars}.dom.test.ts`, `web/e2e/kiwoom-outage.spec.ts`, `web/e2e/fixtures/kiwoom-outage.ts`, `web/e2e/broker-health.spec.ts`, `web/e2e/fixtures/broker-health/**`, `docs/ux-copy.md` | 순차 |

의존 그래프: `core:1 → core:2 → {server:1 → server:2 → server:3 → server:4, direct:1}`, `server:2 → pool:1`, `{server:4, direct:1} → web:1 → web:2`.

핫 파일은 한 트랙씩만 가진다. `GLOSSARY.md`는 core, `crates/server/src/{api,http}.rs`는 server, `ChartController.ts`는 web이다. 직결 엔진 이벤트의 생성 TS 파일은 direct 트랙이 갖고, 경로는 그 PR에서 정한다.

선언. 2026-12-08에 겹침 해소 없이 실행했더니 진행 중인 다섯 작업과의 겹침으로 거부됐다(exit 3, 원장에 등록되지 않음). 사용자가 아래 표의 권장을 승인했고(Q11~Q14), 해소 플래그를 넣은 아래 명령으로 다시 실행해 원장에 등록했다.

| 겹치는 작업 | 상태(12-08 11:00) | 겹치는 곳 | 권장 |
|---|---|---|---|
| `kiwoom-502-gate` | PR #1586 리뷰 전 | 판정표, `rest.rs`, ADR 0078 | 착지 뒤(`--land-after`) |
| `server-flaky-fu` | PR #1583 머지 준비 | `http.rs`(핫), `kiwoom/rest.rs`, `ws.rs` | 착지 뒤. server 트랙만 겹친다 |
| `operator-parity-fu` | PR #1587 리뷰 중 | `http.rs`(핫), `ops/status.rs`, `web/src/api/http.ts`, `gateway/orders.ts` | 착지 뒤. server·pool·web 트랙만 겹친다 |
| `kis-secondary-feed-opus` | 홀딩(머지도 삭제도 안 함) | `GLOSSARY.md`·`ChartController.ts`(핫), `kis/{feed,market_rest,stream}.rs`, `shared-reads`, 웹 상태 폴더 | 겹침 수용. 기다리면 이 작업이 끝없이 막힌다 |
| `multi-broker-opus` | core 4/7, web 1/3, vault 1/2 진행 | `GLOSSARY.md`(핫), `contract/lib.rs`, `useOrderData.ts`, `gateway/orders.ts` | 겹침 수용. core는 용어 추가와 등록 한 줄뿐이고, 주문 파일은 web:2에서만 건드린다 |
| `serving-consolidation` | step 0, 낡음 의심 | `GLOSSARY.md`(핫), `contract/lib.rs`, `ops/status.rs` | 겹침 수용 |

`desktop-web-engine-fu`(PR #1585 머지 준비)와는 `direct-engine` 파일이 겹치지만 경고일 뿐이다. direct 트랙은 core:2 뒤에 시작하므로 그때는 이미 들어가 있다.


```
python3 /home/dev/.gemini/antigravity-cli/skills/bolt/bolt.py plan --task broker-health-fable \
  --track core:2 --track server:4 --track pool:1 --track direct:1 --track web:2 \
  --track-touch core='crates/broker-core/src/health.rs' --track-touch core='crates/broker-core/src/health/**' --track-touch core='crates/broker-core/src/lib.rs' \
  --track-touch core='crates/contract/src/health.rs' --track-touch core='crates/contract/src/lib.rs' --track-touch core='web/src/api/generated/contract/Health*.ts' \
  --track-touch core='crates/kiwoom-core/src/error/**' --track-touch core='crates/kiwoom-core/src/classify.rs' --track-touch core='crates/kis-core/src/error.rs' --track-touch core='crates/kis-core/src/classify.rs' \
  --track-touch core='docs/adr/0088-*.md' --track-touch core='docs/adr/0078-*.md' --track-touch core='docs/kiwoom-scheduled-disconnects.md' --track-touch core='GLOSSARY.md' \
  --track-touch server='crates/server/src/kiwoom/rest.rs' --track-touch server='crates/server/src/kiwoom/upstream.rs' --track-touch server='crates/server/src/kiwoom/stream.rs' --track-touch server='crates/server/src/kiwoom/link.rs' --track-touch server='crates/server/src/kiwoom/operations.rs' \
  --track-touch server='crates/server/src/market_source/health.rs' --track-touch server='crates/server/src/kis/rest.rs' --track-touch server='crates/server/src/kis/market_rest.rs' --track-touch server='crates/server/src/kis/stream.rs' --track-touch server='crates/server/src/kis/feed.rs' \
  --track-touch server='crates/server/src/api.rs' --track-touch server='crates/server/src/ws.rs' --track-touch server='crates/server/src/http.rs' --track-touch server='crates/shared-reads/src/query.rs' --track-touch server='crates/api/src/ops/status.rs' --track-touch server='crates/contract/src/ops.rs' --track-touch server='web/src/api/generated/ServerMessage.ts' \
  --track-touch pool='crates/rest-pool/src/**' --track-touch pool='crates/rest-pool/tests/**' --track-touch pool='crates/collector/src/query.rs' --track-touch pool='crates/collector/src/query/health.rs' --track-touch pool='crates/collector/src/protocol.rs' --track-touch pool='crates/collector/src/supervise/status*.rs' \
  --track-touch direct='crates/direct-engine/src/**' --track-touch direct='crates/direct-engine/tests/**' --track-touch direct='crates/engine-wasm/src/**' \
  --track-touch web='web/src/features/status/**' --track-touch web='web/src/api/socket.ts' --track-touch web='web/src/api/http.ts' --track-touch web='web/src/api/http.test.ts' --track-touch web='web/src/api/bars.ts' \
  --track-touch web='web/src/api/barsFallback.test.ts' --track-touch web='web/src/api/outageFlap.test.ts' --track-touch web='web/src/api/outageRecovery.test.ts' --track-touch web='web/src/gateway/bars.ts' --track-touch web='web/src/gateway/orders.ts' \
  --track-touch web='web/src/gateway/orders.test.ts' --track-touch web='web/src/features/order/useOrderData.ts' --track-touch web='web/src/features/order/useOrderData.outage.dom.test.tsx' --track-touch web='web/src/features/order/useAccountBalance.ts' --track-touch web='web/src/features/order/useAccountBalance.outage.dom.test.tsx' \
  --track-touch web='web/src/features/grid/savedMode.ts' --track-touch web='web/src/features/grid/savedMode.dom.test.ts' --track-touch web='web/src/features/grid/cellError.ts' --track-touch web='web/src/chart/ChartController.ts' --track-touch web='web/src/chart/ChartController.cutoff.dom.test.ts' \
  --track-touch web='web/src/chart/ChartController.keptBars.dom.test.ts' --track-touch web='web/e2e/kiwoom-outage.spec.ts' --track-touch web='web/e2e/fixtures/kiwoom-outage.ts' --track-touch web='web/e2e/broker-health.spec.ts' --track-touch web='web/e2e/fixtures/broker-health/**' \
  --track-touch web='docs/ux-copy.md' \
  --track-after server:1=core:2 --track-after direct:1=core:2 --track-after pool:1=server:2 --track-after web:1=server:4 --track-after web:1=direct:1 \
  --land-after kiwoom-502-gate \
  --land-after server-flaky-fu --land-after operator-parity-fu \
  --accept-overlap kis-secondary-feed-opus='홀딩 중인 브랜치. 되살릴 때 이 작업 위로 다시 맞춘다' \
  --accept-overlap multi-broker-opus='GLOSSARY 용어 추가와 contract/lib.rs 등록 한 줄, 주문 파일은 web:2에서만' \
  --accept-overlap serving-consolidation='아직 step 0. GLOSSARY 용어 추가와 등록 한 줄'
```

트랙별 첫 지시문은 원장 작업 폴더(`.git/bolt/broker-health-fable/`)에 있다: `prompt-core.md`(core:1, 바로 시작), `prompt-server.md`(server:1), `prompt-pool.md`(pool:1), `prompt-direct.md`(direct:1), `prompt-web.md`(web:1).

### 시험

모두 주입한 합성 transport와 가짜 시계로 한다. 실제 증권사는 부르지 않는다.

- 09:37 재현: `ka10004` 502 한 건 → 공유 관문이 닫히지 않고, 다른 TR이 나가고, 스냅샷이 `Ok`이고, 그 요청은 한 번 다시 나가 성공한다.
- 점검 HTML 한 건 → 즉시 `Down`, 그 뒤 5분에 한 건 이하.
- 07:52의 실패 → `Paused`, 알림 없음, 07:56에 바로 확인.
- 한투 502 → 경로가 멈추지 않고 스스로 돌아온다.
- 소켓은 살아 있고 조회만 `Down` → `stream: Ok`, 배너 문구가 조회만 말한다(e2e).

## 6. 결정

사용자가 2026-12-08에 모두 권장안으로 정했다.

| Q | 질문 | 결정 |
|---|---|---|
| Q1 | 어느 안으로 가나 | B(판정 중심 능력별 건강) |
| Q2 | HTTP 502·504 한 건을 약한 증거로 내리나 | 내린다. 503과 점검 HTML·빈 본문은 강한 증거로 둔다. ADR 0078의 "502·503·504는 상류 장애"를 core:1에서 고친다 |
| Q3 | 정기 단절 시간표를 어떻게 쓰나 | 미리 닫지 않고 `Paused` 이름표로만 쓴다(알림·배너 억제, 창 끝 즉시 확인) |
| Q4 | 조회가 `Down`일 때 주문 창을 막나 | 막지 않는다. 주문은 `Trade` 상태만 따른다. 주문 가능 금액을 못 받으면 그 칸에만 표시한다 |
| Q5 | `Degraded`(한 TR만 실패)를 전역으로 보이나 | 보이지 않는다. 실패한 칸의 문구만 |
| Q6 | 전환 전에 그림자 기간을 두나 | 1거래일. server:1을 배포하고 다음 거래일 기록으로 3.2의 숫자를 확정한 뒤 server:2로 간다 |
| Q7 | 한투 5xx 경로 멈춤(2.2-가)을 server:3까지 기다리나 | 기다리지 않는다. 오케스트레이터가 별도 소형 작업으로 먼저 고친다. server:3은 그것을 판정으로 옮기기만 한다 |
| Q8 | 직결 엔진의 판정 주인 | 엔진(사용자 PC). 서버는 그 연결을 볼 수 없다 |
