# 증권사 건강은 능력별로, 증거 창으로, 한 곳에서 판정한다

2026-12-08 09:37 키움 `ka10004` 한 건이 HTTP 502(HTML 138바이트)로 답했다. 판정표가 상류 장애 한 건에 공유 관문을 바로 닫아 34초 동안 모든 조회가 멈췄고, 실시간 소켓은 한 번도 끊기지 않았는데 웹은 "실시간 시세가 잠시 멈췄습니다"라고 말했다. 판정이 없던 것이 아니라 막는 장치와 화면이 판정이 아닌 응답 하나를 따랐고, 조회·실시간·주문이 한 불리언으로 섞여 있었다. 설계 근거와 대안 비교는 [broker-capability-health 설계](../plans/broker-capability-health.md)에 있고, 사용자가 2026-12-08에 Q1~Q8을 모두 권장안으로 정했다. 이 ADR은 그 3절 모델과 6절 결정을 옮기고 [ADR 0078](0078-kiwoom-upstream-down-is-a-gate-that-heals-itself.md)의 "502·503·504는 상류 장애" 항목을 고친다.

## 모델

- **능력(`HealthCapability`).** `Stream`(실시간 수신), `Query`(조회), `Trade`(주문 전송). 판정은 능력마다 따로 돈다. `broker-core::capability`의 주문 종류(`TradingCapabilities`)와 다른 개념이다.
- **범위(`HealthScope`).** 증권사 + 키 식별자(`KeyOwnerFingerprint`, 비밀값이 아니다). `Trade`는 계좌까지 포함한다. 수집기 풀은 키마다 한 범위다.
- **증거(`Evidence`).** 증인, 결과(`Served`·`Fault`), 세기(`Strong`·`Weak`), 시각. 증인은 범위 안의 TR 하나다. 수집기 차선은 증인이 아니다.
- **능력 상태(`CapState`).** `Ok`·`Degraded`·`Down`·`Paused`·`Unknown` + 시작 시각 + 다음 확인 시각 + 원인(`HealthCause`: `Upstream`·`Scheduled`·`Limited`·`Auth`·`Ours`). 증권사 이름은 없다. `Ok`·`Unknown`에서는 원인이 뜻이 없고 `Upstream`으로 채운다.
- 증권사 어댑터(`kiwoom-core`, `kis-core`)는 응답을 `Evidence`로 바꾸는 일만 한다. 관문·차선 차단기·화면은 판정을 읽기만 한다.
- 판정한 쪽이 `HealthSnapshot { seq, at, sources }`를 만들어 내려주고 화면은 표시만 한다. `SourceHealth`는 `Shared` 또는 `Own { key, account? }`와 능력 셋의 상태다. 공개 응답에는 증권사 이름을 싣지 않는다.

기계는 `broker-core::health`에 있다. 지금 `BrokerHealth`와 `REST_POLICY`·`HealthSignal`을 쓰는 곳은 그대로 두고, 새 기계(`RequestHealth`·`StreamHealth`·`TradeHealth`·`ScopeHealth`)를 더했다. 능력 기계는 `BrokerHealth`를 안에 두고 확인 대기·회복 유예·뒤집힘 고정을 그대로 쓴다. 기계는 시계(`Mono`)와 난수(`Jitter`)를 주입받고 입출력이 없다.

## 조회(`Query`) 규칙

숫자는 `QUERY_POLICY`·`QUERY_OUTAGE_POLICY` 상수 한 곳에 있고, 그림자 기간 기록으로 이 곳에서만 고친다.

| 증거 | 결과 |
|---|---|
| 약한 실패 1건 | 상태 그대로. 그 요청만 300~800ms 뒤 한 번 다시 보내도 된다(`RetryPermit`). 공유 대기는 없다 |
| 같은 증인이 20초 안에 성공 없이 연속 3회 실패 | `Degraded`. 그 증인만 경로 대기 5초 → 15초 → 30초. 다른 증인은 그대로 나간다 |
| 강한 실패 1건, 또는 20초 안에 서로 다른 증인 둘 | `Down`. 이때만 모든 요청을 붙잡는다. 대기는 30초 → 1분 → 2분 → 5분, ±20% |
| 확인 요청 성공 | 관문을 열고 2분 무장애 뒤 `Ok`. 그 사이 상태는 `Ok`로 보인다 |

- **강한 증거**: 점검 HTML, 빈 본문, JSON이 아닌 글, HTTP 503. **약한 증거**: HTTP 502·504 한 건, 시간 초과, 끊긴 본문(Q2).
- `Down` 뒤의 불변식은 ADR 0078 그대로다. 한 키가 5분에 한 건 넘게 보내지 않는다. 그래서 가장 긴 대기(5분)에는 지터가 뒤로만 퍼진다. 짧은 대기는 ±20%다.
- 확인 요청은 한 번에 한 증인에게만 준다(`Admission::Probe`). 결과를 보고하지 않으면 30초 뒤 다른 증인에게 넘긴다. 확인 중에는 확인 요청을 받은 증인의 실패만 확인 실패로 센다. 늦게 돌아온 다른 요청의 실패·성공이 대기를 늘리거나 줄이지 않는다.
- 같은 증인의 반복 실패는 `Degraded`까지만 간다. `Down`은 강한 증거나 서로 다른 증인이 있어야 한다(kiwoom-502-gate 후속 F9·F10).
- 회복 중(확인 성공 뒤 2분)에도 약한 실패 한 건은 상태를 바꾸지 않는다. 강한 실패나 서로 다른 증인 둘이면 `Down`으로 돌아가고 대기는 처음 칸부터다. 지금 기계의 "회복 중 실패 하나면 장애"보다 한 단계 완만하다. 한 건으로 30초 닫히던 09:37 모양을 회복 중에도 막기 위해서다.
- 증거가 없는 처음 상태는 `Unknown`이고 첫 성공이나 `mark_known`이 `Ok`로 바꾼다.
- 주문 쓰기는 지금처럼 다시 보내지 않고 관문도 닫지 않는다.

## 실시간(`Stream`)·주문(`Trade`) 규칙

- `Stream`은 소켓 자신의 사건(`StreamEvent`: 연결됨·프레임·끊김·연결 실패)만 받는다. REST 증거는 타입으로 받을 수 없다. 연결됨 + 마지막 수신이 침묵 한도(30초) 안이면 `Ok`, 재연결 중이거나 침묵 한도를 넘기면 `Down`이다. 거래가 없는 시간에는 `TrafficExpected { expected: false }`로 침묵을 세지 않게 한다.
- `Trade`는 주문 TR 증거, 인증(`AuthRejected`·`AuthRestored`), 세션(`SessionLost`·`SessionReady`)만 받는다. 주문은 다시 보내지 않고 붙잡지도 않는다. `Down`의 다음 확인 시각이 지난 뒤 사용자의 주문이 확인 요청이다. 조회가 `Down`이어도 `Trade`는 그대로다(Q4).
- 한 능력의 `Down`은 다른 능력의 상태를 바꾸지 않는다.

## 정기 단절 시간표

증권사마다 `ScheduledWindows`를 `broker-core`에 둔다. 키움은 월~토 07:50~07:55, 일 05:00~05:15(KST)이고 앞뒤 60초 여유를 준다([키움 정기 단절 시간](../kiwoom-scheduled-disconnects.md)). 시계는 단조 시계(`Mono`)와 벽시계를 잇는 `WallAnchor`로 푼다. 미리 닫지 않는다(Q3). 시간표는 관측한 실패에 붙이는 이름표다.

- 창 안에서 `Down`이 될 실패는 `Paused`(원인 `Scheduled`)가 된다. 관문 동작은 같고, 화면 알림·배너는 `Paused`에서 하지 않는다.
- 창이 끝나면 확인 대기를 첫 칸으로 되돌려 끝 시각에 바로 확인을 허락한다.
- 창 끝 + 2분 뒤에도 실패가 이어지면 `Down`으로 넘어간다. 시간표가 틀려도 손해는 알림이 2분 늦는 것뿐이다.
- 실시간 소켓이 창 안에서 끊긴 것도 같은 이름표를 받는다.

## 결정(2026-12-08, 모두 권장안)

| Q | 결정 |
|---|---|
| Q1 | 판정 중심 능력별 건강(B안) |
| Q2 | HTTP 502·504 한 건은 약한 증거, 503과 점검 HTML·빈 본문은 강한 증거 |
| Q3 | 정기 단절 시간표는 `Paused` 이름표로만 쓴다(미리 닫지 않는다) |
| Q4 | 조회가 `Down`이어도 주문 창을 막지 않는다. `Trade` 상태만 따른다 |
| Q5 | `Degraded`는 전역 표시를 하지 않는다. 실패한 칸의 문구만 |
| Q6 | 그림자 1거래일 기록으로 위 숫자를 확정한 뒤 전환한다 |
| Q7 | 한투 5xx 경로 멈춤은 별도 소형 작업이 먼저 고친다. 판정으로의 이전은 그 뒤다 |
| Q8 | 직결 판정의 주인은 엔진(사용자 PC). 서버는 그 연결을 볼 수 없다 |

## 이 ADR이 고치는 것

- [ADR 0078](0078-kiwoom-upstream-down-is-a-gate-that-heals-itself.md)의 "HTTP 502·503·504는 상류 장애" 항목. 범주(`UpstreamDown`)는 그대로이고 502·504 한 건은 약한 증거, 503은 강한 증거로 센다. 정기 점검 시간표는 미리 닫는 근거가 아니라 관측한 실패의 이름표로 쓴다.
- 증권사 상태의 증인 뜻은 (범위 안의 TR)로 통일한다. 서버는 TR, 수집기는 차선이던 어긋남이 없어진다.
- [ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md)·[0085](0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md)의 서빙 분리는 그대로다. 중앙 건강 서비스는 직결의 키·IP 경로를 볼 수 없어 버렸다.

## 이행

이 ADR이 들어가는 PR은 동작을 바꾸지 않는다. 판정 기계 확장·타입·용어만 더하고, `server`·`collector`·`rest-pool`의 기존 호출은 그대로 컴파일되고 통과한다. 어댑터가 응답을 `Evidence`로 바꾸는 일, 그림자 판정, 관문 전환, 스냅샷 내려주기, 화면은 뒤 단계가 한 PR씩 한다(설계 5절).

### 어댑터(2단계)

`kiwoom-core`의 `kiwoom_fault_evidence`·`kiwoom_served`와 `kis-core`의 `kis_fault_evidence`·`kis_served`가 판정 결과(`Failure`)를 `Evidence`로 바꾼다. 분류와 정책 표는 바꾸지 않는다. 키움 증인은 엔드포인트(`kiwoom_witness`)다.

| 응답 | 증거 |
|---|---|
| 키움 HTTP 503, 또는 HTTP 502·504가 아닌데 점검 HTML·빈 본문·JSON이 아닌 글 | 강한 실패 |
| 키움 HTTP 502·504(본문이 HTML이어도), 시간 초과·연결 실패·끊긴 본문·그 밖의 5xx | 약한 실패 |
| 한투 HTTP 503 | 강한 실패 |
| 한투 그 밖의 5xx 등 일시 장애 | 약한 실패 |
| 한도 초과·인증·업무 거절·형식 오류 | 증거 아님(`None`) |

## 버린 안

- **문턱만 고치기(A).** 이번 사건만 막고 한투·직결·문구 문제를 남긴다.
- **중앙 건강 서비스(C).** 사용자 PC의 키·IP 경로를 서버가 볼 수 없어 직결에 쓸 수 없고, 조회 경로에 IPC 한 홉과 새 장애 지점이 생긴다.
- **차단기 없애기(D).** 점검 중 모든 요청이 헛되이 나가는 것을 막지 못한다. "약한 실패는 그 요청만 다시 보낸다"만 가져왔다.
