# 운영자도 정문만 쓰고, 운영 화면은 읽기 전용 운영 라우트이며, 서버를 움직이는 조작은 관리 채널에 남긴다

지금 서버 PC에는 공용 정문(`tikk-api`, `tikk-feed`. 함께 있던 `tikk-gw`는 [ADR 0085](0085-gateway-cells-are-retired-and-orders-run-only-on-user-pcs.md)로 퇴역)과 별도로 1인용 운영자 리스너(`vally-server`, `tailscale serve` 443)가 함께 떠 있다. 이 이중 구성은 배포 절차, SQLite 사용자 DB, 스크리너·ETF 쓰기 경로, 운영자 시세·주문 키 관리를 두 벌로 남긴다.

[ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md)가 주문·계좌·내 종목 실시간을 사용자 PC 직결 엔진으로 옮기고 공용 실시간을 수집기 탭으로 단일화했다. 정문에는 이미 백테스트, 유사 패턴, 스크리너 읽기 사본, 고래 창, 문서 9종, 히트맵 카탈로그 게시가 들어 있다. 사용자가 2026-12-06 승인한 운영자 서버 은퇴 설계(`operator-parity-fable`)에 따라 운영자도 `https://tikk.trading` 정문만 쓰고, 서버 PC의 운영자 리스너와 `vally-server.service`를 두 단계로 내린다. 이 결정이 없애는 대상은 서버 PC의 `vally-server` 운영 배포이며, 데스크톱 앱의 개인 엔진과 프리뷰(`tailscale serve` 8443 → 8082)는 남긴다.

## 정한 것

### 운영자 리스너의 2단계 퇴역

- **단계 A(리스너 내림)**는 `tailscale serve --https=443 off`로 운영자 리스너 입구를 닫는다. 전제 조건은 직결 통합 배포 첫날 점검표 통과, 운영자 라우터 경로 대조표(`docs/operator-parity.toml`)의 미분류·`pending` 0건(`scripts/operator_parity.py --strict`), 운영자 동등성 e2e 통과, 운영자 자료 이전 완료, 테마 CLI 정문 전환 확인, 운영자 서버의 키 비움(주문·시세 키 0개, 모으기·자동감시 규칙 끔), 수집기 알림 시험 발송이다. 되돌리기는 `tailscale serve` 한 줄이며, 단계 A 이후 정문에서 바뀐 문서는 `vally.db`로 되돌아가지 않으므로 되돌린 동안 운영자 리스너는 읽기용으로만 쓴다.
- **단계 B(프로세스 정지)**는 단계 A 뒤 5거래일 동안 운영자 리스너를 다시 올리지 않았고, 스크리너 사본과 ETF 원자료의 쓰는 주체가 수집기로 넘어간 뒤 3거래일 무사하며, 정문이 읽는 파일 가운데 `vally-server`만 쓰는 것이 없을 때 `vally-server.service`를 멈춘다. `vally.db`, 주문 명령 저널, `server.env`, 유닛 파일은 권한 600 사본으로 서버 PC 안에 백업하고, `vally.db`와 스크리너 원본은 30일 동안 지우지 않는다.
- 두 단계의 기계적 판정은 `deploy/operator-retire check --stage a|b`가 수행한다. 서버 PC 운영 변경은 단계마다(서버 PC 준비, 자료 이전, 단계 A, 단계 B) 묶어 승인을 받은 뒤 실행한다.

### 운영자 역할과 읽기 전용 운영 라우트

- **역할은 닫힌 열거형 하나다.** `Role { Operator, CatalogEditor }`를 두고 `Operator`는 `CatalogEditor`를 포함한다. 운영자 허용 목록은 서버 설정 `TIKK_API_OPERATORS`(base64url `AccountId` 목록, `TIKK_API_CATALOG_EDITORS`와 같은 형식과 같은 파서, 초판은 같은 계정)로 받고 시작 때 메모리 집합으로 읽어 요청마다 DB 조회 없이 판정한다.
- **`/v1/ops/*`는 `GET`만 허용한다.** 라우터 빌더 타입이 `GET` 외 메서드를 받지 못하게 막는다. 세션이 없으면 `401`, 세션 계정에 `Operator` 역할이 없으면 경로 존재를 알리지 않도록 `404`로 답한다. `SessionView`에는 UI 표시용 `roles: Vec<Role>`을 더하되, 서버는 요청마다 메모리 집합으로 권한을 다시 확인한다.
- **운영 화면의 격리와 감사.** 운영 라우터는 자체 동시 처리 상한(2)과 자체 읽기 한도(계정당 2/초, 버스트 10)를 가져 무거운 운영 조회가 일반 사용자 읽기 풀을 쓰지 않게 막는다. 운영 화면 열람은 `AuditEvent::OpsViewed { surface }`로 표면(`status`, `collector`)과 세션당 1시간에 한 번만 응답 뒤에 기록한다.
- 정문 운영 페이지(`/ops`)는 서비스 상태(`/v1/ops/status`, 프로세스 안 지표와 `feed-hub` `/internal/v1/health` 통계, 5초 캐시)와 수집 현황판(`/v1/ops/collector/{status,coverage,disk}`) 두 탭을 보인다. 화면과 알림 문구에는 증권사 이름과 점검 표현을 쓰지 않는다.

### 관리 채널과 정문의 경계

- **서버 상태를 바꾸는 조작은 Tailscale SSH(관리 채널)에 남긴다.** 수집기 재시작, 스크리너 강제 갱신·취소(`collector screener`), 수집 키 교체, 계정 차단 목록 갱신, env 변경, 히트맵 테마 CLI의 SSH 포워드가 여기에 속한다. 정문에는 카탈로그 게시 외의 운영 쓰기 경로를 늘리지 않는다.
- 퇴역 뒤 Tailscale에 남는 것은 SSH, 프리뷰(`8443 → 8082`, `VALLY_TAILNET_HOSTS`는 프리뷰 유닛에만 유지), 테마 CLI의 SSH 포워드뿐이다.

### 주문·자동감시·모으기와 폰 사용 범위

- **주문·자동감시·모으기는 정문 서버로 옮기지 않는다.** [ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md)대로 주문은 사용자 PC 직결 엔진(웹 금고 출처 워커·데스크톱 앱 개인 엔진)에서만 나간다. 운영자도 같은 직결 경로를 쓴다.
- **자동감시와 모으기는 데스크톱 앱 전용으로 둔다.** 탭이 닫히면 멈추는 웹 자동감시는 안전장치로 신뢰할 수 없으므로 웹 실행 경로를 만들지 않는다.
- **폰은 보기 전용으로 받아들인다.** 정문에서는 키 없는 사용자와 같은 공용 실시간 범위만 보고, 주문과 자동감시는 PC와 데스크톱 앱에서 한다.

### 매매 복기, 셋업 이전, 테마 CLI 작업 공간

- **매매 복기 포렌식은 브라우저에서 계산한다.** `crates/server/src/trading/forensics.rs`와 `entry_intraday.rs`의 순수 계산을 `tokio` 없는 `crates/journal-core`와 WASM으로 빼고, 브라우저 워커가 직결 엔진의 체결 이력(`fills_range`, 확정일은 브라우저 IndexedDB 캐시)과 `shared-reads`의 시세를 받아 계산한다. 체결 내역이 사용자 PC를 떠나지 않는다. 직결 엔진의 `fills_range`는 키움에서 평일 하루에 `kt00007` 한 번, 한투에서 89일 이내 기간 조회이며 주문과 결과 대조보다 낮은 우선순위로 보낸다. 구간 나누기와 못 받는 경계 판정은 브라우저 일지 한 곳이 맡고, 증권사가 주지 않는 날은 확정일 캐시에 빈 날로 남기지 않는다(운영자 서버는 빈 날로 확정했다). 한투 계좌의 지난 날은 데스크톱 앱에서만 본다.
- **진입 맥락과 메모는 계정 문서 `journal`에 저장한다.** 월별 문서(`id = <YYYY-MM>`)에 메모·태그·진입 때 화면 설정 맥락만 담고, 시세 파생값과 체결 원문은 넣지 않는다.
- **셋업 내보내기·가져오기는 웹이 `/v1/documents`로 처리한다.** 운영자 리스너의 `/api/setup/export`와 같은 묶음 형식을 써서 운영자 `vally.db`의 셋업과 진입 맥락을 정문 운영자 계정 문서로 옮긴다. 모으기·자동감시 규칙은 같은 묶음을 데스크톱 앱이 가져온다.
- **히트맵 테마 CLI의 작업 공간을 운영자 계정의 `heatmap_themes/main` 문서로 옮긴다.** `tikk-api`에 카탈로그 토큰으로 지키는 내부 라우트(`GET/PUT /internal/v1/heatmap/workspace`, `GET /internal/v1/symbols`)를 두고, `scripts/themes.py`는 SSH 포워드로 정문 루프백에 붙는다. 작업 공간 계정은 `TIKK_API_CATALOG_WORKSPACE`로 지정하며 초판은 `TIKK_API_CATALOG_EDITORS`와 같다.

### 백그라운드 수집 주체의 단일화

- **스크리너 갱신, ETF 원자료 수집, 운영 알림의 주체를 수집기로 모은다.**
  - 스크리너 저장소 갱신과 사본 내보내기는 [ADR 0075](0075-screener-store-is-updated-by-the-collector-and-servers-only-read-the-copy.md)의 `vally-screener.service`로 전환한다.
  - ETF PDF·좌수 수집은 수집기의 새 하위 명령(`collector etf run`)과 별도 유닛(`vally-etf.service`)으로 옮겨 장 마감 뒤 실시간 수집과 분리해 실행한다.
  - 실시간 멈춤과 상류 상태 텔레그램 알림은 `vally-collector-alert.service`로 옮기고, 모으기 결과 알림은 데스크톱 앱에 남긴다.

### 경로 분류의 기계적 검증

- 운영자 라우터의 모든 경로를 `docs/operator-parity.toml`에 `front-door`, `user-pc`, `admin-channel`, `retired` 넷 중 하나로 분류한다. 아직 정문에 없는 `front-door` 항목에는 `pending = "<PR ID>"`를 단다.
- `scripts/operator_parity.py`가 `crates/server/src`(시험·`http_log.rs`·`public/` 제외)에서 `.route("...")`를 뽑아 대조표와 맞대고, 분류 없는 경로가 하나라도 있으면 종료 1로 막는다. `--strict`는 `pending`이 하나라도 남으면 종료 1을 내며 단계 A 판정의 입력이 된다.

## 받아들인 위험

- **운영자도 키 없이는 상위 수집 종목만 실시간이다.** 운영자 리스너는 서버 키로 전 종목을 실시간으로 봤지만, 정문에서는 자기 PC의 직결 키가 그 몫을 맡는다.
- **폰에서 주문과 자동감시를 할 수 없다.** 모바일 브라우저의 SharedWorker 제약과 통신사 IP 변동 때문에 폰은 보기 전용으로 두고 주문은 PC와 앱에서만 한다.
- **정문 운영 페이지에는 서버 조작 단추가 없다.** 급할 때 폰으로 수집기를 재시작하려면 Tailscale 앱과 SSH 클라이언트가 필요하다.
- **`tikk-api` 재시작 뒤 시장 종합 장 마감 스냅샷이 첫 조회 전까지 빈다.** 운영자 리스너의 SQLite 스냅샷 저장은 옮기지 않고 기존 메모리 스냅샷 한계를 유지한다.
- **히트맵 테마 CLI 작업 공간이 운영자 개인 `heatmap_themes/main` 문서와 같다.** 운영자가 웹 히트맵에서 고친 내용이 곧 CLI가 읽는 작업 공간이지만, 명시적 게시 전에는 다른 사용자에게 보이지 않는 [ADR 0074](0074-heatmap-catalog.md)의 성질은 그대로 유지된다.

## 고려한 대안

- **정문에 조작 단추를 두고 기기 서명으로 지키기.** 수집기 재시작과 스크리너 강제 갱신을 브라우저에서 바로 누를 수 있지만, 인터넷에 열린 정문에 서버 상태를 바꾸는 쓰기 경로가 생긴다. 조작은 Tailscale SSH 경계 안에 두는 편이 공격 표면이 작아 기각했다.
- **운영자 역할을 Postgres 표로 관리하기.** 재시작 없이 역할을 바꿀 수 있지만, 역할 부여 자체가 서버 관리 행위이고 요청마다 DB 조회가 든다. [ADR 0074](0074-heatmap-catalog.md)와 같이 서버 설정의 메모리 `AccountId` 집합으로 판정하는 편이 단순하고 빠르다.
- **체결 포렌식을 공용 서버에서 계산하기.** WASM 묶음 없이 기존 서버 코드를 바로 부를 수 있지만, 사용자의 체결 내역을 공용 서버로 보내야 해 개인정보 경계가 넓어진다. 브라우저 계산으로 체결 내역이 PC를 떠나지 않게 했다.
- **단계 A(리스너 내림)에서 멈추고 `vally-server.service`를 살려 두기.** ETF 수집과 알림 이전 작업을 건너뛸 수 있지만, 서버 PC에 프로세스·SQLite·배포 단계가 그대로 남아 운영자 서버 은퇴 목표가 반만 달성된다.
- **자동감시를 웹 엔진 워커에서도 실행하기.** 브라우저 탭이 닫히거나 절전 상태가 되면 감시가 멈춰 손절·조건 감시 안전장치로 신뢰할 수 없으므로 데스크톱 앱 전용으로 정했다.

## 이 ADR이 고치는 것

- [ADR 0036](0036-remote-access-goes-through-tailscale-serve-and-a-configured-tailnet-name.md): 운영자 리스너의 `tailscale serve` 443 입구를 단계 A에서 내린다. 퇴역 뒤 tailnet 원격 접근은 서버 관리(SSH)와 프리뷰(`8443 → 8082`)에만 남는다.
- [ADR 0040](0040-the-public-listener-serves-browser-logins-and-shared-data-apart-from-the-operator-listener.md): 운영자 리스너를 단계 A(리스너 내림)·단계 B(프로세스 정지)로 퇴역한다. 운영자 화면은 `tikk-api`의 읽기 전용 `/v1/ops/*`가 맡고, `VALLY_COLLECTOR_ADMINS`와 `/api/public-usage`는 `TIKK_API_OPERATORS`와 `/v1/ops/status`로 대체한다.
- [ADR 0074](0074-heatmap-catalog.md): 히트맵 테마 큐레이션 작업 공간을 `vally.db`에서 운영자 계정의 `heatmap_themes/main` 문서(`/internal/v1/heatmap/workspace`)로 옮긴다. 게시 스냅샷과 작업 공간 분리 원칙은 유지한다.
- [ADR 0075](0075-screener-store-is-updated-by-the-collector-and-servers-only-read-the-copy.md): `vally-screener.service`로의 쓰는 주체 전환 완료와 사본 모드 3거래일 무사 확인을 운영자 서버 단계 B 정지의 전제 조건으로 못 박는다.
