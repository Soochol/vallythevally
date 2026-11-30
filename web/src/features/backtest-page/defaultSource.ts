export const DEFAULT_SOURCE = `strategy("60일 신고가 돌파", period="1D", capital=100_000_000)

n = param(60, 10, 180, step=5, label="신고가 봉 수")
mult = param(2.0, 1.0, 5.0, step=0.5, label="거래대금 배수")

def breakout(length):
    top = highest(high, length)
    return close > shift(top, 1)

busy = value > sma(value, 20) * mult
trend = close > sma(close, 60) and not (rsi(close, 14) > 80)

buy(when=breakout(n) and busy and trend, rank=roc(close, 60), max_positions=10, size=size_equal())
sell(when=cross_down(close, sma(close, 5)), label="5일선 이탈")
stop_loss(8)
take_profit(20)
time_stop(40)
`;
