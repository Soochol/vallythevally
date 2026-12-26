# 운영자도 정문만 쓰고, 운영 화면은 읽기와 정해 둔 서비스 설정만 맡으며, 서버를 움직이는 조작은 관리 채널에 남긴다

> **후속 결정:** 주식 모으기는 없앴다([ADR 0109](0109-stock-accumulation-is-removed.md)). 공지·전체 메시지·운영 추천·숨김·제재 등 커뮤니티 운영 쓰기는 [ADR 0113](0113-two-layer-navigation-communication-panel-and-community-moderation.md)으로 정문 운영자 쓰기 범위를 넓혔다.

운영자도 `https://tikk.trading` 정문만 쓴다. 서버 PC의 공용 정문(`tikk-api`, `tikk-feed`)과 별도로 있던 1인용 운영자 리스너(`vally-server`, `tailscale serve` 443)는 퇴역 대상이다. 이중 구성은 배포 절차, 사용자 DB, 스크리너·ETF 쓰기 경로, 운영자 시세·주문 키 관리를 두 벌로 남기기 때문이다.

[ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md)가 주문·계좌·내 종목 실시간을 사용자 PC 직결 엔진으로 옮기고 공용 실시간을 수집기 탭으로 단일화했다. 정문에는 백테스트, 유사 패턴, 스크리너 읽기 사본, 고래 창, 문서 9종, 히트맵 카탈로그 게시가 들어 있다. 이 결정이 없애는 대상은 서버 PC의 `vally-server` 운영 배포이며, 프리뷰(`tailscale serve` 8443 → 8082)는 남긴다.

## 정한 것

### 운영자 리스너의 2단계 퇴역

- **단계 A(리스너 내림)**는 `tailscale serve --https=443 off`로 운영자 리스너 입구를 닫는다.
- **단계 B(프로세스 정지)**는 `vally-server.service`를 멈춘다. 이때 `vally.db`, 주문 명령 저널, `server.env`, 유닛 파일은 권한 600 사본으로 서버 PC 안에 백업하고, `vally.db`와 스크리너 원본은 30일 동안 지우지 않는다.
- 두 단계의 기계적 판정은 `deploy/operator-retire check --stage a|b`가 수행한다. 단계 A는 경로 대조표(`scripts/operator_parity.py --strict`), 운영자 서버의 키·모으기·자동감시 규칙이 비었는지, 정문 운영 설정 항목을 본다. 단계 B는 입구 443이 내려갔는지, 스크리너·ETF가 수집기 유닛(`vally-screener.service`, `vally-etf.service`)에서 도는지, `vally-server`가 사본 모드(`VALLY_SCREENER_MODE=copy`)인지, 정문이 읽는 파일 가운데 `vally-server`만 쓰는 것이 없는지를 본다.

### 운영자 역할과 읽기 전용 운영 라우트

- **역할은 닫힌 열거형 하나다.** `Role { Operator, CatalogEditor }`를 두고 `Operator`는 `CatalogEditor`를 포함한다. 운영자 허용 목록은 서버 설정 `TIKK_API_OPERATORS`(base64url `AccountId` 목록, `TIKK_API_CATALOG_EDITORS`와 같은 형식과 같은 파서)로 받고 시작 때 메모리 집합으로 읽어 요청마다 DB 조회 없이 판정한다.
- **상태와 현황 조회 경로는 `GET`만 허용한다.** 조회용 라우터 빌더(`OpsRouter`) 타입이 `GET` 외 메서드를 받지 못하게 막는다. 쓰기는 아래 서비스 설정과 ADR 0113의 커뮤니티 운영 경로만 따로 둔다. 세션이 없으면 `401`, 세션 계정에 `Operator` 역할이 없으면 경로 존재를 알리지 않도록 `404`로 답한다. `SessionView`에는 UI 표시용 `roles: Vec<Role>`이 있되, 서버는 요청마다 메모리 집합으로 권한을 다시 확인한다.
- **운영 화면의 격리와 감사.** 조회용 라우터는 자체 동시 처리 상한(2)과 자체 읽기 한도(계정당 2/초, 버스트 10)를 가져 무거운 운영 조회가 일반 사용자 읽기 풀을 쓰지 않게 막는다. 운영 화면 열람은 `AuditEvent::OpsViewed { surface }`로 표면(`status`, `collector`)과 세션당 1시간에 한 번만 응답 뒤에 기록한다.
- 정문 운영 페이지(`/ops`)는 서비스 상태(`/v1/ops/status`, 프로세스 안 지표와 `feed-hub` `/internal/v1/health` 통계와 실시간 연결 수·상한·거절 수, 5초 캐시)와 수집 현황판(`/v1/ops/collector/{status,coverage,disk}`) 두 탭을 보인다. 화면과 알림 문구에는 증권사 이름과 점검 표현을 쓰지 않는다.

### 운영자가 정문에서 바꾸는 서비스 설정

- **방문자 공개 범위와 가입 설정은 `/ops`에서 바꾼다.** 가입 설정은 가입 열기·멈추기와 가입 상한이다. 방문자나 가입이 몰릴 때 바로 줄이려면 서버 PC 접속과 재시작을 기다릴 수 없기 때문이다. 경로는 `crates/api/src/ops/service_settings.rs`에 있다.
- **실시간 전체 연결 상한과 방문자 몫도 `/ops`에서 바꾼다.** 시세 노드를 재시작하면 이어진 연결이 모두 끊기기 때문이다. 방문자 몫은 1 이상이고 전체 상한보다 작아야 하며, 전체 상한은 `contract::ops::MAX_REALTIME_CONNECTIONS`까지다. 상한을 낮춰도 이미 이어진 연결은 끊지 않고 새 연결만 거절한다.
- **방문자 종목 상한, 같은 주소의 방문자 연결 상한, 계정당 연결 상한도 `/ops`에서 바꾼다.** 재시작 없이 다음 연결이나 다음 종목부터 적용하고, 이어진 연결과 받고 있는 종목은 그대로 둔다. 받는 범위는 `contract::ops::USAGE_CEILINGS`다. 로그인 계정의 종목 상한은 바꾸지 않는다.
- **전체 상한의 끝은 1,000이다.** 허브 작업(`spawn_hub`, `crates/feed-hub/src/server.rs`)은 한 번에 코어 하나만 쓰고, 바뀐 스트림마다 모든 연결을 훑는다([ADR 0115](0115-the-hub-sends-collector-data-as-soon-as-it-arrives.md)). 연결마다 종목 20개를 보는 합성 시세 초당 2,000건에서 이 작업은 1,000연결일 때 코어의 절반을, 3,000연결일 때 거의 전부를 써서 호가와 현재가 일부가 합쳐졌다. 측정 도구는 `crates/feed-hub/examples/load.rs`다. 환경 변수에는 이 끝을 적용하지 않으므로, 환경 변수로 1,000을 넘긴 서버는 `/ops`에서 1,000 이하로 고쳐야 저장된다.
- **상한은 `api`가 저장하고 `feed-hub`에 적용한다.** `api`는 `PUT /internal/v1/limits`와 `PUT /internal/v1/feed-limits`로 따로 보낸다(`crates/api/src/ops/hub_limits.rs`). 한쪽이 실패해도 다른 쪽은 보낸다. 저장 직후, `api`가 시작할 때, 그 뒤 20초마다 보낸다. 시세 노드는 저장소를 갖지 않아 재시작하면 환경 변수 값으로 시작하고, 1분 안에 저장한 값을 다시 받는다. 고르지 않은 묶음은 보내지 않는다. 처음 고를 때 시세 노드의 지금 상한을 읽지 못하면 이전 값을 기록할 수 없으므로 저장하지 않는다.
- **AI 보조 켜기·끄기와 하루 전체 예산도 `/ops`에서 바꾼다.** 비용이 튈 때 재시작을 기다릴 수 없기 때문이다([ADR 0077](0077-ai-assist-runs-on-an-operator-key-with-an-atomic-usage-ledger.md)). 공급자 키가 없으면 켤 수 없고, 예산은 0보다 크고 `contract::ops::MAX_ASSIST_DAILY_BUDGET_MICROS`까지다. 계정별 토큰 한도, 특정 계정의 한도, 모델은 바꾸지 않는다.
- **AI 보조의 계정별 기본 사용 횟수와 로그인 메일의 24시간 발송 수도 `/ops`에서 바꾼다.** 남용이나 발송 업체의 한도에 맞출 때 재시작을 기다릴 수 없기 때문이다. 이미 쓴 횟수와 보낸 수는 그대로 세고, 계정별로 따로 정한 한도가 앞선다. 공급자 키나 메일 서버가 없으면 바꿀 수 없다.
- **저장한 값이 환경 변수보다 앞선다.** 화면에서 한 번도 고르지 않았으면 환경 변수 값을 쓴다. 저장한 값은 재시작해도 남는다.
- **권한은 조회와 같은 순서로 확인한다.** 세션이 없으면 `401`, 운영자 역할이 없으면 `404`다. 쓰기는 같은 출처의 JSON 요청만 받는다.
- **바뀐 값과 감사 기록은 한 트랜잭션에 쓴다.** 바꾼 운영자 계정의 감사 로그에 `VisitorAccessChanged`, `SignupChanged`, `RealtimeLimitsChanged`, `AssistSettingsChanged`, `FeedLimitsChanged`, `AssistCallsChanged`, `MailLimitChanged`로 이전 값과 새 값을 남긴다. 같은 값을 다시 저장하면 기록하지 않는다. 환경 변수와 같은 값이라도 처음 고르면 기록한다. 그때부터 환경 변수를 바꿔도 고른 값이 남기 때문이다.
- **가입 상한의 법적 고지 조건은 정문에서도 같다.** `TIKK_API_LEGAL_READY=1`이 아니면 상한 100 이상을 거절한다. 이 조건은 환경 변수라서 정문에서 풀 수 없다.

### 관리 채널과 정문의 경계

- **프로세스, 키, 환경 변수를 바꾸는 조작은 Tailscale SSH(관리 채널)에 남긴다.** 프로세스와 수집기 재시작, 스크리너 강제 갱신·취소(`collector screener`), 수집 키 교체, 계정 차단 목록 갱신, env 변경, 히트맵 테마 CLI의 SSH 포워드가 여기에 속한다. 정문의 운영 쓰기는 카탈로그 게시, [ADR 0113](0113-two-layer-navigation-communication-panel-and-community-moderation.md)의 커뮤니티 운영, 위의 서비스 설정뿐이다.
- 퇴역 뒤 Tailscale에 남는 것은 SSH, 프리뷰(`8443 → 8082`, `VALLY_TAILNET_HOSTS`는 프리뷰 유닛에만 유지), 테마 CLI의 SSH 포워드뿐이다.

### 주문·자동감시·모으기와 폰 사용 범위

- **주문·자동감시·모으기는 정문 서버로 옮기지 않는다.** [ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md)대로 주문은 사용자 PC 직결 엔진(웹 금고 출처 워커, 데스크톱 앱의 같은 워커)에서만 나간다. 운영자도 같은 직결 경로를 쓴다.
- **자동감시와 모으기는 데스크톱 앱 전용으로 둔다.** 탭이 닫히면 멈추는 웹 자동감시는 안전장치로 신뢰할 수 없으므로 웹 실행 경로를 만들지 않는다.
- **폰은 보기 전용이다.** 정문에서는 키 없는 사용자와 같은 공용 실시간 범위만 보고, 주문과 자동감시는 PC와 데스크톱 앱에서 한다.

### 매매 복기, 셋업 이전, 테마 CLI 작업 공간

- **매매 복기 포렌식은 브라우저에서 계산한다.** `crates/server/src/trading/forensics.rs`와 `entry_intraday.rs`의 순수 계산을 `tokio` 없는 `crates/journal-core`와 WASM(`journal-wasm`)으로 빼고, 브라우저 워커가 직결 엔진의 체결 이력(`fills_range`, 확정일은 브라우저 IndexedDB 캐시)과 `shared-reads`의 시세를 받아 계산한다. 체결 내역이 사용자 PC를 떠나지 않는다. 직결 엔진의 `fills_range`는 키움에서 평일 하루에 `kt00007` 한 번, 한투에서 89일 이내 기간 조회이며 주문과 결과 대조보다 낮은 우선순위로 보낸다. 구간 나누기와 못 받는 경계 판정은 브라우저 일지 한 곳이 맡고, 증권사가 주지 않는 날은 확정일 캐시에 빈 날로 남기지 않는다. 한투 계좌의 지난 날은 데스크톱 앱에서만 본다.
- **진입 맥락과 메모는 계정 문서 `journal`에 저장한다.** 월별 문서(`id = <YYYY-MM>`)에 메모·태그·진입 때 화면 설정 맥락만 담고, 시세 파생값과 체결 원문은 넣지 않는다.
- **셋업 내보내기·가져오기는 웹이 `/v1/documents`로 처리한다.** 운영자 리스너의 `/api/setup/export`와 같은 묶음 형식을 쓴다. 모으기·자동감시 규칙은 같은 묶음을 데스크톱 앱이 가져온다.
- **히트맵 테마 CLI의 작업 공간은 운영자 계정의 `heatmap_themes/main` 문서다.** `tikk-api`에 카탈로그 토큰으로 지키는 내부 라우트(`GET/PUT /internal/v1/heatmap/workspace`, `GET /internal/v1/symbols`)를 두고, `scripts/themes.py`는 SSH 포워드로 정문 루프백에 붙는다. 작업 공간 계정은 `TIKK_API_CATALOG_WORKSPACE`로 지정한다.

### 백그라운드 수집 주체의 단일화

- **스크리너 갱신, ETF 원자료 수집, 운영 알림의 주체는 수집기다.**
  - 스크리너 저장소 갱신과 사본 내보내기는 [ADR 0075](0075-screener-store-is-updated-by-the-collector-and-servers-only-read-the-copy.md)의 `vally-screener.service`가 한다.
  - ETF PDF·좌수 수집은 수집기의 하위 명령(`collector etf run`)과 별도 유닛(`vally-etf.service`)이 장 마감 뒤 실시간 수집과 분리해 실행한다.
  - 실시간 멈춤과 상류 상태 텔레그램 알림은 `vally-collector-alert.service`가 보낸다. 모으기 결과 알림은 데스크톱 앱에 있다.

### 경로 분류의 기계적 검증

- 운영자 라우터의 모든 경로를 `scripts/operator-parity.toml`에 `front-door`, `user-pc`, `admin-channel`, `retired` 넷 중 하나로 분류한다. 정문에 아직 없는 `front-door` 항목에는 `pending = "<PR ID>"`를 단다.
- `scripts/operator_parity.py`가 `crates/server/src`(시험·`http_log.rs`·`public/` 제외)에서 `.route("...")`를 뽑아 대조표와 맞대고, 분류 없는 경로가 하나라도 있으면 종료 1로 막는다. `--strict`는 `pending`이 하나라도 남으면 종료 1을 낸다.

## 받아들인 위험

- **운영자도 키 없이는 상위 수집 종목만 실시간이다.** 운영자 리스너는 서버 키로 전 종목을 실시간으로 봤지만, 정문에서는 자기 PC의 직결 키가 그 몫을 맡는다.
- **폰에서 주문과 자동감시를 할 수 없다.** 모바일 브라우저의 SharedWorker 제약과 통신사 IP 변동 때문에 폰은 보기 전용으로 두고 주문은 PC와 앱에서만 한다.
- **정문 운영 페이지에는 프로세스를 움직이는 단추가 없다.** 급할 때 폰으로 수집기를 재시작하려면 Tailscale 앱과 SSH 클라이언트가 필요하다.
- **`tikk-api` 재시작 뒤 시장 종합 장 마감 스냅샷이 첫 조회 전까지 빈다.** 기존 메모리 스냅샷 한계를 유지한다.
- **히트맵 테마 CLI 작업 공간이 운영자 개인 `heatmap_themes/main` 문서와 같다.** 운영자가 웹 히트맵에서 고친 내용이 곧 CLI가 읽는 작업 공간이지만, 명시적 게시 전에는 다른 사용자에게 보이지 않는 [ADR 0074](0074-heatmap-catalog.md)의 성질은 그대로 유지된다.

## 고려한 대안

- **정문에 프로세스 조작 단추를 두고 기기 서명으로 지키기.** 수집기 재시작과 스크리너 강제 갱신을 브라우저에서 바로 누를 수 있지만, 인터넷에 열린 정문에 프로세스를 움직이는 쓰기 경로가 생긴다. 조작은 Tailscale SSH 경계 안에 두는 편이 공격 표면이 작아 기각했다.
- **운영자 역할을 DB 표로 관리하기.** 재시작 없이 역할을 바꿀 수 있지만, 역할 부여 자체가 서버 관리 행위이고 요청마다 DB 조회가 든다. [ADR 0074](0074-heatmap-catalog.md)와 같이 서버 설정의 메모리 `AccountId` 집합으로 판정하는 편이 단순하고 빠르다.
- **체결 포렌식을 공용 서버에서 계산하기.** WASM 묶음 없이 기존 서버 코드를 바로 부를 수 있지만, 사용자의 체결 내역을 공용 서버로 보내야 해 개인정보 경계가 넓어진다. 브라우저 계산으로 체결 내역이 PC를 떠나지 않게 했다.
- **단계 A(리스너 내림)에서 멈추고 `vally-server.service`를 살려 두기.** 서버 PC에 프로세스·SQLite·배포 단계가 그대로 남아 운영자 서버 은퇴 목표가 반만 달성된다.
- **자동감시를 웹 엔진 워커에서도 실행하기.** 브라우저 탭이 닫히거나 절전 상태가 되면 감시가 멈춰 손절·조건 감시 안전장치로 신뢰할 수 없으므로 데스크톱 앱 전용으로 정했다.

## 관련 결정

- [ADR 0036](0036-remote-access-goes-through-tailscale-serve-and-a-configured-tailnet-name.md): 운영자 리스너의 `tailscale serve` 443 입구는 단계 A에서 내린다. 퇴역 뒤 tailnet 원격 접근은 서버 관리(SSH)와 프리뷰(`8443 → 8082`)에만 남는다.
- [ADR 0040](0040-the-public-listener-serves-browser-logins-and-shared-data-apart-from-the-operator-listener.md): 운영자 화면은 `tikk-api`의 `/v1/ops/*`가 맡고, `VALLY_COLLECTOR_ADMINS`와 `/api/public-usage`는 `TIKK_API_OPERATORS`와 `/v1/ops/status`로 대체한다.
- [ADR 0074](0074-heatmap-catalog.md): 히트맵 테마 큐레이션 작업 공간은 운영자 계정의 `heatmap_themes/main` 문서이고, 게시 스냅샷과 작업 공간을 나눈다.
