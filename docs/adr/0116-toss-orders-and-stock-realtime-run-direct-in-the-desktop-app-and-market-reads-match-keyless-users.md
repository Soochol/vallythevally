# 토스증권은 데스크톱 앱에서 주문과 종목 실시간을 직결하고, 시세 조회와 공용 실시간은 키 없는 사용자와 같게 받는다

토스증권 Open API(명세는 `third_party/toss-invest-api/`)를 세 번째 증권사로 더한다. 이 API에는 세 가지 제약이 있다.

- 브라우저에서 부를 수 없다. REST는 CORS 응답 헤더가 없고, 사전 요청이 `401`로 막힌다. WebSocket은 연결할 때 `Authorization` 헤더를 요구한다.
- 시세는 KRX·NXT 통합 값만 준다.
- 주문은 SOR 현금 지정가·시장가만 받는다.

설계에서 성능을 첫 축으로 보고, 키움 사용자와 같은 화면 규칙을 되도록 그대로 쓴다.

## 정한 것

### 증권사와 계좌

- **`Broker::Toss`와 프로필 상수 하나로 들어온다**([ADR 0080](0080-brokers-are-added-as-a-closed-enum-with-adapter-modules-accounts-announce-capabilities-and-unknown-orders-are-reconciled-by-the-gateway.md)).
  - 입력 칸은 `AppKey`(client_id)와 `AppSecret`(client_secret)이다. 계좌는 `GET /api/v1/accounts`의 `accountSeq`로 고르고, 사용자가 계좌번호를 적지 않는다.
  - 토큰 정책: 24시간, `single_live`(새로 발급하면 이전 토큰이 무효), 재발급 간격 없음.
  - 그 밖의 칸: `TokenOnly`, `EgressRule::MustRegister`(허용 IP 목록), `ClientOrderId::Native { max_len: 36, ttl_secs: 600 }`, `MockRule::Unavailable`.
  - 배치는 `web: AppOnly`, `app: Direct`다.
- **기능 집합은 API가 주는 것만 연다.**
  - 가격은 `Limit`·`Market`, 거래소는 `Sor`, 정정은 `PriceAndQuantity`다.
  - 부분 취소와 신용은 `false`이고, 체결 통보는 `Socket`(`personal:order`)이다.
  - 최유리, 시간외 종가, 거래소 지정, 미수·신용, 부분 취소는 API에 없다. 그래서 주문 창에 이 칸이 보이지 않고, 엔진은 보내기 전에 `unsupported`로 거절한다.
  - 장 개시 주문(`OPG`)과 조건주문은 이 결정에 넣지 않는다.
- **주문은 `clientOrderId`로 멱등하게 보낸다.**
  - 결과를 모르는 주문은 10분 안에서만 같은 `clientOrderId`로 다시 보낸다. 10분이 지났으면 조회로 맞춘다.
  - `confirmHighValueOrder`는 주문 창이 고액 주문에 싣는 확인 표시(`confirmHighValue`)를 그대로 옮긴다. 고액 확인은 주문 전 확인을 켰을 때만 묻고([ADR 0117](0117-the-high-value-order-check-shows-only-when-order-confirmation-is-on.md)), 토스만을 위한 확인 단계는 더하지 않는다.
  - `409 opposite-pending-order-exists`는 반대 방향 미체결이 있다는 거절로 보여 준다.

### 어디서 무엇을 받는가

- **토스 주문·계좌·종목 실시간은 데스크톱 앱에서만 한다.**
  - 앱 껍데기의 토스 다리가 지나가는 길이 된다. 다리의 규칙은 한투 다리([ADR 0086](0086-desktop-app-opens-the-web-ui-and-wasm-engine-while-the-shell-only-bridges-login-kis-and-updates.md))와 같다.
    - `127.0.0.1`에만 연다.
    - 가는 곳은 `openapi.tossinvest.com`·`openapi-ws.tossinvest.com` 둘뿐이다.
    - 금고 출처의 `Origin`과, 실행할 때마다 바뀌는 입장권을 요구한다.
    - 지나가는 헤더와 본문을 기록하지 않는다.
  - 요청 해석과 응답 해독은 금고의 WASM 엔진 한 벌이 맡는다.
- **웹의 토스 키 사용자는 키 없는 사용자와 같다.**
  - 시세 REST는 정문으로, 실시간은 허브로 받는다.
  - 토스 계좌는 "앱에서 주문" 계좌로 보인다.
- **앱의 토스 키 사용자 시세는 이렇게 나눈다.**
  - 종목 실시간(현재가·체결·호가)은 토스 직결로만 받는다. 허브로 넘기지 않는다.
    - 키움 사용자는 거래소별로 나눈 값을 보지만, 토스 사용자는 통합 값만 본다. 사용자가 감수한다.
    - 실시간 자리를 받지 못한 종목도 허브로 넘기지 않는다.
  - 지수·VI·고래 실시간과 히트맵은 허브에서 받는다. 토스 WebSocket에는 지수·VI·고래가 없고, 히트맵은 키움 키 사용자도 허브에서 받는다([ADR 0091](0091-public-mode-realtime-uses-direct-or-hub-only-with-no-quote-polling.md)).
  - 차트 과거 봉, 지난 체결, 순위, 시장 종합, 재무 같은 시세 조회와 공용 자료는 정문으로 받는다. 키 없는 사용자와 같다.
- **키움 키와 토스 키를 함께 등록한 사용자**
  - 시세는 키움 직결로 받는다([ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md)). 토스 WebSocket으로는 `personal:order`만 받는다.
  - 주문은 고른 계좌의 증권사로 나간다.

### 토스 실시간 자리

- **자리는 연결 하나에 100건이다.**
  - 채널과 종목의 조합 하나가 1건이다. `personal:order`가 1건을 늘 차지하므로 종목에 쓰는 것은 99건이다.
  - 호가창 종목은 `orderbook`과 `trade` 2건을 쓴다. 그 밖의 창과 관심종목 줄은 `trade` 1건이다.
  - 계정당 연결은 두 개까지 되지만, 하나만 쓴다.
- **우선순위는 키움 직결과 같은 규칙이다**(`web/src/feed/seats.ts`의 `WANT_PRIORITY`).
  - 순서: 창(호가 → 체결 → 분봉 → 그 밖의 창) → 관심종목.
  - 같은 순위끼리는 먼저 연 종목이 앞선다.
  - 닫은 창의 종목과 화면 밖 관심종목 줄은 자리가 모자랄 때만 놓는다. 닫은 창의 종목부터 놓는다.
  - 키움과 토스의 차이는 세는 단위(종목 대 건)뿐이다.
- **토스 키 사용자의 관심종목은 목록 하나에 75종목까지 담는다.**
  - 99건 가운데 24건을 창 몫으로 남긴다. 키움의 `WATCH_SYMBOLS_PER_KEY`(150)이 198자리 가운데 48자리를 남기는 것과 같은 비율이다.
  - 한도가 줄어 이미 담긴 종목이 한도를 넘어도 지우지 않는다. 새로 더하는 것만 막는다.
  - 키움 키도 있으면 키움 한도를 쓴다.
- **자리를 받지 못한 종목은 실시간이 없다.** 처음 받은 값에 머물고, 키움 직결에서 자리를 받지 못한 줄과 같은 표시(`watch_limited`)를 받는다. 되풀이 조회는 하지 않는다.
- **구독 선언은 바뀐 목록 전체를 한 번에 보낸다.** 토스 구독은 목록 전체를 갈아 끼우는 방식이고, 선언은 초당 5회까지다. 그래서 바뀐 것을 모아 초당 5회 안에서 보낸다.

### 토큰

- **토스 키 하나는 한 번에 한 PC에서만 연결한다.**
  - 새 토큰을 발급하면 다른 PC의 토큰이 무효가 되고, 그 PC의 WebSocket도 `auth-revoked`로 닫힌다.
  - 닫힌 PC는 토큰을 저절로 다시 받지 않는다. "다른 곳에서 토스에 연결함"을 보이고, 사용자가 다시 연결을 누를 때만 받는다. 두 PC가 서로 토큰을 빼앗으며 되풀이하는 것을 막기 위해서다.

## 받아들인 대가

- 토스 키 사용자는 거래소별 시세를 직결로 보지 못한다. 실시간 자리도 키움 키 하나(198자리)의 절반쯤이다.
- 웹에서는 토스로 주문할 수 없다.
- 토스 주문은 최유리, 시간외 종가, 거래소 지정, 신용·미수, 부분 취소를 지원하지 않는다. API에 없기 때문이다.
- 체결 내역 REST는 주문마다 한 줄이라 체결 하나하나를 거슬러 받지 못한다. 앱이 켜져 있는 동안 `personal:order`로 받은 것만 체결 단위로 남는다.

## 고려한 대안

- **수집 종목은 허브, 나머지는 토스 직결로 나누기.** 수집 종목에서 거래소별 값을 보일 수 있다. 하지만 한 화면 안에서 종목마다 출처와 표시가 갈린다. 토스 키 사용자의 실시간은 토스 하나로 두기로 했다.
- **연결 두 개로 200건 쓰기.** 같은 키를 다른 PC나 다른 앱이 쓰면 셋째 연결이 가장 오래된 연결을 끊는다. 그래서 끊김이 사용자 눈에 예측되지 않는다.
- **관심종목 등록 수를 제한하지 않기.** 화면 밖 관심종목 줄도 자리를 쥐고 있으므로, 목록이 길면 창 종목과 서로 밀어낸다.
- **서버가 토스를 대신 부르기.** 서버는 사용자 키를 받지 않는다([ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md)).
