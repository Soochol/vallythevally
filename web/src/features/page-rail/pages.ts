export type PageId = "workspace" | "home" | "market" | "heatmap" | "etf" | "board" | "journal" | "backtest" | "ops";

export interface PageEntry {
  id: PageId;
  path: string;
  label: string;
}

export const RAIL_PAGES = [
  { id: "workspace", path: "/", label: "작업 영역" },
  { id: "market", path: "/market", label: "시장 종합" },
  { id: "heatmap", path: "/heatmap", label: "히트맵" },
  { id: "etf", path: "/etf", label: "ETF" },
  { id: "board", path: "/board", label: "게시판" },
  { id: "journal", path: "/journal", label: "매매 복기" },
  { id: "backtest", path: "/backtest", label: "백테스트" },
  { id: "ops", path: "/ops", label: "운영" },
] as const satisfies readonly PageEntry[];

export const HOME_PAGE = { id: "home", path: "/home", label: "홈" } as const satisfies PageEntry;

export const ALL_PAGES: readonly PageEntry[] = [...RAIL_PAGES, HOME_PAGE];

type RailPage = (typeof RAIL_PAGES)[number];
type ChartRailPage = Exclude<RailPage, { id: "workspace" }>;
type ShortcutPage = Exclude<RailPage, { id: "workspace" | "ops" }>;

const isChartRailPage = (page: RailPage): page is ChartRailPage => page.id !== "workspace";
const isShortcutPage = (page: RailPage): page is ShortcutPage => page.id !== "workspace" && page.id !== "ops";

export interface PageVisibility {
  operator?: boolean;
}

export const SHORTCUT_PAGES: readonly ShortcutPage[] = RAIL_PAGES.filter(isShortcutPage);

export const isPageShown = (id: PageId, publicMode: boolean, visibility: PageVisibility = {}): boolean => {
  const operator = visibility.operator ?? false;
  if (id === "ops") return publicMode && operator;
  return true;
};

export const railPagesFor = (publicMode: boolean, visibility?: PageVisibility): readonly RailPage[] =>
  RAIL_PAGES.filter((page) => isPageShown(page.id, publicMode, visibility));

export const chartRailPagesFor = (publicMode: boolean, visibility?: PageVisibility): readonly ChartRailPage[] =>
  RAIL_PAGES.filter(isChartRailPage).filter((page) => isPageShown(page.id, publicMode, visibility));

export const siteMenuPagesFor = (publicMode: boolean, visibility?: PageVisibility): readonly RailPage[] =>
  railPagesFor(publicMode, visibility);

export const shortcutPagesFor = (publicMode: boolean, visibility?: PageVisibility): readonly ShortcutPage[] =>
  SHORTCUT_PAGES.filter((page) => isPageShown(page.id, publicMode, visibility));

export const JOURNAL_ANALYTICS_PATH = "/journal/analytics";
export const BOARD_DETAIL_PATH = "/board/:postId";

export function pageOfPath(pathname: string): PageId | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === JOURNAL_ANALYTICS_PATH) return "journal";
  if (path === "/board" || path.startsWith("/board/")) return "board";
  return ALL_PAGES.find((page) => page.path === path)?.id ?? null;
}

export const pathOfPage = (id: PageId): string => ALL_PAGES.find((page) => page.id === id)!.path;

export type ContentPageId = "market" | "heatmap" | "etf" | "board" | "journal" | "backtest" | "ops";

export const isContentPage = (id: PageId): id is ContentPageId =>
  id === "market" || id === "heatmap" || id === "etf" || id === "board" || id === "journal" || id === "backtest" || id === "ops";
