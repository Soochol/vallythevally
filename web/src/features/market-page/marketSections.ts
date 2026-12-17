export const MARKET_SECTIONS = [
  { id: "pulse", title: "지수", subtitle: "지금 시장은 어떤 상태인가" },
  { id: "flow", title: "수급", subtitle: "누가 사고 파나" },
  { id: "breadth", title: "폭·체력", subtitle: "얼마나 넓게 오르내리나" },
  { id: "rotation", title: "업종·테마", subtitle: "어디로 돈이 도나" },
  { id: "stocks", title: "종목·공시", subtitle: "무엇이 움직이나" },
] as const;

export type MarketSectionId = (typeof MARKET_SECTIONS)[number]["id"];
export type MarketSectionDef = (typeof MARKET_SECTIONS)[number];
