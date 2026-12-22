export const MARKET_VIEWS = ["flow", "time", "investors", "rotation", "breadth", "money", "disclosures"] as const;
export type MarketView = (typeof MARKET_VIEWS)[number];

interface SectionDef {
  readonly id: string;
  readonly title: string;
  readonly group: MarketView;
  readonly entry?: string;
  readonly heading?: false;
}

export const MARKET_SECTIONS = [
  { id: "river", title: "돈의 흐름", group: "flow", entry: "돈의 흐름", heading: false },
  { id: "top", title: "시간별 지수와 누적 순매수", group: "time", entry: "시간별" },
  { id: "leaders", title: "주체와 종목", group: "investors", entry: "주체와 종목" },
  { id: "sectors", title: "업종과 테마", group: "rotation", entry: "업종과 테마" },
  { id: "breadth", title: "등락 분포와 특징 종목", group: "breadth", entry: "등락" },
  { id: "turnoverCredit", title: "거래대금과 신용융자", group: "money", entry: "거래대금과 신용" },
  { id: "disclosures", title: "주요 공시", group: "disclosures", entry: "공시" },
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
