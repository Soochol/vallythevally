import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";

export const MARKET_SECTIONS = [
  { id: "pulse", title: "지수·진단", subtitle: "지금 시장은 어떤 상태인가" },
  { id: "breadth", title: "폭·체력", subtitle: "얼마나 넓게 오르내리나" },
  { id: "flow", title: "수급", subtitle: "누가 사고 파나" },
  { id: "rotation", title: "업종·테마", subtitle: "어디로 돈이 도나" },
  { id: "stocks", title: "종목·공시", subtitle: "무엇이 움직이나" },
] as const;

export type MarketSectionId = (typeof MARKET_SECTIONS)[number]["id"];
export type MarketSectionDef = (typeof MARKET_SECTIONS)[number];

export const MARKET_FALLBACK_TOOLTIP = "이 자료는 시장별로만 옵니다. 전체 범위에서는 코스피를 보입니다";

export type MarketBasis =
  | { readonly label: "코스피 기준"; readonly fallback: true; readonly tooltip: typeof MARKET_FALLBACK_TOOLTIP }
  | { readonly label: "코스피" | "코스닥"; readonly fallback: false };

export function marketBasisOf(scope: MarketOverviewScope): MarketBasis {
  if (scope === "all") {
    return { label: "코스피 기준", fallback: true, tooltip: MARKET_FALLBACK_TOOLTIP };
  }
  return { label: scope === "kospi" ? "코스피" : "코스닥", fallback: false };
}
