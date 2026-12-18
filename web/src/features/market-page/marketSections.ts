export const MARKET_SECTIONS = [
  { id: "pulse", title: "요약" },
  { id: "flow", title: "수급" },
  { id: "rotation", title: "업종·테마" },
  { id: "breadth", title: "등락·공시" },
] as const;

export type MarketSectionId = (typeof MARKET_SECTIONS)[number]["id"];
export type MarketSectionDef = (typeof MARKET_SECTIONS)[number];

export const DEFAULT_SECTION: MarketSectionId = "pulse";

export const sectionOf = (value: string | null): MarketSectionId => MARKET_SECTIONS.find((section) => section.id === value)?.id ?? DEFAULT_SECTION;
