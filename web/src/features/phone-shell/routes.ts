import type { PageId } from "../page-rail/pages";
import type { PhoneShellTab } from "../../stores/selection";

export const PHONE_TABS = ["home", "watch", "explore", "alerts", "me"] as const satisfies readonly PhoneShellTab[];

export const PHONE_SCREEN_NAMES = ["home", "watch", "explore", "alerts", "me", "stock", "flow"] as const;

export type PhoneScreenName = (typeof PHONE_SCREEN_NAMES)[number];

export interface PhoneTabMeta {
  readonly label: string;
  readonly ariaLabel: string;
  readonly title: string;
}

export const PHONE_TAB_META: Readonly<Record<PhoneShellTab, PhoneTabMeta>> = {
  home: { label: "홈", ariaLabel: "홈", title: "홈" },
  watch: { label: "관심", ariaLabel: "관심종목", title: "관심" },
  explore: { label: "탐색", ariaLabel: "탐색", title: "탐색" },
  alerts: { label: "알림", ariaLabel: "알림", title: "알림" },
  me: { label: "내 것", ariaLabel: "내 것", title: "내 것" },
};

export type PhoneRoute =
  | { readonly kind: "tab"; readonly tab: PhoneShellTab; readonly section: string | null }
  | { readonly kind: "stock"; readonly symbol: string | null; readonly section: string | null; readonly list?: string | null }
  | { readonly kind: "flow"; readonly section: string | null };

export function isPhoneShellTab(value: string | null | undefined): value is PhoneShellTab {
  return value !== null && value !== undefined && (PHONE_TABS as readonly string[]).includes(value);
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
    return list ? { kind: "stock", symbol: params.get("code") || null, section, list } : { kind: "stock", symbol: params.get("code") || null, section };
  }
  if (screen === "flow") {
    return { kind: "flow", section };
  }

  const tab = params.get("tab");
  if (isPhoneShellTab(tab)) {
    return { kind: "tab", tab, section };
  }

  const legacySymbol = params.get("symbol");
  if (legacySymbol) {
    return list ? { kind: "stock", symbol: legacySymbol, section, list } : { kind: "stock", symbol: legacySymbol, section };
  }

  return options.hasHomeScreen
    ? { kind: "tab", tab: "home", section: null }
    : { kind: "stock", symbol: null, section: null };
}

export function buildPhoneUrl(route: PhoneRoute): string {
  const params = new URLSearchParams();
  switch (route.kind) {
    case "tab":
      params.set("tab", route.tab);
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

export function tabForContentPage(page: PageId): PhoneShellTab {
  switch (page) {
    case "heatmap":
    case "etf":
      return "explore";
    case "journal":
    case "backtest":
    case "accumulate":
    case "ops":
      return "me";
    case "market":
    case "workspace":
    case "home":
      return "home";
  }
}
