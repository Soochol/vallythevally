export type PageId = "workspace" | "home" | "market" | "heatmap" | "etf" | "board" | "requests" | "journal" | "backtest" | "ops";

export interface PageEntry {
  id: PageId;
  path: string;
  label: string;
}

export const RAIL_PAGES = [
  { id: "workspace", path: "/chart", label: "작업 영역" },
  { id: "market", path: "/market", label: "시장" },
  { id: "heatmap", path: "/heatmap", label: "히트맵" },
  { id: "etf", path: "/etf", label: "ETF" },
  { id: "board", path: "/board", label: "게시판" },
  { id: "requests", path: "/requests", label: "요청사항" },
  { id: "journal", path: "/journal", label: "매매 복기" },
  { id: "backtest", path: "/backtest", label: "백테스트" },
  { id: "ops", path: "/ops", label: "운영" },
] as const satisfies readonly PageEntry[];

export const HOME_PAGE = { id: "home", path: "/", label: "시장" } as const satisfies PageEntry;

export const ALL_PAGES: readonly PageEntry[] = [...RAIL_PAGES, HOME_PAGE];

type RailPage = (typeof RAIL_PAGES)[number];
type ShortcutPage = Exclude<RailPage, { id: "workspace" | "ops" | "requests" }>;

const isShortcutPage = (page: RailPage): page is ShortcutPage =>
  page.id !== "workspace" && page.id !== "ops" && page.id !== "requests";

export interface PageVisibility {
  operator?: boolean;
  signedIn?: boolean;
}

export const SHORTCUT_PAGES: readonly ShortcutPage[] = RAIL_PAGES.filter(isShortcutPage);

export const isPageShown = (id: PageId, publicMode: boolean, visibility: PageVisibility = {}): boolean => {
  if (id === "ops") return publicMode && (visibility.operator ?? false);
  if (id === "requests") return publicMode && (visibility.signedIn ?? false);
  return true;
};

export const railPagesFor = (publicMode: boolean, visibility?: PageVisibility): readonly RailPage[] =>
  RAIL_PAGES.filter((page) => isPageShown(page.id, publicMode, visibility));

export const shortcutPagesFor = (publicMode: boolean, visibility?: PageVisibility): readonly ShortcutPage[] =>
  SHORTCUT_PAGES.filter((page) => isPageShown(page.id, publicMode, visibility));

export const FORMER_HOME_PATH = "/home";
export const JOURNAL_ANALYTICS_PATH = "/journal/analytics";
export const BOARD_DETAIL_PATH = "/board/:postId";
export const REQUESTS_DETAIL_PATH = "/requests/:requestId";

export function pageOfPath(pathname: string): PageId | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === JOURNAL_ANALYTICS_PATH) return "journal";
  if (path === "/board" || path.startsWith("/board/")) return "board";
  if (path === "/requests" || path.startsWith("/requests/")) return "requests";
  return ALL_PAGES.find((page) => page.path === path)?.id ?? null;
}

export const pathOfPage = (id: PageId): string => ALL_PAGES.find((page) => page.id === id)!.path;

export const labelOfPage = (id: PageId): string => ALL_PAGES.find((page) => page.id === id)!.label;

const CARDLESS_PAGES: ReadonlySet<PageId> = new Set<PageId>(["home", "market", "heatmap", "etf", "board", "requests", "journal", "backtest", "ops"]);

export const isCardlessPage = (id: PageId): boolean => CARDLESS_PAGES.has(id);

export const usesPageBackground = (id: PageId): boolean => id === "workspace" || isCardlessPage(id);

export type NonWorkspacePageId = Exclude<PageId, "workspace">;

export type ContentPageId = "market" | "heatmap" | "etf" | "board" | "requests" | "journal" | "backtest" | "ops";

export const isContentPage = (id: PageId): id is ContentPageId =>
  id === "market" ||
  id === "heatmap" ||
  id === "etf" ||
  id === "board" ||
  id === "requests" ||
  id === "journal" ||
  id === "backtest" ||
  id === "ops";
