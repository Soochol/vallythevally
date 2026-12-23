export const MARKET_VIEWS = ["flow", "time", "investors", "breadth", "rotation", "ranking", "disclosures", "money", "funds"] as const;
export type MarketView = (typeof MARKET_VIEWS)[number];

interface SectionDef {
  readonly id: string;
  readonly title: string;
  readonly group: MarketView;
  readonly entry?: string;
  readonly heading?: false;
  readonly signedInOnly?: true;
}

export const MARKET_SECTIONS = [
  { id: "river", title: "돈의 흐름", group: "flow", entry: "돈의 흐름", heading: false },
  { id: "top", title: "시간별 지수와 누적 순매수", group: "time", entry: "시간별", signedInOnly: true },
  { id: "leaders", title: "주체와 종목", group: "investors", entry: "주체와 종목", signedInOnly: true },
  { id: "breadth", title: "등락 분포와 특징 종목", group: "breadth", entry: "등락" },
  { id: "sectors", title: "업종과 테마", group: "rotation", entry: "업종과 테마" },
  { id: "themes", title: "오늘의 테마", group: "rotation" },
  { id: "ranking", title: "종목 순위", group: "ranking", entry: "순위" },
  { id: "disclosures", title: "주요 공시", group: "disclosures", entry: "공시", signedInOnly: true },
  { id: "turnoverCredit", title: "거래대금과 신용융자", group: "money", entry: "거래대금과 신용", signedInOnly: true },
  { id: "funds", title: "ETF 자금과 고래 체결", group: "funds", entry: "ETF·고래" },
  { id: "community", title: "커뮤니티", group: "funds" },
  { id: "workspace", title: "보던 시세에서 바로 차트로", group: "funds" },
] as const satisfies readonly SectionDef[];

export type MarketSectionId = (typeof MARKET_SECTIONS)[number]["id"];
export type MarketSectionDef = (typeof MARKET_SECTIONS)[number];

export const sectionOf = (id: MarketSectionId): MarketSectionDef => MARKET_SECTIONS.find((section) => section.id === id)!;

export interface MarketNavEntry {
  readonly view: MarketView;
  readonly label: string;
  readonly target: MarketSectionId;
}

const navEntriesOf = (sections: readonly MarketSectionDef[]): readonly MarketNavEntry[] =>
  sections.flatMap((section) => ("entry" in section ? [{ view: section.group, label: section.entry, target: section.id }] : []));

export const MARKET_NAV = navEntriesOf(MARKET_SECTIONS);

const SIGNED_OUT_NAV = navEntriesOf(MARKET_SECTIONS.filter((section) => !("signedInOnly" in section)));

export const marketNavFor = (signedOut: boolean): readonly MarketNavEntry[] => (signedOut ? SIGNED_OUT_NAV : MARKET_NAV);

export const viewOf = (value: string | null): MarketView | null => MARKET_VIEWS.find((view) => view === value) ?? null;

export const entryOfView = (view: MarketView): MarketSectionId => MARKET_NAV.find((entry) => entry.view === view)!.target;

export const sectionDomId = (id: MarketSectionId): string => `mk-section-${id}`;
