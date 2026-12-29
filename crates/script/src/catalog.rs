use crate::builtins::{Builtin, DrawFunction, SeriesField, StrategyFunction};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryKind {
    Series,
    Function,
    Strategy,
    Keyword,
}

impl EntryKind {
    pub fn wire(self) -> &'static str {
        match self {
            EntryKind::Series => "series",
            EntryKind::Function => "function",
            EntryKind::Strategy => "strategy",
            EntryKind::Keyword => "keyword",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Entry {
    pub name: &'static str,
    pub kind: EntryKind,
    pub signature: &'static str,
    pub doc: &'static str,
}

const fn entry(name: &'static str, kind: EntryKind, signature: &'static str, doc: &'static str) -> Entry {
    Entry { name, kind, signature, doc }
}

use EntryKind::{Function as F, Keyword as K, Series as S, Strategy as T};

pub const ENTRIES: &[Entry] = &[
    entry("open", S, "open", "시가(수정주가). 종목의 전 구간 계열이다."),
    entry("high", S, "high", "고가(수정주가)."),
    entry("low", S, "low", "저가(수정주가)."),
    entry("close", S, "close", "종가(수정주가)."),
    entry("volume", S, "volume", "거래량."),
    entry("value", S, "value", "거래대금(원)."),
    entry("hl2", S, "hl2", "(고가 + 저가) / 2."),
    entry("hlc3", S, "hlc3", "(고가 + 저가 + 종가) / 3."),
    entry("ohlc4", S, "ohlc4", "(시가 + 고가 + 저가 + 종가) / 4."),
    entry("kospi", S, "kospi", "코스피 지수 종가(포인트). 봉의 마지막 날 값이고 서버 백테스트에서만 계산한다."),
    entry("kosdaq", S, "kosdaq", "코스닥 지수 종가(포인트). 서버 백테스트에서만 계산한다."),
    entry("market_cap", S, "market_cap", "시가총액(원) = 종가 × 오늘 상장주식수. 과거 증자·감자는 반영하지 않는 근사값이다."),
    entry("program_net", S, "program_net", "프로그램 순매수(원). 자료 시작일부터 있어 쓰면 실행 범위가 그날부터로 준다. 상위 봉은 기간 합."),
    entry("whale_net", S, "whale_net", "고래 순매수(원). 자료 시작일부터 있다. 상위 봉은 기간 합."),
    entry("vi_count", S, "vi_count", "VI 발동 횟수. 자료 시작일부터 있다. 상위 봉은 기간 합."),
    entry("program_day", S, "program_day", "프로그램 순매수(원)를 그날 처음부터 더한 값. 분봉에서만 있다."),
    entry("program_qty", S, "program_qty", "프로그램 순매수 수량(주). 자료가 없는 봉은 비어 있다."),
    entry("program_qty_day", S, "program_qty_day", "프로그램 순매수 수량(주)을 그날 처음부터 더한 값. 분봉에서만 있다."),
    entry("program_share", S, "program_share", "거래대금에서 프로그램 매매가 차지하는 비중(%)."),
    entry("foreign_net", S, "foreign_net", "외국인 순매수(원). 순매수 수량 × 종가로 어림하고 일봉 이상에서만 있다."),
    entry("institution_net", S, "institution_net", "기관 순매수(원). 순매수 수량 × 종가로 어림하고 일봉 이상에서만 있다."),
    entry("foreign_broker_net", S, "foreign_broker_net", "외국계 창구의 추정 순매수 수량(주). 분봉에서만 있다."),
    entry("foreign_broker_day", S, "foreign_broker_day", "외국계 창구의 추정 순매수 수량(주)을 그날 처음부터 더한 값. 분봉에서만 있다."),
    entry("whale_day", S, "whale_day", "한 번에 1억 원 이상 체결된 거래의 순매수(원)를 그날 처음부터 더한 값. 분봉에서만 있다."),
    entry("large_day", S, "large_day", "한 번에 3천만~1억 원 체결된 거래의 순매수(원)를 그날 처음부터 더한 값. 분봉에서만 있다."),
    entry("mid_day", S, "mid_day", "한 번에 5백만~3천만 원 체결된 거래의 순매수(원)를 그날 처음부터 더한 값. 분봉에서만 있다."),
    entry("retail_day", S, "retail_day", "한 번에 5백만 원 미만 체결된 거래의 순매수(원)를 그날 처음부터 더한 값. 분봉에서만 있다."),
    entry("trade_speed", S, "trade_speed", "1초에 체결된 건수. 분봉에서만 있다."),
    entry("trade_amount", S, "trade_amount", "봉에서 체결된 금액(원). 분봉에서만 있다."),
    entry("buy_ratio", S, "buy_ratio", "체결대금에서 매수 체결이 차지하는 비율(%). 분봉에서만 있다."),
    entry("trade_strength", S, "trade_strength", "체결강도(%). 분봉에서만 있다."),
    entry("ask_total", S, "ask_total", "매도 총잔량(주). 분봉에서만 있다."),
    entry("bid_total", S, "bid_total", "매수 총잔량(주). 분봉에서만 있다."),
    entry("ask_total_won", S, "ask_total_won", "매도 총잔량 금액(원). 분봉에서만 있다."),
    entry("bid_total_won", S, "bid_total_won", "매수 총잔량 금액(원). 분봉에서만 있다."),
    entry("revenue", S, "revenue", "매출액. 분기봉과 년봉에서만 있다."),
    entry("operating_income", S, "operating_income", "영업이익. 분기봉과 년봉에서만 있다."),
    entry("owner_roe", S, "owner_roe", "지배주주 ROE(%). 분기봉과 년봉에서만 있다."),
    entry("investing_cash_flow", S, "investing_cash_flow", "투자활동 현금흐름. 분기봉과 년봉에서만 있다."),
    entry("dps", S, "dps", "주당 배당금. 년봉에서만 있다."),
    entry("debt_ratio", S, "debt_ratio", "부채비율(%). 분기봉과 년봉에서만 있다."),
    entry("time", S, "time", "봉이 시작한 한국 시각. 2026년 12월 26일 9시 5분이면 202612260905다."),
    entry("session", S, "session", "장 구분. 장전은 0, 정규장은 1, 장후는 2다."),
    entry("sma", F, "sma(x, n)", "n봉 단순 이동평균. 차트 이평선과 같은 값이다."),
    entry("ema", F, "ema(x, n)", "n봉 지수 이동평균. 처음 n봉의 단순 평균으로 시작한다."),
    entry("wma", F, "wma(x, n)", "n봉 가중 이동평균. 최근 봉일수록 무겁다."),
    entry("rsi", F, "rsi(x, n=14)", "RSI. Wilder 방식, 0~100."),
    entry("roc", F, "roc(x, n)", "n봉 변화율(%)."),
    entry("momentum", F, "momentum(x, n)", "x - shift(x, n)."),
    entry("macd", F, "macd(x, fast=12, slow=26, signal=9)", "MACD 선(빠른 지수평균 - 느린 지수평균). `선, 신호, 막대 = macd(close)`로 셋을 함께 받는다."),
    entry("macd_signal", F, "macd_signal(x, fast=12, slow=26, signal=9)", "MACD 신호선."),
    entry("macd_hist", F, "macd_hist(x, fast=12, slow=26, signal=9)", "MACD 막대(선 - 신호선)."),
    entry("stoch", F, "stoch(k=14, d=3, smooth=3)", "스토캐스틱 %K와 %D. `k, d = stoch()`처럼 둘을 함께 받는다."),
    entry("stoch_k", F, "stoch_k(k=14, d=3, smooth=3)", "스토캐스틱 슬로 %K."),
    entry("stoch_d", F, "stoch_d(k=14, d=3, smooth=3)", "스토캐스틱 슬로 %D."),
    entry("stdev", F, "stdev(x, n)", "n봉 표준편차(모집단)."),
    entry("true_range", F, "true_range()", "진폭. 고가-저가와 전 봉 종가 대비 차이 가운데 큰 값."),
    entry("atr", F, "atr(n=14)", "평균 진폭(Wilder)."),
    entry("bb", F, "bb(x, n=20, k=2)", "볼린저 밴드 세 선. `위, 가운데, 아래 = bb(close, 20, 2)`처럼 함께 받는다."),
    entry("bb_upper", F, "bb_upper(x, n=20, k=2)", "볼린저 밴드 위 선."),
    entry("bb_mid", F, "bb_mid(x, n=20, k=2)", "볼린저 밴드 가운데 선(단순 평균)."),
    entry("bb_lower", F, "bb_lower(x, n=20, k=2)", "볼린저 밴드 아래 선."),
    entry("ichimoku_conversion", F, "ichimoku_conversion(n=9)", "일목 전환선."),
    entry("ichimoku_base", F, "ichimoku_base(n=26)", "일목 기준선."),
    entry("ichimoku_span_a", F, "ichimoku_span_a(conversion=9, base=26)", "일목 선행스팬 A. 앞으로 민 값이 아니라 그 봉에서 계산한 값이다."),
    entry("ichimoku_span_b", F, "ichimoku_span_b(n=52)", "일목 선행스팬 B. 그 봉에서 계산한 값이다."),
    entry("highest", F, "highest(x, n)", "n봉 최고값(이번 봉 포함)."),
    entry("lowest", F, "lowest(x, n)", "n봉 최저값(이번 봉 포함)."),
    entry("sum", F, "sum(x, n)", "n봉 합."),
    entry("cum", F, "cum(x)", "차트의 첫 봉부터 더한 값. 값이 없는 봉은 건너뛴다."),
    entry("change", F, "change(x, n=1)", "n봉 전과의 차이."),
    entry("pct_change", F, "pct_change(x, n=1)", "n봉 전 대비 변화율(%)."),
    entry("shift", F, "shift(x, n)", "n봉 전 값. n은 0 이상이고, 음수는 미래참조라 막는다. x[n], x.shift(n)으로도 쓴다."),
    entry("cross_up", F, "cross_up(a, b)", "직전 봉에 a ≤ b였고 이번 봉에 a > b."),
    entry("cross_down", F, "cross_down(a, b)", "직전 봉에 a ≥ b였고 이번 봉에 a < b."),
    entry("rising", F, "rising(x, n)", "n봉 연속 오름."),
    entry("falling", F, "falling(x, n)", "n봉 연속 내림."),
    entry("count", F, "count(c, n)", "n봉 안에서 c가 참인 봉 수."),
    entry("bars_since", F, "bars_since(c)", "마지막으로 c가 참이었던 뒤 지난 봉 수."),
    entry("defined", F, "defined(x)", "x 값이 있으면 참. 계산에 필요한 봉이 모자라 결측인 칸은 거짓."),
    entry("tf", F, "tf(period, x, current=False)", "상위 봉 주기(\"1W\"·\"1M\"·\"1Q\"·\"1Y\")로 계산한 x. 끝난 상위 봉의 값만 내려오고, 상위 봉이 끝난 뒤 첫 봉부터 보인다. 일봉 전략에서 \"1W\"·\"1M\"에 current=True를 쓰면 끝난 봉에 그날까지의 이번 주·이번 달 봉을 더해 날마다 계산한다. 봉 수는 주·달 수다."),
    entry("symbol", F, "symbol(code, x)", "다른 종목의 봉으로 계산한 x. code는 \"005930\" 같은 여섯 자리 종목 코드다. 같은 시각의 차트 봉에 놓고 그 시각에 그 종목의 봉이 없으면 비어 있다. 안에서는 시가·고가·저가·종가·거래량·거래대금만 읽고, 서로 다른 종목은 3개까지다."),
    entry("rank_top", F, "rank_top(x, n)", "그날 상장돼 있고 거래된 종목 가운데 x 상위 n종목이면 참. 같으면 종목코드 순."),
    entry("rank_pct", F, "rank_pct(x)", "그날 상장돼 있고 거래된 종목 가운데 x의 백분위(가장 크면 100, 가장 작으면 0)."),
    entry("cum_day", F, "cum_day(x)", "한국 날짜가 바뀌면 0부터 다시 더한 값. 값이 없는 봉은 더하지 않고 그 봉은 비어 있다. 일봉 이상에서는 봉마다 새 날이라 x와 같다."),
    entry("since", F, "since(c, x)", "c가 참인 봉부터 x를 다시 더한 값. 처음 참이 되기 전은 비어 있다."),
    entry("obv", F, "obv()", "첫 봉은 0이고, 종가가 오르면 거래량을 더하고 내리면 뺀다."),
    entry("mfi", F, "mfi(n=14)", "자금 흐름 지수(0~100). 평균가(고가·저가·종가의 평균) × 거래량의 오르내림으로 셈한다."),
    entry("vwap_n", F, "vwap_n(n=20)", "최근 n봉의 거래량 가중 평균 가격. 평균가(고가·저가·종가의 평균)로 셈한다."),
    entry("cci", F, "cci(n=20)", "CCI. 평균가가 n봉 평균에서 벗어난 정도."),
    entry("williams_r", F, "williams_r(n=14)", "윌리엄스 %R(-100~0)."),
    entry("adx", F, "adx(n=14)", "추세의 세기(0~100). Wilder 방식."),
    entry("di_plus", F, "di_plus(n=14)", "오르는 방향의 세기 +DI(Wilder)."),
    entry("di_minus", F, "di_minus(n=14)", "내리는 방향의 세기 -DI(Wilder)."),
    entry("keltner_upper", F, "keltner_upper(n=20, k=2)", "켈트너 채널 위 선. n봉 지수평균 + k × n봉 평균 진폭."),
    entry("keltner_mid", F, "keltner_mid(n=20, k=2)", "켈트너 채널 가운데 선(n봉 지수평균)."),
    entry("keltner_lower", F, "keltner_lower(n=20, k=2)", "켈트너 채널 아래 선. n봉 지수평균 - k × n봉 평균 진폭."),
    entry("donchian_upper", F, "donchian_upper(n=20)", "최근 n봉(이번 봉 포함) 최고가."),
    entry("donchian_mid", F, "donchian_mid(n=20)", "돈치안 위 선과 아래 선의 가운데."),
    entry("donchian_lower", F, "donchian_lower(n=20)", "최근 n봉(이번 봉 포함) 최저가."),
    entry("gap_up", F, "gap_up()", "시가가 전 봉 고가보다 높으면 참."),
    entry("gap_down", F, "gap_down()", "시가가 전 봉 저가보다 낮으면 참."),
    entry("body", F, "body()", "봉 몸통 길이(시가와 종가의 차이)."),
    entry("upper_wick", F, "upper_wick()", "윗꼬리 길이(고가 - 시가·종가 중 큰 값)."),
    entry("lower_wick", F, "lower_wick()", "아랫꼬리 길이(시가·종가 중 작은 값 - 저가)."),
    entry("zscore", F, "zscore(x, n=20)", "x가 n봉 평균에서 표준편차의 몇 배만큼 떨어졌는지. 표준편차가 0이면 0."),
    entry("correlation", F, "correlation(a, b, n)", "n봉 상관계수(-1~1)."),
    entry("beta", F, "beta(a, b, n)", "b의 변화율에 견준 a의 변화율. 봉마다의 변화율 n개로 셈한다."),
    entry("poc", F, "poc(n=60)", "최근 n봉에서 거래가 가장 많았던 가격. 봉 안의 거래를 고가와 저가 사이에 고르게 나눠 40칸으로 어림한 값이다."),
    entry("va_high", F, "va_high(n=60)", "최근 n봉 거래의 70%가 모인 가격 구간의 위. poc와 같은 방식의 어림이다."),
    entry("va_low", F, "va_low(n=60)", "최근 n봉 거래의 70%가 모인 가격 구간의 아래. poc와 같은 방식의 어림이다."),
    entry("supertrend", F, "supertrend(n=10, k=3)", "슈퍼트렌드 선. (고가 + 저가) / 2에서 평균 진폭 n의 k배만큼 떨어진 띠를 좇는다. 오름 추세면 아래 띠, 내림 추세면 위 띠다."),
    entry("supertrend_up", F, "supertrend_up(n=10, k=3)", "슈퍼트렌드가 오름 추세인 봉에서 참. 값이 생기기 전 봉은 거짓이다."),
    entry("psar", F, "psar(start=0.02, step=0.02, limit=0.2)", "파라볼릭 SAR. 가속값은 start에서 시작해 새 고점·저점마다 step씩 limit까지 커진다. 셋 다 0~1이다."),
    entry("abs", F, "abs(x)", "절댓값."),
    entry("min", F, "min(a, b, …)", "값들 가운데 작은 값. 둘 이상을 받고, 하나라도 결측이면 결측."),
    entry("max", F, "max(a, b, …)", "값들 가운데 큰 값. 둘 이상을 받고, 하나라도 결측이면 결측."),
    entry("log", F, "log(x)", "자연로그. 0 이하는 결측."),
    entry("sqrt", F, "sqrt(x)", "제곱근. 음수는 결측."),
    entry("round", F, "round(x, d=0)", "소수 d자리 반올림."),
    entry("param", T, "param(default, lo, hi, step=, label=)", "조절기와 스윕 축이 되는 숫자. 조절기를 움직이면 코드의 기본값 글자가 바뀐다."),
    entry("size_equal", T, "size_equal()", "자산 ÷ max_positions 만큼 산다."),
    entry("strategy", T, "strategy(name, period=\"1D\", start=, end=, capital=1e8, benchmark=)", "이름, 봉 주기(1D·1W·1M·1Q·1Y), 기간(YYYY-MM-DD), 시작 자산, 비교할 지수(\"kospi\"·\"kosdaq\", 안 쓰면 universe 시장)."),
    entry("buy", T, "buy(when=, rank=, max_positions=10, size=size_equal(), at=\"open\")", "when이 참인 봉 종가에 신호, 다음 봉 시가에 산다. at=\"close\"면 그 신호 봉 종가에 산다. 후보가 많으면 rank 큰 순."),
    entry("sell", T, "sell(when=, label=)", "when이 참인 봉 종가에 신호, 다음 봉 시가에 판다."),
    entry("stop_loss", T, "stop_loss(pct)", "평균 단가보다 pct% 내리면 봉 안에서 판다. 시가가 이미 넘었으면 시가."),
    entry("take_profit", T, "take_profit(pct, portion=1.0)", "평균 단가보다 pct% 오르면 봉 안에서 남은 수량의 portion만큼 판다. 여러 번 써서 나눠 팔 수 있다."),
    entry("trailing_stop", T, "trailing_stop(pct)", "보유 뒤 최고가보다 pct% 내리면 판다."),
    entry("time_stop", T, "time_stop(bars, at=\"open\")", "산 봉에서 bars봉 뒤 시가에 판다. at=\"close\"면 bars봉 뒤 종가에 판다."),
    entry("costs", T, "costs(commission=0.015, slippage=0.1, tax=0.2)", "수수료·슬리피지·매도 거래세(%). tax를 빼면 매도일의 법정 세율(ETF·ETN은 0)을 쓴다."),
    entry("universe", T, "universe(markets=\"kospi+kosdaq\", exclude=\"etf,spac\", where=)", "대상 종목. 시장과 종목 종류로 거르고, where가 참인 봉에서만 사고 순위에 넣는다. 관리종목 같은 상태 제외는 미래참조라 쓸 수 없다."),
    entry("add_position", T, "add_position(when=, size=0.5, max_adds=1)", "보유 중 when이 참인 봉 종가에 신호, 다음 봉 시가에 첫 진입 수량 × size를 더 산다. 평균 단가를 다시 계산한다."),
    entry("rebalance", T, "rebalance(every=\"monthly\", hold=)", "주기(weekly·monthly·quarterly) 마지막 봉에 hold가 거짓인 보유를 다음 봉 시가에 판다. 새 진입도 주기 첫 봉에만 한다."),
    entry("size_risk", T, "size_risk(risk_pct, per_share_risk)", "수량 = 전날 자산 × risk_pct% ÷ 신호 봉의 1주 위험. buy의 size=에 쓴다."),
    entry("size_volatility", T, "size_volatility(target=15)", "자산 ÷ max_positions × min(1, 목표 연 변동성 ÷ 종목의 20봉 연 변동성). buy의 size=에 쓴다."),
    entry("fills", T, "fills(volume_share=5, price_limits=True, halted=True, tick=True)", "체결 제약. 그 봉 거래량의 volume_share%까지만 사고, 상·하한가에 갇힌 봉에서는 사지(상한가)·팔지(하한가) 않으며, 거래량 0 봉에서는 체결하지 않고, 호가단위에 맞춰 체결한다(매수 올림·매도 내림). 쓰지 않아도 이 기본값이 적용된다."),
    entry("holdout", T, "holdout(pct) / holdout(from=\"YYYY-MM-DD\")", "표본 밖 검증 구간을 봉인한다. 비율(%)을 주면 마지막 그만큼의 봉을, from=을 주면 그 날짜부터를 봉인 구간으로 나눈다."),
    entry("plot", T, "plot(x, label)", "타점 차트에 선을 그린다. x가 변수 하나면 label 없이 그 이름을 쓴다."),
    entry("mark", T, "mark(c, label, at=\"below\")", "c가 참인 봉 아래에 표시와 이름을 붙인다. at=\"above\"면 봉 위에 붙인다."),
    entry("fill", T, "fill(a, b, label)", "a와 b 사이를 칠한다."),
    entry("background", T, "background(c, label)", "c가 참인 봉의 배경을 칠한다."),
    entry("bar_color", T, "bar_color(c, label)", "c가 참인 봉의 색을 바꾼다."),
    entry("number", T, "number(c, x, label, at=\"above\")", "c가 참인 봉 위에 x 값을 숫자로 적는다. at=\"below\"면 봉 아래에 적는다."),
    entry("alert", T, "alert(c, label)", "막 끝난 봉에서 c가 참이면 label 이름으로 한 번 알려 준다. 앱이 열려 있을 때, 화면에 띄운 차트에서만 울린다."),
    entry("def", K, "def 이름(인수):", "함수를 만든다. 호출 자리에 펼쳐진다. 재귀는 막는다."),
    entry("return", K, "return 식", "함수의 값을 돌려준다. 함수 끝에 하나만 쓴다."),
    entry("and", K, "a and b", "봉마다 둘 다 참."),
    entry("or", K, "a or b", "봉마다 하나라도 참."),
    entry("not", K, "not a", "봉마다 참거짓을 뒤집는다."),
    entry("if", K, "a if 조건 else b", "봉마다 조건이 참이면 a, 아니면 b."),
    entry("na", K, "na", "값이 없는 봉. 선을 끊을 때나 `for bar in bars:` 앞에서 처음 값을 비워 둘 때 쓴다. 값이 있는지는 `defined(x)`로 본다."),
    entry("bars", K, BAR_LOOP, BAR_LOOP_DOC),
    entry(BAR_LOOP, K, BAR_LOOP, BAR_LOOP_DOC),
];

const BAR_LOOP: &str = "for bar in bars:";
const BAR_LOOP_DOC: &str = "첫 봉부터 한 봉씩 돌며 앞 봉의 결과를 이어 계산한다. 묶음 앞에서 처음 값을 대입하고, 묶음 안에서 대입하기 전에 읽으면 앞 봉 값이다.";

pub const COMPLETED_SYNTAX: [&str; 2] = [crate::builtins::NA, BAR_LOOP];

pub fn find(name: &str) -> Option<&'static Entry> {
    ENTRIES.iter().find(|e| e.name == name)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Strategy,
    Indicator,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unavailable {
    pub name: &'static str,
    pub reason: &'static str,
}

const fn unavailable(name: &'static str, reason: &'static str) -> Unavailable {
    Unavailable { name, reason }
}

const CONDITION_HINT: &str = "매매 함수라 지표에서는 쓸 수 없습니다. 조건이 맞는 봉을 보려면 `plot(조건, \"이름\")`으로 그리세요. 사고파는 시험은 백테스트에서 합니다.";
const TRADING_HINT: &str = "매매 함수라 지표에서는 쓸 수 없습니다. 이 줄을 지우고 `plot(값, \"이름\")`으로 그릴 값만 남기세요. 사고파는 시험은 백테스트에서 합니다.";
const CHART_ONLY_HINT: &str = "차트 지표에서만 쓰는 재료라 백테스트에서는 계산할 수 없습니다.";
const DRAW_HINT: &str = "차트에만 그리는 기능이라 백테스트에서는 쓸 수 없습니다. 지표 코드에서 쓰세요.";
const SYMBOL_HINT: &str = "다른 종목의 값은 차트 지표에서만 읽습니다. 백테스트에서는 쓸 수 없으니 지표 코드에서 쓰세요.";
const ALERT_HINT: &str = "알림은 화면에 띄운 차트의 지표에서만 울립니다. 백테스트는 지난 봉으로 시험하므로 쓸 수 없습니다. 지표 코드에서 쓰세요.";
const RANK_HINT: &str = "모든 종목을 함께 보는 순위라 지표에서는 계산할 수 없습니다. `highest(x, n)`처럼 이 종목의 지난 봉과 견주세요.";

pub const INDICATOR_UNAVAILABLE: &[Unavailable] = &[
    unavailable("strategy", TRADING_HINT),
    unavailable("buy", CONDITION_HINT),
    unavailable("sell", CONDITION_HINT),
    unavailable("stop_loss", TRADING_HINT),
    unavailable("take_profit", TRADING_HINT),
    unavailable("trailing_stop", TRADING_HINT),
    unavailable("time_stop", TRADING_HINT),
    unavailable("costs", TRADING_HINT),
    unavailable("universe", TRADING_HINT),
    unavailable("add_position", TRADING_HINT),
    unavailable("rebalance", TRADING_HINT),
    unavailable("fills", TRADING_HINT),
    unavailable("holdout", TRADING_HINT),
    unavailable("size_equal", TRADING_HINT),
    unavailable("size_risk", TRADING_HINT),
    unavailable("size_volatility", TRADING_HINT),
    unavailable("market_cap", "시가총액은 백테스트에서만 계산합니다. 지표에서는 `close`나 `value`를 쓰세요."),
    unavailable("rank_top", RANK_HINT),
    unavailable("rank_pct", RANK_HINT),
];

const INDICATOR_ENTRIES: &[Entry] = &[
    entry("value", S, "value", "거래대금(원). 실제 거래대금이 있는 봉은 그 값이고, 없으면 (고가+저가+종가)÷3 × 거래량으로 어림한다. 지수는 어림하지 않아 실제 값이 없는 봉은 비어 있다."),
    entry("kospi", S, "kospi", "코스피 지수 종가(포인트). 자료가 없는 봉은 비어 있다."),
    entry("kosdaq", S, "kosdaq", "코스닥 지수 종가(포인트). 자료가 없는 봉은 비어 있다."),
    entry("whale_net", S, "whale_net", "고래 순매수(원). 자료가 없는 봉은 비어 있다."),
    entry("vi_count", S, "vi_count", "VI 발동 횟수. 자료가 없는 봉은 비어 있다."),
    entry("program_net", S, "program_net", "프로그램 순매수(원). 자료가 없는 봉은 비어 있다."),
    entry("ichimoku_span_a", F, "ichimoku_span_a(conversion=9, base=26)", "일목 선행스팬 A. 그 봉에서 계산한 값이고, 앞으로 옮겨 그리려면 plot에 shift=25를 쓴다."),
    entry("ichimoku_span_b", F, "ichimoku_span_b(n=52)", "일목 선행스팬 B. 그 봉에서 계산한 값이고, 앞으로 옮겨 그리려면 plot에 shift=25를 쓴다."),
    entry("param", T, "param(default, lo, hi, step=, label=)", "차트 설정에서 바꿀 수 있는 숫자. 바꾼 값은 그 차트에만 적용한다."),
    entry("plot", T, "plot(x, label, shift=0, own_scale=False, color=)", "차트에 x를 선이나 막대로 그린다. x가 변수 하나면 label 없이 그 이름을 쓴다. shift는 그리는 자리를 앞(양수)이나 뒤(음수)로 옮기고, own_scale=True면 이 선만 눈금을 따로 쓰고, color=조건이면 조건에 따라 색을 바꾼다."),
    entry("tf", F, "tf(period, x)", "더 긴 봉 주기(\"1D\"·\"1W\"·\"1M\"·\"1Q\"·\"1Y\"나 분봉 \"3m\"·\"5m\"·\"10m\"·\"15m\"·\"30m\"·\"60m\")로 계산한 x. 안에서는 시가·고가·저가·종가·거래량·거래대금만 읽고, 끝난 긴 봉의 값만 긴 봉이 끝난 뒤 첫 봉부터 보인다. 분봉은 차트보다 길고 차트 분으로 나누어떨어지는 것만 읽는다."),
];

impl Mode {
    pub fn unavailable(self, name: &str) -> Option<&'static str> {
        match self {
            Mode::Strategy => SeriesField::from_name(name).filter(|field| field.is_chart_only()).map(|_| CHART_ONLY_HINT).or_else(|| {
                DrawFunction::from_name(name).map(|function| match function {
                    DrawFunction::Alert => ALERT_HINT,
                    DrawFunction::Mark | DrawFunction::Fill | DrawFunction::Background | DrawFunction::BarColor | DrawFunction::Number => DRAW_HINT,
                })
            }).or_else(|| (name == crate::builtins::SYMBOL).then_some(SYMBOL_HINT)),
            Mode::Indicator => INDICATOR_UNAVAILABLE.iter().find(|u| u.name == name).map(|u| u.reason),
        }
    }

    pub fn entry(self, name: &str) -> Option<&'static Entry> {
        if self.unavailable(name).is_some() {
            return None;
        }
        match self {
            Mode::Strategy => find(name),
            Mode::Indicator => INDICATOR_ENTRIES.iter().find(|e| e.name == name).or_else(|| find(name)),
        }
    }

    pub fn entries(self) -> impl Iterator<Item = &'static Entry> {
        ENTRIES.iter().filter_map(move |e| self.entry(e.name))
    }

    pub(crate) fn unused_result(self) -> &'static str {
        match self {
            Mode::Strategy => "결과를 쓰지 않는 식입니다. 변수에 대입하거나 `buy(when=…)` 같은 전략 함수에 넣으세요.",
            Mode::Indicator => "결과를 쓰지 않는 식입니다. 변수에 대입하거나 `plot(값, \"이름\")`으로 그리세요.",
        }
    }

    pub(crate) fn call_in_param_branch(self) -> &'static str {
        match self {
            Mode::Strategy => "`param`에 따라 갈리는 `if` 안에서는 전략 함수를 부를 수 없습니다. 값만 갈래마다 정하고 전략 함수는 `if` 밖에서 부르세요.",
            Mode::Indicator => "`param`에 따라 갈리는 `if` 안에서는 `plot`·`mark`·`fill`·`background`·`bar_color`·`number`·`alert`를 부를 수 없습니다. 값만 갈래마다 정하고 그리는 함수와 `alert`는 `if` 밖에서 부르세요.",
        }
    }

    pub(crate) fn call_in_bar_branch(self) -> &'static str {
        match self {
            Mode::Strategy => "봉마다 갈리는 `if` 안에서는 전략 함수를 부를 수 없습니다. 조건을 이름에 담아 `buy(when=조건)`처럼 넘기고, 선은 `plot(값 if 조건 else 다른값, \"이름\")`으로 `if` 밖에서 그리세요.",
            Mode::Indicator => "봉마다 갈리는 `if` 안에서는 `plot`·`mark`·`fill`·`background`·`bar_color`·`number`·`alert`를 부를 수 없습니다. 조건을 이름에 담아 `mark(조건, \"이름\")`, `plot(값 if 조건 else 다른값, \"이름\")`처럼 `if` 밖에서 부르세요.",
        }
    }

    pub(crate) fn lookahead_hint(self) -> &'static str {
        match self {
            Mode::Strategy => "",
            Mode::Indicator => " 선을 뒤로 옮겨 그리려면 `plot`의 `shift`에 음수를 쓰세요.",
        }
    }

    pub(crate) fn worded(self, message: String) -> String {
        match self {
            Mode::Strategy => message,
            Mode::Indicator => message.replace("전략 코드", "지표 코드"),
        }
    }
}

pub fn every_language_name() -> impl Iterator<Item = &'static str> {
    SeriesField::ALL.iter().map(|f| f.name()).chain(Builtin::all().map(Builtin::name)).chain(StrategyFunction::ALL.iter().map(|f| f.name())).chain([crate::builtins::PARAM, crate::builtins::SIZE_EQUAL, crate::builtins::TF, crate::builtins::SYMBOL, crate::builtins::SIZE_RISK, crate::builtins::SIZE_VOLATILITY]).chain(DrawFunction::ALL.iter().map(|f| f.name())).chain(crate::builtins::PRICE_AVERAGES.iter().map(|a| a.name)).chain(crate::builtins::bundle_only_names())
}
