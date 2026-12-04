# 백테스트 서버 경로 `POST /api/backtest/run`

일·주·월·분기·년 주기의 백테스트를 서버에서 돌린다. 결정은 [ADR 0061](adr/0061-backtest-reads-the-screener-memory-edition-and-results-are-a-cache.md), 전략 코드 명세는 [`strategy-python.md`](strategy-python.md)다. 타입은 `crates/server/src/backtest_run.rs`의 `Backtest*`이고 `web/src/api/generated/Backtest*.ts`로 생성된다. 필드는 camelCase, 열거 값은 snake_case다.

## 요청

`BacktestRequest`(본문 한도 `2 × JSON_LIMIT + 16KB`):

| 필드 | 뜻 |
|---|---|
| `source` | 전략 코드 글자 |
| `params` | 선택. `[{ id, value }]`. 코드의 `param()` 기본값 대신 쓸 값. `id`는 코드에 나온 순서(0부터)다. 스윕이 쓴다 |
| `session` | 선택. 운영자 리스너에서 같은 화면(탭)을 가리키는 64자 이하 글자. 같은 `session`의 새 요청이 이전 실행을 멈춘다. 공개 리스너에서는 무시하고 계정을 쓴다 |

## 응답

`BacktestResponse`는 `kind`로 나뉜다. 둘 다 HTTP 200이다.

- `{ kind: "invalid", diagnostics }`: 코드가 컴파일 검사를 통과하지 못했다. 컴파일은 저장소를 읽기 전에 하므로, 스크리너 저장소가 비어 있어도 코드 오류를 먼저 알린다. `BacktestDiagnostic`마다 `line`, `col`, `endLine`, `endCol`(1부터), `category`(`blocked`·`outside_subset`·`syntax`·`invalid`·`limit`·`not_yet`), `message`(한국어)다.
- `{ kind: "done", result, cached }`: `cached`는 캐시에서 답했는지다.

`BacktestResult`:

| 필드 | 뜻 |
|---|---|
| `generation` | 계산에 쓴 스크리너 저장소 세대 |
| `name`, `period` | `strategy()`의 이름과 주기(`1D`·`1W`·`1M`·`1Q`·`1Y`) |
| `firstDay`, `lastDay` | 시뮬레이션한 첫·마지막 봉의 날짜(`YYYY-MM-DD`). 주기 봉은 그 봉의 마지막 거래일 |
| `stocks` | 신호를 계산한 종목 수 |
| `survivorsOnly` | 지금 상장된 종목만 판에 있다는 표시. 상장 이력 테이블(PR 16) 전까지 늘 `true`다 |
| `params` | 실제로 쓴 `param` 값(코드 순서) |
| `metrics` | `BacktestMetrics`. 계산할 수 없으면 `null`이다. 체결 기준: `startEquity`, `endEquity`, `totalReturn`, `cagr`, `maxDrawdown`(양수 비율), `sharpe`·`sortino`(무위험 수익률 0), `trades`(청산 체결 수, 분할 익절 몫을 따로 셈), `openTrades`, `winRate`, `payoffRatio`, `profitFactor`, `averageBarsHeld`. 곡선: `calmar`(CAGR ÷ MDD), `volatility`(연 변동성), `exposure`(봉마다 보유 금액 ÷ 자산의 평균), `turnover`(매수 금액 ÷ 평균 자산 ÷ 햇수), `longestDrawdownBars`(고점 아래에 머문 가장 긴 봉 수), `recoveryBars`(MDD 바닥에서 고점 회복까지 봉 수, 회복 못 하면 `null`), `monthlyWinRate`. 포지션 기준(같은 종목·같은 진입일의 체결을 묶고 전량 청산된 것만): `positions`, `positionWinRate`, `expectancy`(포지션당 평균 손익, 원), `averageReturn`, `sqn`(√N × 평균 수익률 ÷ 표준편차), `averageWin`·`averageLoss`(원, 손실은 양수), `bestTrade`·`worstTrade`(수익률), `maxConsecutiveLosses`(청산 순) |
| `equity` | `BacktestEquityPoint[]`(`date`, `equity`, `drawdown`). 2,000점을 넘으면 고르게 솎되 첫 점·마지막 점·가장 깊은 낙폭 점은 남긴다 |
| `monthly` | `BacktestMonth[]`(`year`, `month`, `value`): 월말 평가 자산의 연쇄 수익률 |
| `trades` | `BacktestTrade[]`: 최근 거래 500건(늦은 진입 순). `code`, `name`, `entryDate`, `entryPrice`, `quantity`, `exitDate`, `exitPrice`, `profit`, `returnPct`, `reason`(`signal`·`stop_loss`·`take_profit`·`trailing_stop`·`time_stop`, 미청산이면 `null`), `label`(`sell(label=)`), `barsHeld` |
| `tradeCount` | 전체 거래 수 |
| `elapsedMs` | 계산에 걸린 시간 |
| `benchmark` | `BacktestBenchmark` 또는 `null`(지수 종가가 하나도 없거나 분봉 전략). `index`(`"kospi"`·`"kosdaq"`), `name`, `fromDay`(종가가 처음 있는 날, 그 전은 시작값으로 둔다), `equity`(수익곡선과 같은 날짜에 시작 자산으로 맞춘 지수 곡선), `totalReturn`, `cagr`, `excessReturn`(전략 총수익률 − 지수 총수익률), `alpha`(연, 무위험 0), `beta`, `correlation`, `trackingError`(연), `informationRatio`(연), `upCapture`·`downCapture`(지수가 오른·내린 봉의 전략 수익률 합 ÷ 지수 수익률 합). 봉 수익률은 두 봉 모두 지수 종가가 있는 곳만 쓴다 |

## 실행

- 자료는 스크리너 메모리 판(`Edition`)이다. 실행 중 디스크를 읽지 않는다. 가격은 수정주가 원, `value`는 거래대금 원이다. 판에는 거래량이 0인 봉이 없다.
- 종목별 신호 계산은 코어 수(최대 8)만큼 나눠 돌리고, 시뮬레이션은 메모리 판의 열을 그대로 읽는다. 종목 전체 봉을 실수로 복사해 두지 않는다.
- 캐시는 `(컴파일한 전략의 정규 표현 SHA-256, 저장소 세대)`가 키다. 정규 표현은 규칙 값(주기·기간·자본·비중·손절 등), 진입·순위·청산 식을 펼친 글자, 실제로 쓴 `param` 값이다. 최근 64개를 메모리에 둔다. 서식·주석·빈 줄·쓰지 않는 변수만 다른 코드와, `param` 값으로 같은 숫자를 준 코드는 같은 캐시를 쓴다. 세대가 바뀌면 다시 계산한다. 계정 정보는 키와 결과에 들지 않으므로 같은 코드는 계정이 달라도 같은 캐시를 쓴다.
- 서버 전체 동시 실행은 2건이다. 넘으면 앞 실행이 끝날 때까지 기다린다.
- 같은 실행 주체(공개 리스너는 계정, 운영자 리스너는 `session`, 없으면 운영자 하나)의 새 요청은 이전 실행을 멈추고 그 뒤에 돈다. 연결이 끊긴 요청도 멈춘다. 멈춘 실행과 한도로 멈춘 실행은 캐시에 넣지 않는다.
- 실행 한 건의 시간 한도는 10초다. 넘으면 그 실행만 멈춘다.

## 판정 `POST /api/backtest/verdict`

전략의 표본 밖 유지력, 비용 2배 내성, 파라미터 둘레 지형을 한 번에 낸다.

- 요청: `BacktestRequest`(`source`, `params`, `session`). 실행 자리·시간 한도(10초)·멈춤 규칙·공개 리스너 관문은 `/api/backtest/run`과 같다. 코드 오류·분봉 전략·구간 분할 불가(`holdout` 기준일이 기간 밖이거나 봉이 2개 미만)는 400 `bad_request`다.
- 응답 `BacktestVerdict`:
  - `splitDay`: 봉인 구간이 시작하는 날짜(`YYYY-MM-DD`). 코드의 `holdout(pct)` 또는 `holdout(from="YYYY-MM-DD")`를 따르며, 생략하면 마지막 30%(봉 수 기준)를 쓴다.
  - `inSample`, `outOfSample`: 같은 `Simulation`을 `splitDay` 앞·뒤로 잘라 추가 시뮬레이션 없이 낸 `BacktestMetrics`.
  - `stressed`: 같은 신호를 재사용해 수수료와 슬리피지를 2배로 올려 한 번 더 시뮬레이션한 `BacktestMetrics`.
  - `neighbors`: 앞의 `param` 한두 개의 현재 값 둘레 칸(`dx`, `dy` ∈ `{-1, 0, 1}`, `(0, 0)` 제외, 최대 8칸)을 `SWEEP_BATCH = 4` 묶음으로 돌려 낸 검증 구간(`inSample`) 지표 배열(`BacktestNeighbor { dx, dy, inSample }`).
- 최근 실행 캐시에 신호와 시뮬레이션을 함께 두어(최대 2건) `/run` 직후 `/verdict`가 신호를 재사용한다. 판정 결과 자체도 `(정규 표현 SHA-256, 세대)`로 64건까지 캐시한다.

## 오늘 후보 `POST /api/backtest/candidates`

시뮬레이션을 돌리지 않고 신호만 계산해, 마지막 봉에서 진입 신호가 참이고 `universe(where=)`를 지난 종목을 `rank` 내림차순(동점은 종목코드 오름차순)으로 최대 50건 낸다.

- 요청: `BacktestRequest`(`source`, `params`, `session`). 코드 오류·분봉 전략은 400 `bad_request`이고, 공개 리스너 관문·실행 자리·시간 한도(10초)는 `/api/backtest/run`과 같다.
- 응답 `BacktestCandidates`:
  - `day`: 마지막 봉의 날짜(`YYYY-MM-DD`, 판에 해당 주기 봉이 없으면 `null`).
  - `generation`: 계산에 쓴 스크리너 저장소 세대.
  - `candidates`: `BacktestCandidate[]`(`code`, `name`, `rank`). `rank`를 쓰지 않았거나 그 봉 값이 유한수가 아니면 `null`이다.
- 최근 실행 캐시에 같은 `(정규 표현 SHA-256, 세대)`의 신호가 있으면 재계산 없이 추출한다. 후보 결과도 64건까지 캐시한다.

## 타점 `POST /api/backtest/trace`

거래 내역의 한 줄을 누르면 화면이 그 종목의 봉과 `plot` 계열을 받아 타점 차트를 그린다.

- 요청 `BacktestTraceRequest`: `source`, `params`(실행과 같음), `code`(종목코드).
- 응답 `BacktestTrace`: `code`, `name`, `period`, `bars`(`date`·`open`·`high`·`low`·`close`, 전략의 `start`~`end` 안, 최근 5,000봉까지), `plots`(`label`, 봉마다 값 또는 결측 `null`).
- 같은 메모리 판에서 그 종목 하나만 계산한다. 캐시하지 않는다. 코드 오류는 400, 판에 없는 종목은 404 `not_found`, 공개 리스너에서 로그인하지 않으면 401이다.
- 타점(매수·매도 화살표)은 화면이 실행 결과의 `trades`에서 그 종목 줄을 골라 그린다.

## 체결 제약과 환상 곡선

- 모든 실행에 `fills()` 기본값(거래량 5% 상한, 상·하한가 갇힘, 거래량 0 봉)이 적용된다. 코드에 `fills(...)`를 쓰면 그 값을 쓴다. 규칙은 [`strategy-python.md`](strategy-python.md) 8·9절이다.
- 결과의 `ghost`는 같은 신호를 비용(`costs`)과 체결 제약을 끄고 돌린 수익곡선이다(환상 곡선). 화면은 수익곡선에 점선으로 겹치고 마지막 날 차이를 %p로 보인다. 상장폐지 종목은 스크리너 저장소의 상장 이력 표(`listing_history`)에 남아 백테스트 판에 오르고(스크리너에는 나오지 않는다), 결과의 `delisted`가 그 수다. 이력은 스키마 9로 올린 때부터 쌓이므로 그 전 상장폐지분이 빠진 동안 `survivorsOnly`는 참이고 화면이 배지로 알린다.
- 분봉 전략(`strategy(period="60m")` 등)은 `/api/backtest/run`·`trace`·`sweep`이 `bad_request`("브라우저 실행기에서 돕니다")로 거절한다. 브라우저는 `crates/script-wasm`의 `runBacktest`(웹 워커 `web/src/features/backtest-page/minute/worker.ts`)로 같은 `crates/backtest` 코어를 돌려 `BacktestResult`와 같은 모양으로 답한다. 같은 봉이면 서버 결과와 같다(`backtest_run` 시험 `the_browser_runner_gives_the_server_core_result_on_the_same_bars`). 브라우저 봉에는 거래대금이 없어 `value`는 종가 × 거래량이다.
- 분봉 화면: `/backtest`는 코드의 `strategy(period=)`가 분봉이면 서버 실행을 건너뛰고 "분봉 받기" 칸을 보인다. 종목코드를 적으면 기간(코드의 `start`·`end`, 없으면 오늘까지 1년)과 예상 조회 수(`/api/bars` 1,000봉 쪽 기준)를 보이고, 20종목·1년·1년보다 오래된 시작·틀린 코드는 이유를 적어 막는다. 받기는 종목마다 `GET /api/bars?venue=krx&period=…&limit=1000&before=…`를 시작일보다 오래된 쪽이 나올 때까지 거슬러 부르며 종목별 진행률(쪽·봉 수)을 보인다. 받은 뒤에는 코드를 고칠 때마다 워커가 다시 돌린다. 스윕과 거래 추적은 분봉 전략에서 숨긴다.
- `GET /api/backtest/vi?code=005930&from=YYYY-MM-DD&to=YYYY-MM-DD`(공개 리스너는 로그인 필요): 수집 저장소의 KRX VI 기록으로 만든 단일가 구간. `covered`는 기록이 있는 날, `days[].intervals`는 `[시작, 끝]` 유닉스 초(같은 발동 시각끼리 짝짓고, 해제가 없으면 150초, 겹치면 합침). 기간은 1년 안. 분봉 받기가 종목마다 부르고 받은 구간을 워커에 넘긴다.
- 결과의 `badges`는 쓰인 계열의 한계를 알린다. `approximate`는 `market_cap`(오늘 상장주식수로 계산), `range`는 `program_net`·`whale_net`·`vi_count`(수집 시작일부터라 실행 범위를 그날부터로 줄임), `missing`은 자료가 아직 없는 계열(지수 일봉 미저장, 수집 자료 없음)이다. 화면은 상태 줄 아래에 배지로 보인다.
- 지수 일봉(`kospi`·`kosdaq`)은 스크리너 업데이트가 끝날 때 저장소 `index_daily`(스키마 10)에 받아 둔다. 코스피는 관측일 달력을 받는 같은 응답에서 저장한다.
- 거래세는 매도일의 법정 세율표(D9, [`strategy-python.md`](strategy-python.md) 8절 `costs`)를 기본으로 쓰고, `costs(tax=)`를 쓰면 그 값으로 덮어쓴다. ETF·ETN은 법정 세율이 0이다.

## 조건식에서 열기 `POST /api/backtest/from-screen`

조건식 메뉴의 "백테스트로 열기"가 보낸다. 본문은 조건식(`Screen`)이고, 응답 `BacktestFromScreen`은 `source`(전략 코드), `conditions`(옮긴 조건 수), `unsupported`(옮기지 못한 것과 이유)다. 변환 규칙은 `crates/server/src/screener/to_code.rs`이다.

- 일봉 조건 14종(신고가·신저가·값 범위·등락률·근접·급증·이평 위치·정배열·이평 교차·RSI·MACD·스토캐스틱·볼린저·일목)은 같은 뜻의 식으로 옮긴다. 최근 N봉은 `count(조건, N) > 0`이다. 지표의 모든 선이 계산된 봉에서만 참이 되도록 `defined()`를 붙인다.
- 같은 메모리 판·같은 관측일에서 변환 코드의 마지막 봉 선택이 스크리너 결과와 같음을 대조 시험(`screener::to_code::tests`)으로 고정한다.
- 시장·종목 종류 범위는 `universe(markets=…, exclude=…)` 한 줄로 옮긴다. 관리종목·거래정지 같은 상태 제외는 오늘 지정 상태라 미래참조이므로 옮기지 않고 `unsupported`에 적는다.
- 주·월봉 조건은 옮기지 않는다. 스크리너는 진행 중인 주·월봉으로 판정하고 전략 코드의 `tf()`는 끝난 봉만 보므로 같은 종목을 고르지 않는다.
- 시가총액·프로그램·고래·VI 조건은 그 계열(PR 16) 전에는 옮기지 못한다.
- 매수 신호만 옮기고 청산은 `time_stop(20)`으로 둔다. 사용자가 이어서 고친다.

## AI 도우미 `/api/script/assist`

자연어 1층(서버 프록시, [ADR 0063](adr/0063-natural-language-has-three-layers-and-llm-output-passes-the-compile-check.md))이다. 화면은 0층 해석기가 못 읽은 말이 있을 때만 보낸다.

- `GET`: `ScriptAssistStatus { enabled, usage }`. `enabled`는 운영자 키가 있는지다. `usage`는 오늘·이번 달 사용량(`spent`)과 이 계정의 한도(`limits`)다.
- `POST`: 본문 `ScriptAssistRequest { source, sentence, mode: "new" | "edit" }`. `new`면 지금 코드를 보내지 않는다. 말은 1,000자, 코드는 64KB까지다.
- 응답 `ScriptAssistResponse`(`kind`로 가른다).
  - `done { source, attempts, usage }`: 컴파일 검사를 통과한 코드 전체다.
  - `failed { reason, attempts, diagnostics, usage }`: 세 번 물어도 통과하지 못했거나, 공급자가 거절했거나, 출력 한도에서 잘렸다. 코드는 적용하지 않는다.
  - `limited { reason, retryAt, usage }`: 한도나 요청 간격에 걸려 LLM을 부르지 않았다. `retryAt`은 `YYYY-MM-DD HH:MM`(KST)이다.
  - `unavailable { reason }`: 운영자 키가 없거나 공급자에 닿지 못했다.
- 사용자: 공개 리스너는 로그인한 계정의 계정 ID, 운영자 리스너는 `local` 하나다.

### 순서

1. 요청 간격 하한을 본다. 걸리면 `limited`.
2. 묻기 전마다 하루·한 달의 호출 수와 토큰 수를 한도와 견준다. 첫 질문에서 걸리면 `limited`, 재질의에서 걸리면 `failed`다.
3. 답을 받으면 호출 1회와 토큰(입력 + 캐시 쓰기 + 캐시 읽기 + 출력)을 그 날짜 줄에 더한다. 연결 실패처럼 답이 없으면 더하지 않는다.
4. 돌아온 코드를 서버에서 컴파일 검사한다. 떨어지면 직전 코드와 오류 문장을 붙여 다시 묻는다(모두 세 번).

### 보내는 것

`crates/server/src/script_assist/prompt.rs`가 만들고 `script_assist::tests`가 본문 전체를 고정한다.

- `system`: [`strategy-python.md`](strategy-python.md) 13절의 지시문 하나. 프롬프트 캐시(`cache_control`)를 건다.
- `messages`: 사용자 말 하나. 지금 코드(`edit`일 때), 이번에 한 말, 재질의면 직전 코드와 오류 문장. 이전 대화, 계좌, 주문, 증권사 키, 시세, 다른 사용자의 전략은 싣지 않는다.
- `output_config`: `effort: "low"`, `{ source: string }` JSON 스키마.
- `fallbacks: "default"`(머리 `anthropic-beta: server-side-fallback-2026-07-01`): 안전 분류기가 거절하면 공급자가 다른 모델로 다시 답한다. `VALLY_LLM_FALLBACKS=off`로 끈다.
- 키는 머리 `x-api-key`에만 싣는다. 말, 코드, 응답 본문은 저장하거나 로그에 남기지 않는다. 로그에는 시도 번호와 토큰 수만 남는다.

### 저장

사용자 자료 DB의 `llm_usage(user_id, day, calls, input_tokens, output_tokens)`가 계정·날짜(KST)별 사용량이다. 하루는 KST 자정, 한 달은 1일에 끊는다. 계정별 한도는 `llm_limits(user_id, day_calls, month_calls, day_tokens, month_tokens)`에 넣는다. 빈 칸은 서버 기본값을 따른다. 아직 화면이 없어 운영자가 DB에 직접 넣는다.

### 설정

| 이름 | 기본값 | 뜻 |
|---|---|---|
| `ANTHROPIC_API_KEY` | 없음 | 운영자 키. 없으면 1층이 꺼지고 화면은 0층만 쓴다. 실서버 env 파일에만 둔다 |
| `VALLY_LLM_MODEL` | `claude-sonnet-5-5` | 모델 ID |
| `VALLY_LLM_BASE_URL` | `https://api.anthropic.com` | 시험용으로 HTTP 루프백만 더 받는다. `VALLY_CLOCK_START`와 실제 주소·키를 함께 쓰면 시작하지 않는다 |
| `VALLY_LLM_FALLBACKS` | `default` | `off`면 대체 모델을 쓰지 않는다 |
| `VALLY_LLM_DAY_CALLS` / `VALLY_LLM_MONTH_CALLS` | 30 / 300 | 계정당 호출 수 |
| `VALLY_LLM_DAY_TOKENS` / `VALLY_LLM_MONTH_TOKENS` | 300,000 / 3,000,000 | 계정당 토큰 수 |
| `VALLY_LLM_MAX_OUTPUT` | 4,000 | 회당 출력 토큰 상한(`max_tokens`) |
| `VALLY_LLM_MIN_INTERVAL_SECS` | 5 | 같은 계정의 요청 간격 하한(초) |

## 스윕 `POST /api/backtest/sweep`

`param` 한두 개의 값을 격자로 바꿔 가며 같은 코드를 돌리고 칸마다 지표를 흘려 보낸다. `crates/server/src/backtest_sweep.rs`가 맡는다.

- 본문: `SweepRequest { source, x, y?, session?, segment? }`. `x`, `y`는 `param`의 순번이다. 둘이 같거나 코드에 없으면 400이다. 코드 오류도 400이다. `segment`는 `"all"`(기본) 또는 `"in_sample"`이다. `"in_sample"`이면 코드의 `holdout(...)`(생략 시 기본 30%)으로 나눈 검증 구간 지표만 계산한다.
- 축 값
  - `step`이 있으면 그 간격, 없으면 최소~최대를 11칸으로 나눈다. 정수 `param`은 정수만 쓴다.
  - 한 축이 15칸을 넘으면 양 끝을 포함해 고르게 15칸을 고른다. 칸은 최대 225개다.
- 응답: `application/x-ndjson`. 한 줄에 `SweepEvent` 하나다. 압축하지 않는다.
  1. `started { x, y, cells, generation }`: 두 축의 이름(`label` → 변수 이름)과 값.
  2. `cell { x, y, metrics, error }`: 칸 하나의 결과. 칸마다 코드 실행 오류가 날 수 있다(`error`).
  3. `done { cells, elapsedMs }` 또는 `stopped { reason, cells }`.
- 칸 순서는 굵은 격자부터다. 간격 8 → 4 → 2 → 1칸으로 좁혀 가므로, 처음 몇 칸만으로도 지도 전체의 윤곽이 보인다.
- 계산
  - 칸 4개씩 묶어 돌린다. 종목마다 평가기 하나로 묶음의 칸을 차례로 돌린다.
  - `param`이 바뀌면 그 `param`에 달린 식만 다시 계산하고 나머지 식은 다시 쓴다(`Plan::dependents`, `Strategy::sweep_signals`).
  - 종목은 병렬로 나눠 계산하고, 칸마다 시뮬레이션도 병렬이다.
  - 횡단면 순위(`rank_top`·`rank_pct`)가 든 코드는 칸마다 순위를 다시 내야 하므로 칸마다 전체 실행으로 돌린다.
- 칸의 지표는 `segment: "all"`일 때 같은 값으로 `/api/backtest/run`을 돌린 지표와 같고(`backtest_sweep::tests::every_sweep_cell_equals_a_single_run_with_the_same_values`), `segment: "in_sample"`일 때 `/api/backtest/verdict`의 `inSample`과 같다(`backtest_sweep::tests::in_sample_sweep_cell_equals_verdict_in_sample`).
- 실행 자리: 묶음마다 백테스트 실행 자리(동시 2)를 얻고 돌려준다. 그래서 긴 스윕도 단일 실행을 오래 막지 않는다.
- 멈춤
  - 연결이 끊기거나(화면의 "취소"), 같은 실행 주체의 새 스윕이 오면 멈춘다. 이때 지금 묶음 안에서도 종목 사이·시뮬레이션 봉 사이에서 멈추고, 남은 칸은 계산하지 않는다.
  - 시간 한도는 180초다.
- 공개 리스너는 로그인한 계정만 받는다(401 `signed_out`).

### 감도 지도(화면)

- 가로·세로 축(`param`)과 지표(CAGR·총수익률·샤프·MDD)를 고르고 "스윕 실행"을 누른다. 칸이 들어오는 대로 칠해지고 진행 칸 수가 보인다.
- 칸 값은 가운데에서 멀수록 진하게 칠한다. 좋은 쪽이 오름 색이고, MDD는 작을수록 좋다.
- 칸을 누르면 코드의 두 `param` 기본값 글자를 그 칸의 값으로 바꾸고 다시 계산한다.
- 판정 문구
  - 고원: 가장 좋은 칸 둘레 8칸 가운데 절반 이상이 그 칸 값에서 전체 범위의 20% 안에 있으면 "고원"이라고 말한다.
  - 봉우리: 그렇지 않으면 "봉우리(과최적화일 수 있음)"라고 말한다.

## 전략 저장 `/api/strategies`

셋업 문서 종류 `strategy`([ADR 0062](adr/0062-strategy-is-python-subset-code-stored-as-a-setup-document.md))다. 운영자 리스너는 사용자 자료 DB의 `strategies` 표에, 공개 리스너는 계정 서버의 셋업 문서에 둔다. 경로와 본문은 둘이 같다.

- `GET /api/strategies`: `StrategySummary[]`. 최근 저장 순이다. 코드 글자는 싣지 않고, 저장한 코드가 컴파일 검사를 통과하는지(`compiles`)를 싣는다.
- `GET /api/strategies/{id}`: `Strategy { id, name, source, lastRun, revision, updatedAt }`. 없으면 404 `not_found`.
- `PUT /api/strategies/{id}`: 본문 `StrategyInput { id, name, source, lastRun, revision }`. 없으면 만들고 있으면 바꾼다.
  - id는 영문자·숫자·`-`·`_` 1~64바이트다. 이름은 앞뒤 공백 없이 1~40자, 코드는 64KB까지다. 본문은 `2 * JSON_LIMIT + 16KB`까지다.
  - 컴파일 오류가 있는 코드도 저장한다(작성 중일 수 있다).
  - `revision`이 저장된 값 이하면 409 `stale_revision`이다. 지운 문서는 지운 시각(밀리초)보다 작은 revision으로 되살리지 못한다.
- `DELETE /api/strategies/{id}`: 204. 동기화에는 삭제 표시로 간다.
- `lastRun`은 마지막 실행의 요약이다(`cagr`, `maxDrawdown`, `sharpe`, `trades`, `generation`, `ranAt`). 수익곡선, 거래 내역, 대화는 넣지 않는다.
- 셋업 묶음 내보내기·가져오기와 계정 동기화에 함께 실린다.

### 배포 순서

`DocumentKind`는 닫혀 있어서 옛 계정 서버는 `strategy` 문서를 모르는 종류로 거절한다. 계정 서버(마이그레이션 `0007_strategy_documents`)를 먼저 배포하고, 그 뒤에 커넥터·서버를 배포한다. 거꾸로 배포하면 그동안 전략 문서가 동기화에서 거절돼 쌓였다가 계정 서버가 바뀐 뒤 다시 올라간다.

### 화면

`/backtest`의 "전략 서랍"이다.

- **저장**(Ctrl+S): 코드의 `strategy("…")` 이름으로 저장한다. 연 전략이면 같은 id의 새 판으로, 아니면 새 id로 저장한다. 지금 코드의 결과가 있으면 `lastRun`을 붙인다.
- **불러오기**: 목록을 보인다. 오류가 있는 코드는 "오류 있음"으로 표시한다.
  - 열기: 코드를 바꾼다. 되돌리기로 돌아간다.
  - 복제: 새 id로 "사본"을 만든다.
  - 지우기: 두 번 눌러야 지운다.
- **저장 상태**: 연 전략의 id·판과 저장한 글자는 브라우저에 기억한다. 그래서 다시 열어도 "저장됨"과 "저장하지 않은 변경 있음"을 가른다.

## A 대 B

화면만의 기능이고 새 경로는 없다.

- **A로 고정**: 지금 코드의 결과를 A로 고정한다. 서랍 목록의 "A" 단추는 저장한 전략의 코드를 `/api/backtest/run`으로 따로 돌려 A로 고정한다.
  - 이 실행은 서랍만의 세션을 쓴다. 그래서 같은 세션의 새 요청이 이전 실행을 멈추는 규칙이 지금 편집(B)의 실행을 멈추지 않는다.
  - 컴파일 오류가 있는 전략은 고정할 수 없다.
- **비교**: 그 뒤 고친 코드의 결과(B)와 비교한다.
  - 지표 차이 표: 총수익률·CAGR·MDD·샤프·소르티노·승률·손익비·수익 팩터·거래 수를 A, B, B − A 칸으로 보인다. 비율 지표의 차이는 %p다. MDD는 작을수록 낫다고 판정하고, 거래 수는 판정하지 않는다.
  - 수익곡선: 두 결과의 날짜를 합친 축에 각각 시작 = 100으로 겹친다. A는 점선이다.
- A는 화면에만 있고 저장하지 않는다. "고정 풀기"로 지운다.

## 오류

| 상황 | 상태 | `error.code` |
|---|---|---|
| 본문 JSON이 틀림, `param` 값이 범위 밖, 규칙 값이 쓸 수 없는 값 | 400 | `bad_request` |
| 실행 시간 한도를 넘음 | 400 | `bad_request` |
| 같은 실행 주체의 새 요청이 이 실행을 멈춤 | 409 | `conflict` |
| 스크리너 저장소가 비어 있음 | 409 | `screener_not_ready` |
| 공개 리스너에서 로그인하지 않음(백테스트, AI 도우미) | 401 | `signed_out` |

## 공개 리스너

공개 리스너(`tikk.trading`)에도 연다(제안서 D4). 로그인한 계정만 받고, 계정당 동시 1건이다. 같은 계정의 새 요청은 이전 실행을 멈춘다. 키움을 부르지 않는다.
