import { isDesktopApp } from "../../shell";

export type PageId = "workspace" | "home" | "market" | "heatmap" | "etf" | "journal" | "backtest" | "accumulate" | "ops";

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
  { id: "journal", path: "/journal", label: "매매 복기" },
  { id: "backtest", path: "/backtest", label: "백테스트" },
  { id: "accumulate", path: "/accumulate", label: "모으기" },
  { id: "ops", path: "/ops", label: "운영" },
] as const satisfies readonly PageEntry[];

export const HOME_PAGE = { id: "home", path: "/home", label: "랜딩" } as const satisfies PageEntry;

export const ALL_PAGES: readonly PageEntry[] = [...RAIL_PAGES, HOME_PAGE];

type RailPage = (typeof RAIL_PAGES)[number];
type ShortcutPage = Exclude<RailPage, { id: "workspace" | "ops" }>;

const isShortcutPage = (page: RailPage): page is ShortcutPage => page.id !== "workspace" && page.id !== "ops";

export interface PageVisibility {
  operator?: boolean;
  desktopApp?: boolean;
}

export const SHORTCUT_PAGES: readonly ShortcutPage[] = RAIL_PAGES.filter(isShortcutPage);

export const isPageShown = (id: PageId, publicMode: boolean, visibility: PageVisibility = {}): boolean => {
  const operator = visibility.operator ?? false;
  const desktopApp = visibility.desktopApp ?? isDesktopApp();
  if (id === "ops") return publicMode && operator;
  if (id === "accumulate") return !publicMode || desktopApp;
  return true;
};

export const railPagesFor = (publicMode: boolean, visibility?: PageVisibility): readonly RailPage[] =>
  RAIL_PAGES.filter((page) => isPageShown(page.id, publicMode, visibility));

export const shortcutPagesFor = (publicMode: boolean, visibility?: PageVisibility): readonly ShortcutPage[] =>
  SHORTCUT_PAGES.filter((page) => isPageShown(page.id, publicMode, visibility));

export const JOURNAL_ANALYTICS_PATH = "/journal/analytics";

export function pageOfPath(pathname: string): PageId | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === JOURNAL_ANALYTICS_PATH) return "journal";
  return ALL_PAGES.find((page) => page.path === path)?.id ?? null;
}

export const pathOfPage = (id: PageId): string => ALL_PAGES.find((page) => page.id === id)!.path;

export type ContentPageId = "market" | "heatmap" | "etf" | "journal" | "backtest" | "accumulate" | "ops";

export const isContentPage = (id: PageId): id is ContentPageId =>
  id === "market" || id === "heatmap" || id === "etf" || id === "journal" || id === "backtest" || id === "accumulate" || id === "ops";
