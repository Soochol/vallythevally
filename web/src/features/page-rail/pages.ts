export type PageId = "workspace" | "home" | "market" | "heatmap" | "etf" | "journal" | "backtest" | "accumulate";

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
] as const satisfies readonly PageEntry[];

export const HOME_PAGE = { id: "home", path: "/home", label: "랜딩" } as const satisfies PageEntry;

export const ALL_PAGES: readonly PageEntry[] = [...RAIL_PAGES, HOME_PAGE];

export const SHORTCUT_PAGES = RAIL_PAGES.filter((page) => page.id !== "workspace");

export type PhoneMorePageEntry = Exclude<(typeof RAIL_PAGES)[number], { readonly id: "workspace" | "market" }>;
export type PhoneMorePageId = PhoneMorePageEntry["id"];

const isPhoneMorePage = (page: (typeof RAIL_PAGES)[number]): page is PhoneMorePageEntry => page.id !== "workspace" && page.id !== "market";

export const PHONE_MORE_PAGES: readonly PhoneMorePageEntry[] = RAIL_PAGES.filter(isPhoneMorePage);

const HIDDEN_IN_PUBLIC_MODE: readonly PageId[] = ["accumulate"];

export const isPageShown = (id: PageId, publicMode: boolean): boolean => !(publicMode && HIDDEN_IN_PUBLIC_MODE.includes(id));

export const railPagesFor = (publicMode: boolean): readonly (typeof RAIL_PAGES)[number][] => RAIL_PAGES.filter((page) => isPageShown(page.id, publicMode));

export const shortcutPagesFor = (publicMode: boolean): typeof SHORTCUT_PAGES => SHORTCUT_PAGES.filter((page) => isPageShown(page.id, publicMode));

export const phoneMorePagesFor = (publicMode: boolean): readonly PhoneMorePageEntry[] => PHONE_MORE_PAGES.filter((page) => isPageShown(page.id, publicMode));

export const JOURNAL_ANALYTICS_PATH = "/journal/analytics";

export function pageOfPath(pathname: string): PageId | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === JOURNAL_ANALYTICS_PATH) return "journal";
  return ALL_PAGES.find((page) => page.path === path)?.id ?? null;
}

export const pathOfPage = (id: PageId): string => ALL_PAGES.find((page) => page.id === id)!.path;

export type ContentPageId = "market" | "heatmap" | "etf" | "journal" | "backtest" | "accumulate";

export const isContentPage = (id: PageId): id is ContentPageId =>
  id === "market" || id === "heatmap" || id === "etf" || id === "journal" || id === "backtest" || id === "accumulate";
