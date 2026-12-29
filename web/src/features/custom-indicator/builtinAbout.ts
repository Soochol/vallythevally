import type { Period } from "../../api/generated/Period";
import { KINDS, type IndicatorKind } from "../../chart/indicators/kinds";
import type { IndicatorConfig } from "../../chart/settings";
import { builtinSource } from "./builtin";

export type BuiltinKind = Exclude<IndicatorKind, "custom">;

export const BUILTIN_ABOUT: Record<BuiltinKind, string> = {
  ma: "최근 가격의 평균선",
  bollinger: "평균선과 평소 움직이는 범위",
  ichimoku: "전환선, 기준선과 구름대",
  volume: "거래된 주식 수와 그 평균",
  tradedValue: "거래된 금액과 그 평균. 분봉은 (고가+저가+종가)÷3 × 거래량으로 어림한 값",
  rsi: "오른 힘과 내린 힘의 비율, 0–100",
  macd: "빠른 평균과 느린 평균의 차이",
  stochSlow: "최근 범위에서 지금 가격의 위치",
  tickCvd: "체결 크기별로 산 양에서 판 양을 뺀 누적",
  programFlow: "프로그램이 산 금액에서 판 금액을 뺀 값",
  foreignFlow: "외국인이 산 금액에서 판 금액을 뺀 값",
  institutionFlow: "기관이 산 금액에서 판 금액을 뺀 값",
  foreignBrokerFlow: "외국계 창구가 산 양에서 판 양을 뺀 추정값",
  tapeVelocity: "체결 빠르기와 더 센 쪽",
  quoteTotals: "팔려는 물량과 사려는 물량의 합계",
  quoteRatio: "매도 총잔량을 매수 총잔량으로 나눈 값",
  quoteDepth: "호가에 쌓인 물량을 가격대마다 색으로 표시",
  freshWall: "새로 쌓인 큰 호가",
  anchoredVwap: "기준점부터의 거래량 가중 평균 가격",
  volumeProfile: "가격대마다 쌓인 거래량",
  revenue: "분기 매출",
  operating_income: "분기 영업이익",
  owner_roe: "주주 돈으로 낸 이익의 비율",
  investing_cash_flow: "설비와 투자에 쓴 돈의 흐름",
  dps: "주식 한 주에 준 배당금",
  debt_ratio: "자기 돈에 견준 빚의 비율",
};

const probe = (kind: BuiltinKind): IndicatorConfig => ({ id: kind, spec: KINDS[kind].defaults, panel: KINDS[kind].place === "price" ? "price" : "probe", visible: true, style: { colors: [], width: 1 } });

export const codableBuiltins = (period: Period): BuiltinKind[] => (Object.keys(BUILTIN_ABOUT) as BuiltinKind[]).filter((kind) => builtinSource([probe(kind)], period) !== null);
