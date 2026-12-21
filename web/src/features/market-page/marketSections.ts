export const MARKET_VIEWS = ["flow", "rotation", "breadth"] as const;
export type MarketView = (typeof MARKET_VIEWS)[number];

interface SectionDef {
  readonly id: string;
  readonly title: string;
  readonly group: MarketView;
  readonly entry?: string;
  readonly heading?: false;
}

export const MARKET_SECTIONS = [
  { id: "top", title: "지수 · 누적 순매수", group: "flow", entry: "수급", heading: false },
  { id: "detail", title: "기관 세부 순매수", group: "flow" },
  { id: "leaders", title: "순매수 상위 종목", group: "flow" },
  { id: "turnoverCredit", title: "거래대금 · 신용융자", group: "flow" },
  { id: "sectors", title: "업종 · 테마", group: "rotation", entry: "업종·테마" },
  { id: "breadth", title: "등락 분포", group: "breadth", entry: "등락·공시" },
  { id: "featured", title: "특징 종목", group: "breadth" },
  { id: "disclosures", title: "주요 공시", group: "breadth" },
] as const satisfies readonly SectionDef[];

export type MarketSectionId = (typeof MARKET_SECTIONS)[number]["id"];
export type MarketSectionDef = (typeof MARKET_SECTIONS)[number];

export const sectionOf = (id: MarketSectionId): MarketSectionDef => MARKET_SECTIONS.find((section) => section.id === id)!;

export interface MarketNavEntry {
  readonly view: MarketView;
  readonly label: string;
  readonly target: MarketSectionId;
}

export const MARKET_NAV: readonly MarketNavEntry[] = MARKET_SECTIONS.flatMap((section) =>
  "entry" in section ? [{ view: section.group, label: section.entry, target: section.id }] : [],
);

export const viewOf = (value: string | null): MarketView | null => MARKET_VIEWS.find((view) => view === value) ?? null;

export const entryOfView = (view: MarketView): MarketSectionId => MARKET_NAV.find((entry) => entry.view === view)!.target;

export const sectionDomId = (id: MarketSectionId): string => `mk-section-${id}`;
