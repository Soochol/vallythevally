export const MARKET_VIEWS = ["flow", "time", "investors", "breadth", "rotation", "disclosures", "money", "funds"] as const;
export type MarketView = (typeof MARKET_VIEWS)[number];

interface SectionDef {
  readonly id: string;
  readonly title: string;
  readonly group: MarketView;
  readonly heading?: false;
}

export const MARKET_SECTIONS = [
  { id: "river", title: "돈의 흐름", group: "flow", heading: false },
  { id: "top", title: "투자자별 순매수", group: "time" },
  { id: "leaders", title: "주체별 매매 종목", group: "investors" },
  { id: "breadth", title: "등락과 순위", group: "breadth" },
  { id: "themes", title: "오늘의 테마", group: "rotation" },
  { id: "disclosures", title: "주요 공시", group: "disclosures" },
  { id: "turnoverCredit", title: "거래대금과 신용융자", group: "money" },
  { id: "funds", title: "ETF 자금과 고래 체결", group: "funds" },
  { id: "community", title: "커뮤니티", group: "funds" },
  { id: "workspace", title: "보던 시세에서 바로 차트로", group: "funds" },
  { id: "calendar", title: "다가오는 일정", group: "funds" },
] as const satisfies readonly SectionDef[];

export type MarketSectionId = (typeof MARKET_SECTIONS)[number]["id"];
export type MarketSectionDef = (typeof MARKET_SECTIONS)[number];

export const sectionOf = (id: MarketSectionId): MarketSectionDef => MARKET_SECTIONS.find((section) => section.id === id)!;

const MERGED_VIEWS: ReadonlyMap<string | null, MarketView> = new Map([["ranking", "breadth"]]);

export const viewOf = (value: string | null): MarketView | null => MARKET_VIEWS.find((view) => view === value) ?? MERGED_VIEWS.get(value) ?? null;

export const entryOfView = (view: MarketView): MarketSectionId => MARKET_SECTIONS.find((section) => section.group === view)!.id;

export const sectionDomId = (id: MarketSectionId): string => `mk-section-${id}`;
