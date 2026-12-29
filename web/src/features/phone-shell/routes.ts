export type PhonePrimaryScreen = "home" | "watch" | "find" | "rank" | "me" | "chat";

export const PHONE_PRIMARY_SCREENS = [
  "home",
  "watch",
  "find",
  "rank",
  "me",
  "chat",
] as const satisfies readonly PhonePrimaryScreen[];

export const PHONE_SCREEN_NAMES = ["home", "watch", "find", "rank", "me", "chat", "stock", "flow"] as const;

export type PhoneScreenName = (typeof PHONE_SCREEN_NAMES)[number];

export const PHONE_STOCK_SECTIONS = ["chart", "book", "flow", "info"] as const;

export type PhoneStockSectionId = (typeof PHONE_STOCK_SECTIONS)[number];

export const DEFAULT_STOCK_SECTION: PhoneStockSectionId = "chart";

export function isPhoneStockSectionId(
  value: string | null | undefined,
): value is PhoneStockSectionId {
  return (
    value !== null &&
    value !== undefined &&
    (PHONE_STOCK_SECTIONS as readonly string[]).includes(value)
  );
}

export function normalizeStockSection(value: string | null | undefined): PhoneStockSectionId {
  if (isPhoneStockSectionId(value)) return value;
  if (value === "trades") return "book";
  return DEFAULT_STOCK_SECTION;
}

export const PHONE_WATCH_TABS = ["list", "table", "map", "edit"] as const;

export type PhoneWatchTabId = (typeof PHONE_WATCH_TABS)[number];

export type PhonePersistedWatchTabId = Exclude<PhoneWatchTabId, "edit">;

export const DEFAULT_WATCH_TAB: PhonePersistedWatchTabId = "list";

export function isPhoneWatchTabId(
  value: string | null | undefined,
): value is PhoneWatchTabId {
  return (
    value !== null &&
    value !== undefined &&
    (PHONE_WATCH_TABS as readonly string[]).includes(value)
  );
}

export function normalizeWatchTab(value: string | null | undefined): PhoneWatchTabId {
  return isPhoneWatchTabId(value) ? value : DEFAULT_WATCH_TAB;
}

export function normalizePersistedWatchTab(
  value: string | null | undefined,
): PhonePersistedWatchTabId {
  const normalized = normalizeWatchTab(value);
  return normalized === "edit" ? DEFAULT_WATCH_TAB : normalized;
}

export const PHONE_RANK_TABS = ["tradeAmount", "gainers", "losers", "whale", "program"] as const;

export type PhoneRankTabId = (typeof PHONE_RANK_TABS)[number];

export const DEFAULT_RANK_TAB: PhoneRankTabId = "tradeAmount";

export function isPhoneRankTabId(
  value: string | null | undefined,
): value is PhoneRankTabId {
  return (
    value !== null &&
    value !== undefined &&
    (PHONE_RANK_TABS as readonly string[]).includes(value)
  );
}

export function normalizeRankTab(value: string | null | undefined): PhoneRankTabId {
  return isPhoneRankTabId(value) ? value : DEFAULT_RANK_TAB;
}

export const PHONE_MARKET_TABS = ["flow", "rotation", "breadth"] as const;

export type PhoneMarketTabId = (typeof PHONE_MARKET_TABS)[number];

export const DEFAULT_MARKET_TAB: PhoneMarketTabId = "flow";

export function isPhoneMarketTabId(
  value: string | null | undefined,
): value is PhoneMarketTabId {
  return (
    value !== null &&
    value !== undefined &&
    (PHONE_MARKET_TABS as readonly string[]).includes(value)
  );
}

export function normalizeMarketTab(value: string | null | undefined): PhoneMarketTabId {
  return isPhoneMarketTabId(value) ? value : DEFAULT_MARKET_TAB;
}

export const PHONE_HEATMAP_TABS = ["board", "list", "leading"] as const;

export type PhoneHeatmapTabId = (typeof PHONE_HEATMAP_TABS)[number];

export const DEFAULT_HEATMAP_TAB: PhoneHeatmapTabId = "board";

export function isPhoneHeatmapTabId(
  value: string | null | undefined,
): value is PhoneHeatmapTabId {
  return (
    value !== null &&
    value !== undefined &&
    (PHONE_HEATMAP_TABS as readonly string[]).includes(value)
  );
}

export function normalizeHeatmapTab(value: string | null | undefined): PhoneHeatmapTabId {
  return isPhoneHeatmapTabId(value) ? value : DEFAULT_HEATMAP_TAB;
}

export const PHONE_FLOW_TABS = ["whale", "program", "investors"] as const;

export type PhoneFlowTabId = (typeof PHONE_FLOW_TABS)[number];

export const DEFAULT_FLOW_TAB: PhoneFlowTabId = "whale";

export function isPhoneFlowTabId(
  value: string | null | undefined,
): value is PhoneFlowTabId {
  return (
    value !== null &&
    value !== undefined &&
    (PHONE_FLOW_TABS as readonly string[]).includes(value)
  );
}

export function normalizeFlowTab(value: string | null | undefined): PhoneFlowTabId {
  return isPhoneFlowTabId(value) ? value : DEFAULT_FLOW_TAB;
}

export const PHONE_ETF_TABS = ["list", "flows", "accumulation"] as const;

export type PhoneEtfTabId = (typeof PHONE_ETF_TABS)[number];

export const DEFAULT_ETF_TAB: PhoneEtfTabId = "list";

export function isPhoneEtfTabId(
  value: string | null | undefined,
): value is PhoneEtfTabId {
  return (
    value !== null &&
    value !== undefined &&
    (PHONE_ETF_TABS as readonly string[]).includes(value)
  );
}

export function normalizeEtfTab(value: string | null | undefined): PhoneEtfTabId {
  return isPhoneEtfTabId(value) ? value : DEFAULT_ETF_TAB;
}

export const PHONE_ETF_FUND_TABS = ["holdings", "history", "shares"] as const;

export type PhoneEtfFundTabId = (typeof PHONE_ETF_FUND_TABS)[number];

export const DEFAULT_ETF_FUND_TAB: PhoneEtfFundTabId = "holdings";

export function isPhoneEtfFundTabId(
  value: string | null | undefined,
): value is PhoneEtfFundTabId {
  return (
    value !== null &&
    value !== undefined &&
    (PHONE_ETF_FUND_TABS as readonly string[]).includes(value)
  );
}

export function normalizeEtfFundTab(value: string | null | undefined): PhoneEtfFundTabId {
  return isPhoneEtfFundTabId(value) ? value : DEFAULT_ETF_FUND_TAB;
}

export const PHONE_SCREENER_TABS = ["results", "conditions", "saved"] as const;

export type PhoneScreenerTabId = (typeof PHONE_SCREENER_TABS)[number];

export const DEFAULT_SCREENER_TAB: PhoneScreenerTabId = "results";

export function isPhoneScreenerTabId(
  value: string | null | undefined,
): value is PhoneScreenerTabId {
  return (
    value !== null &&
    value !== undefined &&
    (PHONE_SCREENER_TABS as readonly string[]).includes(value)
  );
}

export function normalizeScreenerTab(value: string | null | undefined): PhoneScreenerTabId {
  return isPhoneScreenerTabId(value) ? value : DEFAULT_SCREENER_TAB;
}

export type PhoneRoute =
  | { readonly kind: "screen"; readonly screen: PhonePrimaryScreen; readonly section: string | null }
  | {
      readonly kind: "stock";
      readonly symbol: string | null;
      readonly section: string | null;
      readonly list?: string | null;
    }
  | { readonly kind: "flow"; readonly section: string | null };

export function isPhonePrimaryScreen(value: string | null | undefined): value is PhonePrimaryScreen {
  return value !== null && value !== undefined && (PHONE_PRIMARY_SCREENS as readonly string[]).includes(value);
}

export function isPhoneScreenName(value: string | null | undefined): value is PhoneScreenName {
  return value !== null && value !== undefined && (PHONE_SCREEN_NAMES as readonly string[]).includes(value);
}

export function parsePhoneRoute(
  search: string,
  options: { readonly hasHomeScreen: boolean; readonly opensChart?: boolean },
): PhoneRoute {
  const params = new URLSearchParams(search);
  const screen = params.get("screen");
  const section = params.get("section") || null;
  const list = params.get("list") || null;

  if (screen === "stock") {
    const symbol = params.get("code") || null;
    return list ? { kind: "stock", symbol, section, list } : { kind: "stock", symbol, section };
  }
  if (screen === "chart") {
    const symbol = params.get("code") || null;
    return list
      ? { kind: "stock", symbol, section: "chart", list }
      : { kind: "stock", symbol, section: "chart" };
  }
  if (screen === "flow") {
    return { kind: "flow", section };
  }
  if (screen === "explore") {
    return { kind: "screen", screen: "rank", section };
  }
  if (isPhonePrimaryScreen(screen)) {
    return { kind: "screen", screen, section };
  }

  const legacyTab = params.get("tab");
  if (legacyTab === "explore") {
    return { kind: "screen", screen: "rank", section };
  }
  if (isPhonePrimaryScreen(legacyTab)) {
    return { kind: "screen", screen: legacyTab, section };
  }

  const stockSection = section ?? (options.opensChart ? "chart" : null);
  const legacySymbol = params.get("symbol");
  if (legacySymbol) {
    return list
      ? { kind: "stock", symbol: legacySymbol, section: stockSection, list }
      : { kind: "stock", symbol: legacySymbol, section: stockSection };
  }

  if (options.opensChart) return { kind: "stock", symbol: null, section: stockSection };

  return options.hasHomeScreen
    ? { kind: "screen", screen: "home", section: null }
    : { kind: "stock", symbol: null, section: null };
}

export function buildPhoneUrl(route: PhoneRoute): string {
  const params = new URLSearchParams();
  switch (route.kind) {
    case "screen":
      params.set("screen", route.screen);
      if (route.section) params.set("section", route.section);
      return `/?${params.toString()}`;
    case "stock":
      params.set("screen", "stock");
      if (route.symbol) params.set("code", route.symbol);
      if (route.section) params.set("section", route.section);
      if (route.list) params.set("list", route.list);
      return `/?${params.toString()}`;
    case "flow":
      params.set("screen", "flow");
      if (route.section) params.set("section", route.section);
      return `/?${params.toString()}`;
  }
}
