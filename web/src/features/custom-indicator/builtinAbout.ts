import type { Period } from "../../api/generated/Period";
import { KINDS, type IndicatorKind } from "../../chart/indicators/kinds";
import type { IndicatorConfig } from "../../chart/settings";
import { builtinSource } from "./builtin";

export type BuiltinKind = Exclude<IndicatorKind, "custom">;

export const BUILTIN_ABOUT: Record<BuiltinKind, string> = {
  ma: "최근 가격의 평균을 이은 선입니다",
  bollinger: "평균선과 평소 움직이는 범위입니다",
  ichimoku: "전환선, 기준선과 구름대로 추세를 봅니다",
  volume: "거래된 주식 수와 그 평균입니다",
  rsi: "오른 힘과 내린 힘을 0부터 100까지로 견줍니다",
  macd: "빠른 평균과 느린 평균의 차이로 추세가 바뀌는 때를 봅니다",
  stochSlow: "최근 범위에서 지금 가격이 어디쯤인지 봅니다",
  tickCvd: "체결 금액 크기별로 산 양에서 판 양을 뺀 흐름입니다",
  programFlow: "프로그램이 산 금액에서 판 금액을 뺍니다",
  foreignFlow: "외국인이 산 금액에서 판 금액을 뺍니다",
  institutionFlow: "기관이 산 금액에서 판 금액을 뺍니다",
  foreignBrokerFlow: "외국계 창구가 산 양에서 판 양을 뺀 추정값입니다",
  tapeVelocity: "체결이 얼마나 빠르고 어느 쪽이 센지 봅니다",
  quoteTotals: "팔려는 물량과 사려는 물량의 합계를 견줍니다",
  quoteRatio: "매도 총잔량을 매수 총잔량으로 나눈 값입니다",
  quoteDepth: "호가에 쌓인 물량을 가격대마다 색으로 보여 줍니다",
  freshWall: "새로 쌓인 큰 호가를 표시합니다",
  anchoredVwap: "기준점부터의 거래량 가중 평균 가격입니다",
  volumeProfile: "가격대마다 거래가 얼마나 쌓였는지 보여 줍니다",
  revenue: "분기마다의 매출입니다",
  operating_income: "분기마다의 영업이익입니다",
  owner_roe: "주주의 돈으로 이익을 얼마나 냈는지 봅니다",
  investing_cash_flow: "설비와 투자에 쓴 돈의 흐름입니다",
  dps: "주식 한 주에 준 배당금입니다",
  debt_ratio: "자기 돈에 견준 빚의 비율입니다",
};

const probe = (kind: BuiltinKind): IndicatorConfig => ({ id: kind, spec: KINDS[kind].defaults, panel: KINDS[kind].place === "price" ? "price" : "probe", visible: true, style: { colors: [], width: 1 } });

export const codableBuiltins = (period: Period): BuiltinKind[] => (Object.keys(BUILTIN_ABOUT) as BuiltinKind[]).filter((kind) => builtinSource([probe(kind)], period) !== null);
