# 주식 모으기는 서버 스케줄러가 로컬 SQLite 규칙으로 실행한다

사용자가 확정한 **주식 모으기** 설계를 이 저장소에 맞게 구체화한다(2026-11-29). **주식 모으기**는 국내 주식과 ETF를 KRX 정규장에 주기적으로 매수하는 기능이고, 작업 영역 밖의 독립 **페이지**(`/accumulate`)로 **세로 메뉴**에 둔다([ADR 0033](0033-pages-live-outside-the-workspace.md)). `vally-server`가 로컬 SQLite([ADR 0006](0006-user-data-in-sqlite.md))에 규칙을 두고 스케줄러로 실행하므로 브라우저를 닫아도 동작한다.

확정 설계와 현재 코드가 어긋나는 다섯 지점은 아래 기본안으로 구현한다. 사용자가 다른 방향을 원하면 해당 항목을 뒤집고 이 문서를 고친다.

- (2026-12-05 개정) 앱 모으기는 실행 전에 키 주인을 확인한다. 웹 예약 실행은 끈다. [ADR 0082](0082-orders-and-own-realtime-run-on-the-user-pc-and-the-hub-only-redistributes-what-the-collector-receives.md).
- (2026-12-07 개정) 앱 모으기는 서버 스케줄러와 로컬 SQLite가 아니라 엔진 워커가 실행한다. 규칙·이력은 서버 문서이고 `(규칙, 관측일)` 회차를 서버에 먼저 기록한다. 판단 순서·놓친 회차·15:40 정산은 그대로다. 텔레그램 알림은 없다. [ADR 0086](0086-desktop-app-opens-the-web-ui-and-wasm-engine-while-the-shell-only-bridges-login-kis-and-updates.md).

## 먼저 확인받을 다섯 기본안

1. **`user_id` 열을 두지 않고, 멱등 키는 `(rule_id, trading_day)`로 둔다.**
   - 확정 설계는 `(user_id, rule_id, trading_day)`를 전제했지만, `AppDb`(`vally.db`)의 어느 표에도 `user_id` 열이 없다. DB 파일 하나가 설치 하나, 소유자 한 명(`local_owner`), **투자구분** 하나(`kiwoom_environment`, [ADR 0030](0030-kiwoom-mock-trading-runs-as-its-own-server-process.md))의 것이다.
   - 격리는 기존처럼 DB 파일 단위로 유지한다. 예정 실행의 1일 1회 멱등 가드는 `accumulate_runs`의 부분 유일 색인 `UNIQUE (rule_id, trading_day) WHERE trigger = 'scheduled'`가 맡는다.
   - 새 표는 `crates/server/src/db.rs`의 `HOLDS_USER_DATA`에 더해 사용자 자료 DB 판정에 포함한다.
2. **계정 서버 셋업 동기화에 넣지 않고, 공개 모드에서는 페이지를 열지 않는다.**
   - 같은 `vally-server`에 붙은 브라우저끼리는 자동으로 같은 규칙과 이력을 본다.
   - **셋업** 동기화([ADR 0024](0024-setup-storage-and-sync.md))에 규칙을 넣으면 서로 다른 PC의 엔진 둘이 같은 규칙을 받아 각자 발주하는 이중 매수가 생긴다. 그래서 규칙과 실행 이력은 로컬 SQLite에만 둔다.
   - **데스크톱 앱**의 **개인 엔진**([ADR 0045](0045-desktop-app-runs-a-personal-engine-and-the-server-keeps-login-and-shared-data.md), [ADR 0048](0048-personal-engine-child-process-run-secret-keychain-and-loopback-login.md))은 앱을 닫으면 같이 꺼지므로 앱이 꺼진 동안에는 실행되지 않는다. 이 제약을 화면 도움말에도 적는다.
   - **공개 모드**([ADR 0038](0038-user-kiwoom-keys-stay-in-the-browser-and-collection-runs-on-one-server.md), [ADR 0040](0040-the-public-listener-serves-browser-logins-and-shared-data-apart-from-the-operator-listener.md), [ADR 0041](0041-browser-keys-are-locked-by-default-and-the-kiwoom-engine-runs-in-the-browser-as-wasm.md))에서는 사용자 증권사 키가 공용 서버에 없으므로 `/accumulate` 페이지와 라우트를 노출하지 않는다.
3. **실행 모드는 화면에 "모의 실행"과 "실주문", 코드에 `DryRun`과 `Live`로 적는다.**
   - [용어집](../../GLOSSARY.md)에서 "모의"는 이미 **투자구분**(키움 모의투자, `KiwoomEnvironment::Mock`)을 뜻하고 "모의 모드"는 피할 말이다.
   - 규칙의 모드는 **모의 실행**과 **실주문**으로 구분한다. 배지처럼 좁은 자리에서만 "모의"로 줄인다. 코드 식별자에는 `Mock`을 쓰지 않고 `DryRun`과 `Live`만 쓴다.
   - **투자구분**이 모의인 서버(`VALLY_KIWOOM_ENV=mock`)에서 **실주문** 규칙은 키움 모의투자로 실제 주문 요청을 보낸다.
4. **텔레그램 알림은 기존 수집 운영용 설정 파일 하나를 그대로 쓰고, 파일이 없으면 이력에만 남긴다.**
   - 현재 서버의 텔레그램 설정은 `VALLY_COLLECTOR_TELEGRAM`(없으면 홈 기본 경로) 파일 하나뿐이다.
   - 모으기 실행기는 `AlertSink`(`TelegramSink`와 시험용 `MemorySink`)로 그 설정을 주입받아 쓴다. 설정 파일이 없으면 알림 없이 `accumulate_runs`에만 남기고, 사용자별 텔레그램 설정 화면은 만들지 않는다.
   - 알림을 보내는 사유는 예수금 부족(`insufficient_cash`), 거래정지(`halted`), VI 발동 중(`vi_active`), 계좌 미연결·인증 차단(`account_unavailable`), 발주 결과 불명(`failed`)으로 한정한다. 텔레그램 전송 실패는 규칙 실행과 기록을 막지 않는다.
5. **휴장일은 수집기 달력 파일을 먼저 따르고, 파일이 없으면 주말만 휴장으로 본다.**
   - 서버에는 별도 달력 크레이트가 없고, `crates/server/src/premarket/mod.rs`의 `is_closed_by_calendar_files`가 수집기 달력 폴더의 `overrides.json`과 `holidays-YYYY.json`을 읽어 `Option<bool>`을 반환한다.
   - 이 함수를 서버 공용 모듈로 옮겨 `premarket`과 `accumulate`가 함께 쓴다. 달력 파일이 답을 주면 그 답을 따르고, 파일이 없어 `None`이면 주말만 휴장으로 본다.
   - 달력 파일 없이 평일 공휴일에 발주를 시도해 증권사가 장 종료로 거절하면(`crates/server/src/trading/service.rs`의 `is_kiwoom_market_closed` 기준), 그 회차를 스킵으로 남기지 않고 다음 **관측일**로 미룬다.
   - 휴장일 이동 규칙은 다음과 같다. 매주·매월 예정일이 휴장일이면 그 뒤 첫 관측일에 실행한다. 매일 규칙은 관측일마다 실행한다.

## 한 회차의 판단 순서

스케줄러가 한 회차를 평가할 때는 규칙, 전역 설정, 오늘 실주문 누계, 기준가, 계좌 상태, 종목 상태를 입력으로 받는 순수 함수가 아래 순서대로 판정한다.

1. **전체 일시정지** 켜짐이면 `skipped` / `paused`.
2. 계좌 미연결, **주문 사용** 꺼짐, **인증 차단**, 결과 불명 명령 대기(`UnknownPending`)이면 `skipped` / `account_unavailable` (텔레그램 알림).
3. 거래정지이면 `skipped` / `halted` (알림), VI 발동 중이면 `skipped` / `vi_active` (알림). 거래정지 사전 판독 수단은 실행기 구현 PR에서 코드로 확인하고, 사전 판독이 불가하면 증권사 거절 응답으로만 가린 뒤 이 문서에 개정 줄을 단다.
4. 현재가를 얻지 못하면 `skipped` / `no_price`.
5. **매수 상한가**가 있고 기준가가 상한가를 넘으면 `skipped` / `over_price_cap`.
6. 수량 계산. 정액 규칙은 `예산 = amount_won + (이월 켜짐이면 carry_won)`, `수량 = ⌊예산 ÷ 기준가⌋`로 계산한다. 수량이 0이면 `skipped` / `under_one_share`이며 이월이 켜졌으면 예산 전체를 **이월 잔여금**으로 남긴다. 정량 규칙은 지정 수량 그대로 쓴다.
7. 오늘 실주문 누계에 이번 금액을 더한 값이 **일일 한도**를 넘으면 `skipped` / `over_daily_limit`.
8. 이번 금액이 계좌의 고액 확인 기준(`confirm_won`, [ADR 0029](0029-order-window-sends-cash-limit-orders.md)) 이상이면 `skipped` / `needs_confirmation`. 스케줄러는 `confirm_high_value`를 스스로 켜지 않는다.
9. 매수 가능 금액이 부족하면 `skipped` / `insufficient_cash` (알림).
10. **모의 실행** 규칙이면 `dry_run`으로 기록하고 끝낸다. **실주문** 규칙이면 발주한다.

보조 규칙은 다음과 같다.

- **기준가.** 시장가와 현재가 지정가는 현재가, 최유리 지정가는 매도 1호가(없으면 현재가)다.
- **일일 한도 소진.** 실주문만 하루 한도를 소진한다. 모의 실행 규칙은 7번을 "실주문이었다면 넘겼을지"만 판정하고 한도를 줄이지 않는다.
- **모의 실행 상태 갱신.** 예정 실행의 모의 실행은 가상 누적 수량, 누적 매입액, 이월 잔여금을 갱신한다.
- **수동 1회 모의 실행**(`trigger = 'manual'`). 미리 보기 전용이다. `accumulate_runs`에 한 줄만 남기고 규칙 상태, 일일 한도, 예정 실행 멱등 가드, 텔레그램 알림을 건드리지 않는다.
- **모의 실행에서 실주문 전환.** 확인 대화상자의 명시적 확인(`confirmLive`)과 `X-Vally-Order: 1` 헤더가 필요하다. 전환 시 가상 누적 수량과 누적 매입액은 0으로 되돌리고, 이월 잔여금은 유지한다.

## 발주, 체결 대조, 장 마감 정산

- **발주 전 선기록과 결정적 명령 ID.** 발주 전에 `accumulate_runs`에 `pending` 행을 먼저 넣는다. 부분 유일 색인에 걸리면 그날 이미 실행한 회차이므로 조용히 끝낸다. 이어 `Accounts::place`를 부르며 `venue`는 항상 `Krx`로 고정한다. `command_id`는 `acc-<rule_id 앞부분>-<YYYYMMDD>`처럼 규칙과 관측일로 결정되게 만들어 서버 재시작 뒤 재전송해도 주문 일지(`order_commands`)가 같은 명령으로 본다.
- **거절과 결과 불명.** 주문 일지가 `rejected`면 증권사 거절 사유를 닫힌 `SkipReason`으로 옮겨 `skipped`로 기록한다. 응답을 읽지 못해 `unknown`이 되면 `failed`(사유는 결과 불명, 텔레그램 알림)로 남기고 다시 보내지 않는다. 이후 `vet`가 결과 불명 명령이 남은 계좌의 새 주문을 막으므로 다음 회차는 `account_unavailable`이 된다.
- **체결 대조와 15:40 정산.** `Accounts::subscribe_changes()`의 체결 통지와 `executions_on` 조회로 주문번호를 대조해 `filled_quantity`와 `filled_amount_won`을 채운다. 장 마감 뒤 15:40(KST)에 그날의 `pending` 행을 한 번 정산한다. 체결분으로 규칙의 `total_quantity`와 `total_cost_won`을 올리고, 이월이 켜진 정액 규칙은 `carry_won = max(0, 예산 - filled_amount_won)`으로 갱신한다. 미체결 잔량은 당일 주문이라 증권사가 마감 시 없앤다. 체결 수량이 0인 전량 미체결 행은 `skipped` / `unfilled`로 마감한다.

## 놓친 회차 규칙

서버가 규칙의 예정 시각(`at_minute`, 09:05~15:15)에 꺼져 있었다가 다시 켜졌을 때는 다음 두 경우로 나눈다.

- 같은 관측일 15:15(KST) 전에 켜지면 그때 해당 회차를 실행한다.
- 같은 관측일 15:15(KST)를 지난 뒤 켜지면 그날의 놓친 예정 회차를 `skipped` / `missed`로 남기고, 다음 관측일로 넘기지 않는다.

## 저장과 경계

- 표는 `0031_accumulate.sql`에 모두 `STRICT`로 둔다(`accumulate_settings`, `accumulate_rules`, `accumulate_runs`). 금액은 원 단위 정수다.
- `accumulate_runs.rule_id`에는 외래 키를 걸지 않고 `code`와 `account_ref`를 행에 복사해 규칙을 지운 뒤에도 실행 이력이 깨지지 않게 한다.
- 스케줄러는 상주 작업 하나로 돌며 `Clock`(`now`, `sleep_until`)을 통해 예정 시각을 기다리고 규칙·설정 변경 시 `watch` 채널로 깨어난다. 실행은 직렬로 처리해 기존 주문 대기열 규칙을 따른다.
- API는 `/api/accumulate` 아래에 두고 모든 쓰기에 `guard_writes`를 건다. 규칙 생성·수정은 새 규칙을 `DryRun` 기본값으로 두고, `Live` 생성·전환에는 `confirmLive`와 `X-Vally-Order: 1` 헤더를 요구한다.
- 시장가와 최유리 지정가 지원은 기존 주문 경로([ADR 0029](0029-order-window-sends-cash-limit-orders.md)의 "보통 지정가만 허용")를 넓히는 별도 PR에서 공식 증권사 명세 근거를 확인한 뒤 추가한다.

## Considered Options

- **계정 서버 셋업으로 모으기 규칙을 동기화.** 여러 PC의 개인 엔진이 같은 규칙을 내려받아 동시에 매수할 위험이 크다. 엔진 간 분산 잠금이 없는 현재 구조에서는 안전하지 않아 제외했다.
- **`accumulate_*` 표에 `user_id` 열 추가.** 현재 `AppDb`의 어떤 표에도 `user_id`가 없고 소유자 격리가 DB 파일 단위다. 쓰이지 않는 열을 넣으면 다른 표와 모델이 어긋난다.
- **놓친 회차를 다음 관측일로 이월 실행.** 서버가 며칠 꺼져 있다가 켜질 때 밀린 회차가 한날에 몰려 의도치 않은 대량 매수가 일어난다. 같은 날 15:15 전까지만 실행하고 이후는 `missed`로 기록한다.
- **스케줄러가 고액 확인(`confirm_high_value`)을 자동 승인.** 1억 원 이상 주문 보호([ADR 0029](0029-order-window-sends-cash-limit-orders.md))를 무인 실행이 우회하게 된다. 자동 승인 대신 `needs_confirmation`으로 스킵한다.
- **사용자별 텔레그램 설정 화면 신설.** 알림 설정 저장·검증·암호화 경로를 새로 만들어야 한다. 기존 운영 텔레그램 설정을 `AlertSink`로 재사용해 범위를 묶었다.

## Consequences

- PR 1에서 키움·한투 주문 경로에 시장가와 최유리 지정가를 추가할 때 공식 명세 출처를 `docs/sources/`에 남기고 [ADR 0029](0029-order-window-sends-cash-limit-orders.md)에 개정 줄을 단다.
- 데스크톱 앱 사용자는 앱을 닫으면 예약 매수가 돌지 않으므로, 상시 실행이 필요하면 별도 `vally-server` 프로세스를 유지해야 한다.
- 달력 파일이 없는 환경에서는 평일 공휴일에도 첫 시도가 증권사까지 나갈 수 있으며, 증권사 장 종료 거절 시 다음 관측일로 미뤄진다.
- `accumulate_runs`는 `rule_id` 외래 키 없이 스냅샷 열(`code`, `account_ref`)을 보관하므로 규칙 삭제가 감사 이력을 지우지 않는다.

## 개정 (2026-11-29, PR 3 VI·거래정지 사전 판독 확인)

- **VI 발동 판독.** `MarketHub`가 관리하는 `ViBoard`(키움 `1h` 실시간·`ka10054` 백필과 한투 `H0STCNT0` VI 판독 모두 반영, 5분 만료)를 `HubHandle::is_krx_vi_active`로 조회한다.
- **거래정지 사전 판독 범위.** 키움이 시세 공급원일 때 종목 목록(`ka10099`)의 `auditInfo`에서 파싱한 `ExcludeKind::TradingHalted`가 `SymbolDirectory::screener_listing()`에 남는다. 실행기는 이 목록으로 장 시작 전부터 걸린 거래정지 종목을 사전 스킵(`halted`, 텔레그램 알림)한다.
- **사전 판독 한계.** `ka10099` 목록은 서버 기동과 매일 07:45에 갱신되며, 키움 단건 시세(`ka10001`)·실시간 체결이나 한투 종목 마스터·현재가 조회(`FHKST01010100`)에는 장중 거래정지 플래그가 없다(한투는 `screener_listing`도 채우지 않는다). 따라서 장중에 새로 걸린 거래정지나 한투 시세 공급원 환경의 거래정지는 사전 판독할 수 없고, 실주문 발주 단계(PR 4)의 증권사 거절 응답으로 가린다.

여러 사용자 서비스에서는 공개 모드에도 모으기를 연다. 규칙은 서명된 `accumulate_rules` 문서이고 실행은 여러 날 임대로 한다([ADR 0065](0065-multi-day-lease-keeps-a-sealed-broker-key-that-only-gateway-cells-open-for-signed-accumulate-rules.md)).
