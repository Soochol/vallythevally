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
| `metrics` | `BacktestMetrics`: `startEquity`, `endEquity`, `totalReturn`, `cagr`, `maxDrawdown`(양수 비율), `sharpe`, `sortino`, `trades`(청산 수), `openTrades`, `winRate`, `payoffRatio`, `profitFactor`, `averageBarsHeld`. 계산할 수 없으면 `null` |
| `equity` | `BacktestEquityPoint[]`(`date`, `equity`, `drawdown`). 2,000점을 넘으면 고르게 솎되 첫 점·마지막 점·가장 깊은 낙폭 점은 남긴다 |
| `monthly` | `BacktestMonth[]`(`year`, `month`, `value`): 월말 평가 자산의 연쇄 수익률 |
| `trades` | `BacktestTrade[]`: 최근 거래 500건(늦은 진입 순). `code`, `name`, `entryDate`, `entryPrice`, `quantity`, `exitDate`, `exitPrice`, `profit`, `returnPct`, `reason`(`signal`·`stop_loss`·`take_profit`·`trailing_stop`·`time_stop`, 미청산이면 `null`), `label`(`sell(label=)`), `barsHeld` |
| `tradeCount` | 전체 거래 수 |
| `elapsedMs` | 계산에 걸린 시간 |

## 실행

- 자료는 스크리너 메모리 판(`Edition`)이다. 실행 중 디스크를 읽지 않는다. 가격은 수정주가 원, `value`는 거래대금 원이다. 판에는 거래량이 0인 봉이 없다.
- 종목별 신호 계산은 코어 수(최대 8)만큼 나눠 돌리고, 시뮬레이션은 메모리 판의 열을 그대로 읽는다. 종목 전체 봉을 실수로 복사해 두지 않는다.
- 캐시는 `(컴파일한 전략의 정규 표현 SHA-256, 저장소 세대)`가 키다. 정규 표현은 규칙 값(주기·기간·자본·비중·손절 등), 진입·순위·청산 식을 펼친 글자, 실제로 쓴 `param` 값이다. 최근 64개를 메모리에 둔다. 서식·주석·빈 줄·쓰지 않는 변수만 다른 코드와, `param` 값으로 같은 숫자를 준 코드는 같은 캐시를 쓴다. 세대가 바뀌면 다시 계산한다. 계정 정보는 키와 결과에 들지 않으므로 같은 코드는 계정이 달라도 같은 캐시를 쓴다.
- 서버 전체 동시 실행은 2건이다. 넘으면 앞 실행이 끝날 때까지 기다린다.
- 같은 실행 주체(공개 리스너는 계정, 운영자 리스너는 `session`, 없으면 운영자 하나)의 새 요청은 이전 실행을 멈추고 그 뒤에 돈다. 연결이 끊긴 요청도 멈춘다. 멈춘 실행과 한도로 멈춘 실행은 캐시에 넣지 않는다.
- 실행 한 건의 시간 한도는 10초다. 넘으면 그 실행만 멈춘다.

## 타점 `POST /api/backtest/trace`

거래 내역의 한 줄을 누르면 화면이 그 종목의 봉과 `plot` 계열을 받아 타점 차트를 그린다.

- 요청 `BacktestTraceRequest`: `source`, `params`(실행과 같음), `code`(종목코드).
- 응답 `BacktestTrace`: `code`, `name`, `period`, `bars`(`date`·`open`·`high`·`low`·`close`, 전략의 `start`~`end` 안, 최근 5,000봉까지), `plots`(`label`, 봉마다 값 또는 결측 `null`).
- 같은 메모리 판에서 그 종목 하나만 계산한다. 캐시하지 않는다. 코드 오류는 400, 판에 없는 종목은 404 `not_found`, 공개 리스너에서 로그인하지 않으면 401이다.
- 타점(매수·매도 화살표)은 화면이 실행 결과의 `trades`에서 그 종목 줄을 골라 그린다.

## 조건식에서 열기 `POST /api/backtest/from-screen`

조건식 메뉴의 "백테스트로 열기"가 보낸다. 본문은 조건식(`Screen`)이고, 응답 `BacktestFromScreen`은 `source`(전략 코드), `conditions`(옮긴 조건 수), `unsupported`(옮기지 못한 것과 이유)다. 변환 규칙은 `crates/server/src/screener/to_code.rs`이다.

- 일봉 조건 14종(신고가·신저가·값 범위·등락률·근접·급증·이평 위치·정배열·이평 교차·RSI·MACD·스토캐스틱·볼린저·일목)은 같은 뜻의 식으로 옮긴다. 최근 N봉은 `count(조건, N) > 0`이다. 지표의 모든 선이 계산된 봉에서만 참이 되도록 `defined()`를 붙인다.
- 같은 메모리 판·같은 관측일에서 변환 코드의 마지막 봉 선택이 스크리너 결과와 같음을 대조 시험(`screener::to_code::tests`)으로 고정한다.
- 주·월봉 조건은 다른 봉 주기 참조(`tf`, PR 14) 전, 시가총액·프로그램·고래·VI 조건은 그 계열(PR 16) 전, 시장·제외 범위는 `universe`(PR 14) 전에는 옮기지 못하고 `unsupported`에 이유를 적는다.
- 매수 신호만 옮기고 청산은 `time_stop(20)`으로 둔다. 사용자가 이어서 고친다.

## 오류

| 상황 | 상태 | `error.code` |
|---|---|---|
| 본문 JSON이 틀림, `param` 값이 범위 밖, 규칙 값이 쓸 수 없는 값 | 400 | `bad_request` |
| 실행 시간 한도를 넘음 | 400 | `bad_request` |
| 같은 실행 주체의 새 요청이 이 실행을 멈춤 | 409 | `conflict` |
| 스크리너 저장소가 비어 있음 | 409 | `screener_not_ready` |
| 공개 리스너에서 로그인하지 않음 | 401 | `signed_out` |

## 공개 리스너

공개 리스너(`tikk.trading`)에도 연다(제안서 D4). 로그인한 계정만 받고, 계정당 동시 1건이다. 같은 계정의 새 요청은 이전 실행을 멈춘다. 키움을 부르지 않는다.
