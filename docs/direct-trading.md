# 직결 시세

웹 키 사용자의 시세를 키 주인 브라우저의 엔진에서 직접 받는 경로다. 금고 출처의 숨은 iframe 안 `tikk-engine` SharedWorker가 `direct-engine`(WASM)을 돌리고, 앱은 `postMessage`로만 말한다. 금고와 엔진 규약은 [`vault.md`](vault.md)를 따른다.

## 켜는 조건

meta `tikk-direct`가 `on`이고 `tikk-vault`가 있을 때만 켠다. 하나라도 없으면 금고 창도, 키 주인 요청도, 토큰 발급도 없고 조립은 허브·REST 대체 경로 그대로다. 로그인 상태(`signed_in`)일 때만 엔진 포트를 열고, 로그아웃하면 닫는다.

## 라우터 순서

1. 직결: 엔진이 자리를 준 종목만. 자리 사건은 엔진이 알린다.
2. 허브 보충: 자리가 없는 종목, 직결이 내려간 동안, 엔진이 싣지 않는 채널.
3. 실시간 아님: 허브가 `not_collected`·`subscription_limit`으로 거절하면 REST 조회와 relayux 배지.

엔진이 싣는 것은 통합(`combined`) 거래소의 체결·호가·프로그램·거래원·분봉이다. 그 밖의 구독은 엔진 피드가 `unsupported_stream`으로 거절하고 허브로 간다. 코드는 `web/src/feed/router.ts`(`directFeedRoute`, `directBarRoute`)다.

## 자리와 우선순위

앱은 보고 있는 종목을 `SeatWants`(`web/src/feed/seats.ts`)로 엔진에 `want_symbols`로 보낸다. 우선순위는 호가, 체결, 분봉, 그 밖의 순이다. 50ms 묶음으로 보내고 같은 목록은 다시 보내지 않으며 1000종목에서 자른다. 종목당 자리는 키마다 198개이고 모자라면 뒤 종목이 밀려나 허브로 간다. 늦게 연 탭에는 엔진 서비스가 지금까지 모은 자리 상태를 다시 알려 준다.

## 전환 규칙

- 직결에서 허브로(내려감)는 바로 한다. 화면은 마지막 값을 지킨다.
- 허브에서 직결로(올라감)는 직결이 5초(`UPGRADE_HYSTERESIS_MS`) 이어진 뒤에 한다. 오르내림 떨림을 막는다.
- 원천을 바꾸는 동안 새 원천의 첫 사건을 받을 때까지 옛 원천을 최대 2초(`HANDOVER_MAX_MS`) 붙들어 빈틈을 줄인다.
- 직결이 있으면 relayux의 "키 없음" 칩을 숨긴다. 직결이 쓸 수 있는 조건은 엔진이 `ready`이고, 풀이 돌고 있으며, 주인이 된 키 중 보기가 `ready`인 것이 하나 이상인 경우다. 풀 상태를 아직 모르면 도는 것으로 본다.

## 키 주인

키움 토큰은 키마다 하나만 산다. 그래서 엔진은 `claimFirst`로 시작하고, 앱이 키 주인 API에서 이긴 키만 `key_owner owned:true`로 풀어 준다. 풀기 전 키는 비활성으로 올라가 토큰을 받지 않는다. 한 브라우저에는 키 주인 조정기가 하나만 돈다(Web Lock `tikk-key-owner`).

- `POST /v1/key-owners/{claim,beat,release}`. 본문 필드는 camelCase다.
- claim 서명 입력은 `tikk-key-owner-claim-v1\n{broker}\n{hex}\nweb\n{holder}\n{takeover}\n{signedAtMs}`이고 `hex`는 키 지문 32바이트의 소문자 16진 64자다. 금고의 키 id(base64url 43자)와 다르다.
- 홀더는 `localStorage`의 `tikk.keyOwnerHolder`(16진 32자)다.
- 박동은 30초, 낡음은 90초다. `409 key_in_use`면 `owned:false`로 알리고 다른 곳에서 쓰는 중이라고 보고한다. `taken_over`는 뺏긴 것이고 `not_owner`는 다시 claim한다.
- `device_key_required`면 기기 키를 한 번 묶고 다시 claim한다.
- 놓기(release)는 키가 목록에서 사라질 때와 엔진이 못 쓸 때만 한다. 앱을 닫아도 놓지 않고 낡아서 풀리게 둔다.
- 금고 `ready`의 `status.brokers`는 게이트웨이에 연결된 증권사라서 엔진을 켜는 근거로 쓰지 않는다. 금고에 키가 있으면(`status.keys > 0`) 엔진 인사를 보낸다.
- 보이지 않는 채로 60초가 지나면 `want_symbols []`로 자리를 내놓고 다시 보이면 되돌린다.
- 엔진이 10초 안에 `engine_ready`나 `engine_unavailable`을 주지 않으면 못 쓰는 것으로 보고 다시 시도하지 않는다.

## 진행 중 분봉

직결 체결로 1분봉을 만든다(`web/src/feed/direct/tradeMinutes.ts`).

- 씨앗은 `PastBars`로 한 번 받은 마지막 1분봉(`limit:1`)이다. 10초 안에 못 받으면 씨앗 없이 간다.
- 씨앗이 있으면 씨앗이 덮은 시각(`asOf`) 이전 체결은 버리고 그 분부터 `coveredFromMs`로 알린다. 겹치는 구간은 버려서 이중 계산을 피한다.
- 씨앗이 없으면 첫 체결의 다음 분부터를 덮은 것으로 알리고, 첫 부분 분봉도 내보낸다. 그 앞 구간은 모른다.
- 씨앗을 기다리는 동안 체결은 쌓아 둔다. 처음에는 `snapshot`, 이후는 바뀐 분만 `delta`로 보낸다.
- 같은 분에 늦게 온 체결은 고가·저가·거래량에는 반영하고 종가는 더 새 체결일 때만 바꾼다.
- 120분까지 들고 있는다.

## 과거 자료 이음매

`web/src/feed/direct/pastBars.ts`의 `PastBars`가 과거 분봉을 받는 유일한 길이다. 지금은 `serverPastBars`(서버 `/api/bars`)다. 원천을 바꾸려면 이 함수 하나를 바꾼다. 엔진 피드와 라우터는 `PastBars` 밖의 사정을 모른다.

## 주문 길

`tikk-direct`가 켜져 있을 때만 계좌별로 길이 갈린다. meta가 없으면 모든 호출이 게이트웨이로 간다.

| 계좌 | 조회·주문 길 |
| --- | --- |
| `placement.web=direct`(키움)이고 엔진이 `key_account`로 아는 계좌 | 금고 엔진(`engine_query`·`engine_order`) |
| `placement.web=app_only`(한투) | 막힘. 호가는 보이고 주문 단추는 잠기며 띠에 "이 계좌는 데스크톱 앱에서 주문할 수 있습니다"가 뜬다 |
| 그 밖 | 게이트웨이 |

- `web/src/gateway/transport.ts`의 `RoutedCaller`가 `GatewayCaller` 자리를 대신한다. 주문 로직(`GatewayOrders`)은 그대로 쓰고, 멱등 키는 `commandId`다.
- 계좌 목록은 엔진 행을 앞에 두고 게이트웨이 행을 이어 붙인다. 게이트웨이 응답은 3초까지만 기다린다.
- 주문 스위치는 직결이 켜져 있으면 엔진에만 보낸다. 엔진 키가 없으면 `not_connected`다.
- 기간 체결(`fills_range`)은 오늘만 준다. 범위가 오늘을 포함하면 당일 체결을 하루치로 감싸고, 아니면 `unsupported`다.
- `resolve_order`는 기억한 길을 따르고, 모르면 엔진에 행이 있을 때 엔진으로 보낸다.
- 감사 중계: 금고가 `engine_audit`로 부탁하면 앱이 같은 출처 `POST /v1/orders/intent|result|switch`, `GET /v1/orders/unresolved`로 보내고 `engine_audit_reply`로 답한다. 네트워크 실패는 상태 0이다. 순서는 스위치 → 멱등 장부 → 의도 감사 → 엔진 → 결과 감사이고 감사 대기는 15초다.
- 증권사가 주문 불가 종목으로 거절하면 엔진이 중립 문구를 `engine_order_result.text`로 준다. 앱은 그 문구만 거절된 주문 기록에 남기고 원문·번호는 화면에 올리지 않는다.
- 주문창 열림: 엔진이 아는 직결 계좌가 있으면 게이트웨이 연결이 없어도 키 연결 게이트가 열린다.
- 계좌 사건(`account`)은 금고가 앱에 넘기고 주문창은 기다리지 않고 잔고·미체결을 다시 읽는다.

### 결과 모름 주문

엔진 길 계좌에서 새 주문의 결과를 모르면 사람 손 없이 대조하고, 대조기가 포기한 주문만 사람이 정한다.

- 엔진: 결과를 모르는 새 주문을 `OrderUnresolved`로 알리고 미체결·당일 체결을 조회해 `OrderResolved{by: probe|fill_notice}`를 낸다. 날이 바뀐 주문, 조회가 3번 읽히지 않은 주문, 후보가 둘 이상인 주문은 `OrderManual{key}`를 키마다 한 번 내고 사용자 해소를 기다린다. 재기동으로 되살린 주문이 지난날 것이면 되살린 순간 `OrderManual`이다. 금고(`vault/engine/service.ts`)는 수동 키를 기억해 늦게 들어온 창에 `order_manual`을 다시 알린다.
- 장부(`features/order/unresolved.ts`): 줄은 `checking`(결과 확인 중) → `manual`(수동) → `resolved`(주문번호 있음 또는 주문되지 않음, `by`)로 간다. 입력은 엔진 사건 `order_unresolved|order_manual|order_resolved`, 이 탭이 `unknown`으로 받은 새 주문, `GET /v1/orders/unresolved`다. 목록은 시작할 때, 엔진이 `ready`가 될 때, 모르는 키의 `order_unresolved`가 올 때 읽고(`gateway/unresolvedWatch.ts`) 같은 키는 하나로 합친다. 확정한 키는 늦게 온 목록으로 되살리지 않고, 확정된 줄은 30초 보여 준 뒤 사라진다.
- 울타리: 엔진 길 계좌는 `checking`·`manual` 줄이 있으면 새 주문만 `unknown_pending`으로 앱에서 막는다. 정정·취소는 계좌 길에 상관없이 통과한다(엔진 울타리와 같다). 엔진 길 계좌의 "조회로 확인"은 줄을 해제하지 않고 미체결만 다시 읽는다. 게이트웨이 길 계좌의 "조회로 확인"과 상태 줄·사다리 동작은 그대로다.
- 화면: 주문창 상태 줄 위에 결과 모름 줄(`UnresolvedOrders`)을 둔다. 확인 중은 돌아가는 표시, 수동은 "결과를 확인하지 못했습니다. 미체결·체결 내역을 보고 정해 주세요"와 [주문됨으로 확정]·[주문 안 됨으로 확정]이다. 주문됨은 그 계좌 오늘 미체결·체결 가운데 같은 종목·방향 후보를 골라 확정하고, 후보가 없으면 주문번호(숫자)를 직접 넣는다. 주문 안 됨은 2초 안에 한 번 더 눌러야 나간다. 확정은 `signResolution`(`tikk-order-resolve-v1\n{key}\n{번호|none}\n{signedAtMs}`)으로 서명해 `resolve_order`로 보내고, 실패하면 "확정하지 못했습니다. 다시 시도해 주세요"를 보이며 줄은 수동으로 남는다. 서명한 해소는 금고가 감사 `result`에 싣는다.
- 문구에는 증권사 이름·코드·원문·"점검"·"장애" 표현이 없다(`unresolvedText.ts`의 문구 목록을 시험이 검사한다).

## 화면

모두 meta `tikk-direct`가 켜졌을 때만 보인다. 새 문구는 증권사 이름·코드(8005·8050·1904 등)·원문·"점검"·"장애" 표현을 쓰지 않는다(`features/direct-feed/copy.ts`의 문구 목록을 시험이 검사한다). 예외는 키 목록의 별칭과 증권사 표시 줄이다.

- 키 주인 대화(`KeyOwnerDialog`): 키의 `owner`가 `elsewhere`·`taken_over`로 바뀐 순간 키 id마다 세션에서 한 번만 묻는다. [여기로 가져오기]는 `takeover`(`takeover:true`로 서명한 claim, 200이면 금고에 `key_owner`, 엔진에 `retry_key`), [이 기기는 이 키 쓰지 않기]는 `keepOff`(`set_key_disabled` 뒤 release), 닫기는 아무것도 하지 않는다. 같은 계정이면 자리(앱·다른 브라우저)와 시각을 쓰고 다른 계정이면 자리를 쓰지 않는다. 락(`tikk-key-owner`)이 없는 탭의 요청은 `BroadcastChannel`로 쥔 탭에 넘긴다.
- 쓰지 않기: 금고가 기기 설정으로 저장하고(`engineDisabledKeys`) 키 목록 항목에 `disabled`로 실어 앱에 알린다. 쓰지 않는 키는 claim하지 않는다.
- 직결 키 목록(`DirectKeysPanel`, 시스템 설정 증권사·계좌 메뉴): 키마다 쓰는 중, 토큰 받는 중, 다른 곳에서 쓰는 중, 다시 연결 필요, 이 기기에서 쓰지 않음을 보이고 스위치로 쓰지 않기를 켜고 끈다. 다시 연결 필요는 [다시 연결]이 `retry_key`를 보낸다(자동 재발급은 없다). 머리 줄은 주인이고 쓰지 않기가 아닌 키 수 N으로 "계좌 N개 · 실시간 198×N"을 보인다.
- IP 카드(`DirectIpCard`): 엔진 풀이 `ip_registration_needed`이면 시스템 설정 키 목록 위에 뜨고, 상태 줄에는 같은 때 안내 칩이 뜬다. [IP 확인]은 엔진 포트로 금고 `public_ip`를 물어 IP를 복사 칩으로 보이고, [다시 연결]은 엔진에 `reconnect`를 한 번 보낸다. 마법사와 같은 덩어리(`DirectIpSection`)를 쓴다. 그동안 실시간은 라우터가 허브로 넘긴다.
- 자리 칩(`DirectSeatChip`): 상태 줄에 "실시간 · 계좌 N개 · 198×N". 누르면 자리 사용 수와 넘친 종목 수를 보이고, 넘침이면 경고 점과 "실시간은 198×N종목까지입니다. 같은 증권사 키를 더하면 늘어납니다"를 보인다.
- 가벼운 모드(`lightMode.ts`): 기기 설정 `tikk.directLight`(기본 꺼짐). 켜면 `lightAwarePresence`가 모든 종목을 직결 밖으로 두어 라우터가 허브로 보내고, `SeatWants`는 빈 목록을 보낸다. 엔진·키 주인·주문 길은 그대로다. 끄면 갈아타기 규칙(5초 히스테리시스)으로 돌아온다.

## 알려진 한계

- 직결 호가의 시간외(`after_hours`) 채널은 엔진이 싣지 않아서 허브에서 받는다.
- 엔진 피드는 체결·프로그램 구독의 첫 스냅샷을 비워서 보낸다. 직결로 바뀐 시점 이전의 체결은 허브·REST가 채운다.
- 금고가 잠기면 키 목록이 비고 직결은 못 쓴다고 보며 허브로 간다.

## 시험

`web/e2e/direct-ux.spec.ts`는 앱이 쥔 키 가져오기, 이 기기에서 쓰지 않기와 되돌리기, 발급 막힘의 IP 카드와 다시 연결, 자리 넘침, 가벼운 모드 왕복, meta 없을 때의 불변, 새 문구의 낱말 규칙을 본다.

`web/e2e/direct-orders.spec.ts`는 엔진 조회로 채운 계좌 목록·주문 가능 수량, 의도 감사가 증권사 주문보다 먼저 나가는 순서, 의도 409 시 주문 없음, 주문 불가 거절의 중립 문구, 응답 끊김(결과 모름)과 미체결 조회로의 확인, 계좌 소켓 통지에 따른 재조회를 본다. `web/e2e/order-lock.spec.ts`는 한투 계좌의 잠금 띠와 meta가 없을 때의 불변을 본다. `web/e2e/direct-unknown.spec.ts`는 응답 끊김의 확인 중 줄과 띠, 대조로 주문됨·주문되지 않음 자동 확정과 재전송 0, 후보 둘의 수동 확정과 서명 감사, 울타리 중 취소 통과와 새 주문 차단, 서버 목록에만 있는 주문의 줄, 문구 낱말 규칙을 본다.

`web/e2e/direct-feed.spec.ts`가 합성 키움과 합성 허브로 다음을 확인한다. 키 주인 성공 시 직결, 409면 허브, 자리 부족 종목의 허브 이동, 토큰 발급 거절 시 허브 이동과 마지막 값 유지, 직결 체결로 만든 1분봉, meta가 없을 때의 불변. 상위 100종목 칩이 직결에서 사라지는 것도 첫 시나리오에서 본다.
