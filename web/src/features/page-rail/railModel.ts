import type { CommPanelTab } from "../../stores/commPanel";
import { isPageShown, pathOfPage, type PageId, type PageVisibility } from "./pages";

export type RailNavPageId = Exclude<PageId, "board" | "requests">;

export interface RailNavPage {
  readonly id: RailNavPageId;
  readonly path: string;
  readonly label: string;
}

const RAIL_NAV_LABELS: Readonly<Record<RailNavPageId, string>> = {
  home: "홈",
  workspace: "차트",
  market: "시장 종합",
  heatmap: "히트맵",
  etf: "ETF",
  journal: "매매 복기",
  backtest: "백테스트",
  ops: "운영",
};

const RAIL_NAV_ORDER = [
  "home",
  "workspace",
  "market",
  "heatmap",
  "etf",
  "journal",
  "backtest",
  "ops",
] as const satisfies readonly RailNavPageId[];

export const RAIL_NAV_PAGES: readonly RailNavPage[] = RAIL_NAV_ORDER.map((id) => ({
  id,
  path: pathOfPage(id),
  label: RAIL_NAV_LABELS[id],
}));

export const railNavPagesFor = (publicMode: boolean, visibility?: PageVisibility): readonly RailNavPage[] =>
  RAIL_NAV_PAGES.filter((page) => isPageShown(page.id, publicMode, visibility));

export type RailPagePanelId = "symbol";

export interface RailPagePanelItem {
  readonly id: RailPagePanelId;
  readonly label: string;
  readonly commTab: CommPanelTab;
}

export const PAGE_RAIL_PANELS: Readonly<Record<PageId, readonly RailPagePanelItem[]>> = {
  workspace: [{ id: "symbol", label: "이 종목", commTab: "symbol" }],
  home: [],
  market: [],
  heatmap: [],
  etf: [],
  board: [],
  requests: [],
  journal: [],
  backtest: [],
  ops: [],
};

export const railPagePanelsFor = (page: PageId): readonly RailPagePanelItem[] => PAGE_RAIL_PANELS[page];
