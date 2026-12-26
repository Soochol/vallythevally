import type { UnavailableEntry } from "./types";

const TRADING = "매매 함수는 백테스트에서만 씁니다. 지표에는 그릴 값을 plot에 넣으세요.";
const INDEX = "지수는 서버 백테스트에서만 계산합니다. 종목의 값(close 등)으로 만드세요.";
const RANK = "다른 종목과 견주는 순위는 서버 백테스트에서만 계산합니다. value / sma(value, 20)처럼 이 종목의 평균과 견주세요.";

const trading = (name: string, ko: string): UnavailableEntry => ({ name, ko, reason: TRADING });

export const UNAVAILABLE: readonly UnavailableEntry[] = [
  { name: "kospi", ko: "코스피 지수", reason: INDEX },
  { name: "kosdaq", ko: "코스닥 지수", reason: INDEX },
  { name: "market_cap", ko: "시가총액", reason: "시가총액은 서버 백테스트에서만 계산합니다. 거래대금 value로 크기를 견주세요." },
  { name: "whale_net", ko: "고래 순매수", reason: "봉마다의 고래 순매수는 지표에서 쓸 수 없습니다. 그날 처음부터 더한 whale_day를 쓰세요." },
  { name: "vi_count", ko: "VI 발동 횟수", reason: "VI 발동 횟수는 지표에서 쓸 수 없습니다. 움직임의 크기는 true_range()를 쓰세요." },
  { name: "tf", ko: "상위 봉 주기", reason: "상위 봉 주기는 지표에서 쓸 수 없습니다. 차트의 주기를 바꾸거나 봉 수를 늘리세요." },
  { name: "rank_top", ko: "상위 순위", reason: RANK },
  { name: "rank_pct", ko: "백분위", reason: RANK },
  trading("strategy", "전략 설정"),
  trading("buy", "사기"),
  trading("sell", "팔기"),
  trading("stop_loss", "손절"),
  trading("take_profit", "익절"),
  trading("trailing_stop", "추적 손절"),
  trading("time_stop", "기간 청산"),
  trading("add_position", "추가 매수"),
  trading("rebalance", "종목 교체"),
  trading("universe", "대상 종목"),
  trading("costs", "매매 비용"),
  trading("fills", "체결 조건"),
  trading("holdout", "검증 구간"),
  trading("size_equal", "같은 비중"),
  trading("size_risk", "위험 비중"),
  trading("size_volatility", "변동성 비중"),
];
