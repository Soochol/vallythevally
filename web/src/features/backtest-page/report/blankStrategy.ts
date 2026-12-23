export const BLANK_SOURCE = `strategy("새 전략", period="1D", capital=100_000_000)

n = param(20, 5, 60, step=5, label="이동평균")
line = sma(close, n)

buy(when=cross_up(close, line), max_positions=10)
sell(when=cross_down(close, line), label="이동평균 이탈")
stop_loss(8)
`;
