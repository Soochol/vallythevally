export type PhonePrimaryScreen = "home" | "watch" | "explore" | "me";

export const PHONE_PRIMARY_SCREENS = [
  "home",
  "watch",
  "explore",
  "me",
] as const satisfies readonly PhonePrimaryScreen[];

export const PHONE_SCREEN_NAMES = ["home", "watch", "explore", "me", "stock", "flow"] as const;

export type PhoneScreenName = (typeof PHONE_SCREEN_NAMES)[number];

export const PHONE_STOCK_SECTIONS = ["chart", "book", "flow", "info", "talk"] as const;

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
  if (value === "community") return "talk";
  if (value === "trades") return "book";
  return DEFAULT_STOCK_SECTION;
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
  options: { readonly hasHomeScreen: boolean },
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
  if (isPhonePrimaryScreen(screen)) {
    return { kind: "screen", screen, section };
  }

  const legacyTab = params.get("tab");
  if (isPhonePrimaryScreen(legacyTab)) {
    return { kind: "screen", screen: legacyTab, section };
  }

  const legacySymbol = params.get("symbol");
  if (legacySymbol) {
    return list
      ? { kind: "stock", symbol: legacySymbol, section, list }
      : { kind: "stock", symbol: legacySymbol, section };
  }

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
