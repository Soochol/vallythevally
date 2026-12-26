import { isPageShown, pathOfPage, type PageId, type PageVisibility } from "./pages";

export type RailNavPageId = Exclude<PageId, "market">;

export interface RailNavPage {
  readonly id: RailNavPageId;
  readonly path: string;
  readonly label: string;
}

const RAIL_NAV_LABELS: Readonly<Record<RailNavPageId, string>> = {
  home: "시장",
  workspace: "차트",
  heatmap: "히트맵",
  etf: "ETF",
  journal: "매매 복기",
  backtest: "백테스트",
  board: "게시판",
  requests: "요청사항",
  ops: "운영",
};

const RAIL_NAV_ORDER = [
  "home",
  "workspace",
  "heatmap",
  "etf",
  "journal",
  "backtest",
  "board",
  "requests",
  "ops",
] as const satisfies readonly RailNavPageId[];

export const RAIL_NAV_PAGES: readonly RailNavPage[] = RAIL_NAV_ORDER.map((id) => ({
  id,
  path: pathOfPage(id),
  label: RAIL_NAV_LABELS[id],
}));

export const railNavPagesFor = (publicMode: boolean, visibility?: PageVisibility): readonly RailNavPage[] =>
  RAIL_NAV_PAGES.filter((page) => isPageShown(page.id, publicMode, visibility));

export const siteNavPagesFor = (publicMode: boolean): readonly RailNavPage[] =>
  railNavPagesFor(publicMode).filter((page) => page.id !== "board" && page.id !== "requests");
