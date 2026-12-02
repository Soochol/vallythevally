import { DEFAULT_SOURCE } from "./defaultSource";

export type TemplateGroup = "trend" | "reversion" | "breakout" | "momentum" | "rebalance" | "minute";

export const GROUP_LABEL: Record<TemplateGroup, string> = {
  trend: "추세",
  reversion: "역추세",
  breakout: "돌파",
  momentum: "횡단면 모멘텀",
  rebalance: "리밸런싱",
  minute: "분봉",
};

export interface Template {
  id: string;
  group: TemplateGroup;
  name: string;
  summary: string;
  functions: string[];
  source: string;
}

const lines = (...rows: string[]) => `${rows.join("\n")}\n`;

export const TEMPLATES: readonly Template[] = [
  {
    id: "golden-cross",
    group: "trend",
    name: "이동평균 골든크로스",
    summary: "짧은 이동평균이 긴 이동평균을 위로 뚫으면 사고, 아래로 뚫으면 판다.",
    functions: ["sma", "cross_up", "cross_down"],
    source: lines(
      'strategy("이동평균 골든크로스", period="1D", capital=100_000_000)',
      "",
      'fast = param(5, 3, 20, step=1, label="짧은 선")',
      'slow = param(20, 10, 120, step=5, label="긴 선")',
      "",
      "buy(when=cross_up(sma(close, fast), sma(close, slow)), max_positions=10)",
      'sell(when=cross_down(sma(close, fast), sma(close, slow)), label="데드크로스")',
      "stop_loss(7)",
    ),
  },
  {
    id: "aligned-trend",
    group: "trend",
    name: "정배열 추세 추종",
    summary: "20·60·120일선이 정배열이면 사고, 20일선을 깨면 판다. 이익은 트레일링 스톱으로 지킨다.",
    functions: ["sma", "trailing_stop"],
    source: lines(
      'strategy("정배열 추세 추종", period="1D", capital=100_000_000)',
      "",
      "short = sma(close, 20)",
      "middle = sma(close, 60)",
      "long = sma(close, 120)",
      "",
      "buy(when=close > short and short > middle and middle > long, rank=roc(close, 60), max_positions=10)",
      'sell(when=close < short, label="20일선 이탈")',
      'trailing_stop(param(12, 5, 25, step=1, label="트레일링 %"))',
    ),
  },
  {
    id: "rsi-oversold",
    group: "reversion",
    name: "RSI 과매도 반등",
    summary: "RSI가 바닥권에 들어오면 사서 반등하면 판다. 오래 끌면 시간으로 정리한다.",
    functions: ["rsi", "time_stop"],
    source: lines(
      'strategy("RSI 과매도 반등", period="1D", capital=100_000_000)',
      "",
      'floor = param(30, 10, 40, step=5, label="과매도 RSI")',
      "",
      "buy(when=rsi(close, 14) < floor and close > sma(close, 120), max_positions=10)",
      'sell(when=rsi(close, 14) > 60, label="RSI 회복")',
      "stop_loss(10)",
      "time_stop(20)",
    ),
  },
  {
    id: "disparity",
    group: "reversion",
    name: "이격도 되돌림",
    summary: "종가가 20일선보다 크게 밀리면 사고, 20일선으로 돌아오면 판다.",
    functions: ["sma"],
    source: lines(
      'strategy("이격도 되돌림", period="1D", capital=100_000_000)',
      "",
      'gap = param(0.9, 0.8, 0.97, step=0.01, label="이격도")',
      "line = sma(close, 20)",
      "",
      "buy(when=close < line * gap and value > 1e9, max_positions=10)",
      'sell(when=close > line, label="20일선 복귀")',
      "stop_loss(12)",
      "time_stop(15)",
    ),
  },
  {
    id: "new-high",
    group: "breakout",
    name: "60일 신고가 돌파",
    summary: "거래대금이 붙은 신고가 돌파를 사고 5일선을 깨면 판다. 처음 열 때의 기본 전략.",
    functions: ["highest", "shift", "roc", "rsi"],
    source: DEFAULT_SOURCE,
  },
  {
    id: "atr-breakout",
    group: "breakout",
    name: "ATR 채널 돌파",
    summary: "종가가 20일선 위로 ATR 몇 배를 넘어서면 사고, 20일선으로 내려오면 판다.",
    functions: ["atr", "sma"],
    source: lines(
      'strategy("ATR 채널 돌파", period="1D", capital=100_000_000)',
      "",
      'k = param(2.0, 1.0, 4.0, step=0.5, label="ATR 배수")',
      "line = sma(close, 20)",
      "",
      "buy(when=close > line + atr(14) * k, rank=roc(close, 20), max_positions=10)",
      'sell(when=close < line, label="20일선 이탈")',
      "stop_loss(8)",
    ),
  },
  {
    id: "momentum-top",
    group: "momentum",
    name: "상위 모멘텀 종목",
    summary: "120일 상승률 상위 종목만 들고, 순위가 밀리면 판다.",
    functions: ["rank_top", "roc"],
    source: lines(
      'strategy("상위 모멘텀 종목", period="1D", capital=100_000_000)',
      'universe(markets="kospi+kosdaq", exclude="etf,spac", where=value > 1e9)',
      "",
      'top = param(10, 5, 30, step=5, label="상위 몇 종목")',
      "score = roc(close, 120)",
      "",
      "buy(when=rank_top(score, top), max_positions=10)",
      'sell(when=not rank_top(score, top * 3), label="순위 밀림")',
    ),
  },
  {
    id: "weekly-momentum",
    group: "momentum",
    name: "주봉 추세 속 모멘텀",
    summary: "주봉 10주선 위에 있는 종목 가운데 60일 상승률 상위를 산다.",
    functions: ["rank_top", "roc", "tf"],
    source: lines(
      'strategy("주봉 추세 속 모멘텀", period="1D", capital=100_000_000)',
      'universe(exclude="etf,spac", where=value > 5e8)',
      "",
      'trend = close > tf("1W", sma(close, 10))',
      "",
      "buy(when=trend and rank_top(roc(close, 60), 20), rank=roc(close, 60), max_positions=10)",
      'sell(when=not trend, label="주봉 추세 이탈")',
      "stop_loss(10)",
    ),
  },
  {
    id: "monthly-rebalance",
    group: "rebalance",
    name: "월간 모멘텀 리밸런싱",
    summary: "달마다 60일 상승률 상위 종목으로 같은 비중을 다시 맞춘다.",
    functions: ["rebalance", "rank_top"],
    source: lines(
      'strategy("월간 모멘텀 리밸런싱", period="1D", capital=100_000_000)',
      'universe(exclude="etf,spac", where=value > 1e9)',
      "",
      "pick = rank_top(roc(close, 60), 10)",
      "",
      "buy(when=pick, max_positions=10, size=size_equal())",
      'rebalance(every="monthly", hold=pick)',
    ),
  },
  {
    id: "quarterly-large",
    group: "rebalance",
    name: "분기 대형주 리밸런싱",
    summary: "분기마다 시가총액 상위 종목 가운데 120일선 위인 종목만 같은 비중으로 든다.",
    functions: ["rebalance", "rank_top", "market_cap"],
    source: lines(
      'strategy("분기 대형주 리밸런싱", period="1D", capital=100_000_000)',
      'universe(markets="kospi", exclude="etf,spac")',
      "",
      "pick = rank_top(market_cap, 20) and close > sma(close, 120)",
      "",
      "buy(when=pick, max_positions=20, size=size_equal())",
      'rebalance(every="quarterly", hold=pick)',
    ),
  },
  {
    id: "minute-range",
    group: "minute",
    name: "5분봉 박스 돌파",
    summary: "5분봉이 최근 한 시간 고점을 넘으면 사고, 한 시간 안에 정리한다.",
    functions: ["highest", "shift", "time_stop"],
    source: lines(
      'strategy("5분봉 박스 돌파", period="5m", capital=10_000_000)',
      "",
      "top = shift(highest(high, 12), 1)",
      "",
      "buy(when=close > top and volume > sma(volume, 12) * 2, max_positions=3)",
      "stop_loss(2)",
      "take_profit(3)",
      "time_stop(12)",
    ),
  },
  {
    id: "minute-volume",
    group: "minute",
    name: "1분봉 거래량 급증",
    summary: "1분 거래량이 평소의 몇 배로 붙으며 양봉이면 사고, 짧게 정리한다.",
    functions: ["sma", "time_stop"],
    source: lines(
      'strategy("1분봉 거래량 급증", period="1m", capital=10_000_000)',
      "",
      'mult = param(3, 2, 10, step=1, label="거래량 배수")',
      "",
      "buy(when=volume > sma(volume, 20) * mult and close > open, max_positions=3)",
      "stop_loss(1.5)",
      "take_profit(2)",
      "time_stop(10)",
    ),
  },
];

export const isMinute = (template: Template) => template.group === "minute";
