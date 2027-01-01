import { viewOf, type MarketView } from "../market-page/marketSections";
import {
  type ContentPageId,
  isPageShown,
  JOURNAL_ANALYTICS_PATH,
  pageOfPath,
  STOCK_PAGE,
  type PageVisibility,
} from "../page-rail/pages";
import {
  isPhoneFlowTabId,
  normalizeRankTab,
  parsePhoneRoute,
  type PhoneFlowTabId,
  type PhoneMarketTabId,
  type PhoneRankTabId,
  type PhoneRoute,
} from "./routes";

export const PHONE_TABS = [
  { id: "market", label: "시장" },
  { id: "watch", label: "관심" },
  { id: "find", label: "찾기" },
  { id: "rank", label: "순위" },
  { id: "me", label: "내 것" },
] as const;

export type PhoneTabId = (typeof PHONE_TABS)[number]["id"];

export type PhonePlaceId =
  | "today"
  | "brief"
  | "calendar"
  | "heatmap"
  | PhoneMarketTabId
  | "etf"
  | "watch"
  | "search"
  | "screener"
  | PhoneRankTabId
  | "menu"
  | "journal"
  | "backtest"
  | "chat"
  | "board"
  | "requests"
  | "ops"
  | "settings"
  | "stock";

export interface PhonePlace {
  readonly id: PhonePlaceId;
  readonly tab: PhoneTabId;
  readonly label: string;
  readonly href: string;
  readonly page?: ContentPageId;
  readonly unlisted?: true;
}

export const PHONE_PLACES: readonly PhonePlace[] = [
  { id: "today", tab: "market", label: "오늘", href: "/?screen=home" },
  { id: "brief", tab: "market", label: "시황", href: "/brief", page: "brief" },
  { id: "calendar", tab: "market", label: "캘린더", href: "/calendar", page: "calendar" },
  { id: "heatmap", tab: "market", label: "히트맵", href: "/heatmap", page: "heatmap" },
  { id: "flow", tab: "market", label: "수급", href: "/market?view=flow", page: "market" },
  { id: "rotation", tab: "market", label: "업종", href: "/market?view=rotation", page: "market" },
  { id: "breadth", tab: "market", label: "등락", href: "/market?view=breadth", page: "market" },
  { id: "etf", tab: "market", label: "ETF", href: "/etf", page: "etf" },
  { id: "watch", tab: "watch", label: "관심종목", href: "/?screen=watch" },
  { id: "search", tab: "find", label: "종목 찾기", href: "/?screen=find" },
  { id: "screener", tab: "find", label: "조건검색", href: "/?screen=find&section=screener" },
  { id: "tradeAmount", tab: "rank", label: "거래대금", href: "/?screen=rank&section=tradeAmount" },
  { id: "gainers", tab: "rank", label: "상승", href: "/?screen=rank&section=gainers" },
  { id: "losers", tab: "rank", label: "하락", href: "/?screen=rank&section=losers" },
  { id: "whale", tab: "rank", label: "고래", href: "/?screen=rank&section=whale" },
  { id: "program", tab: "rank", label: "프로그램", href: "/?screen=rank&section=program" },
  { id: "menu", tab: "me", label: "내 것", href: "/?screen=me" },
  { id: "journal", tab: "me", label: "매매 복기", href: "/journal", page: "journal" },
  { id: "backtest", tab: "me", label: "백테스트", href: "/backtest", page: "backtest" },
  { id: "chat", tab: "me", label: "채팅", href: "/?screen=chat" },
  { id: "board", tab: "me", label: "게시판", href: "/board", page: "board" },
  { id: "requests", tab: "me", label: "요청사항", href: "/requests", page: "requests" },
  { id: "ops", tab: "me", label: "운영", href: "/ops", page: "ops" },
  { id: "settings", tab: "me", label: "설정", href: "/?screen=me&section=settings" },
  { id: "stock", tab: "find", label: STOCK_PAGE.label, href: STOCK_PAGE.path, page: "stock", unlisted: true },
];

export const PHONE_FLOW_VIEWS = [
  { id: "index", label: "흐름", href: "/market?view=flow" },
  { id: "whale", label: "고래", href: "/?screen=flow&section=whale" },
  { id: "program", label: "프로그램", href: "/?screen=flow&section=program" },
  { id: "investors", label: "투자자", href: "/?screen=flow&section=investors" },
] as const satisfies readonly { readonly id: "index" | PhoneFlowTabId; readonly label: string; readonly href: string }[];

export type PhoneFlowViewId = (typeof PHONE_FLOW_VIEWS)[number]["id"];

export function placeById(id: PhonePlaceId): PhonePlace {
  return PHONE_PLACES.find((place) => place.id === id)!;
}

export function isPlaceShown(place: PhonePlace, publicMode: boolean, visibility: PageVisibility = {}): boolean {
  return place.page === undefined || isPageShown(place.page, publicMode, visibility);
}

export function placesOfTab(
  tab: PhoneTabId,
  publicMode: boolean,
  visibility: PageVisibility = {},
): readonly PhonePlace[] {
  return PHONE_PLACES.filter((place) => place.tab === tab && place.unlisted !== true && isPlaceShown(place, publicMode, visibility));
}

const TITLE_OF_PLACE: Partial<Record<PhonePlaceId, string>> = {
  watch: "관심종목",
  search: "찾기",
  screener: "찾기",
  menu: "내 것",
  journal: "매매 복기",
  backtest: "백테스트",
  chat: "채팅",
  board: "게시판",
  requests: "요청사항",
  ops: "운영",
  settings: "설정",
  stock: STOCK_PAGE.label,
};

export function phoneHeaderTitle(place: PhonePlace, pathname: string): string | undefined {
  if (place.tab === "market") return undefined;
  if (place.tab === "rank") return "순위";
  if (place.id === "journal" && pathname.replace(/\/+$/, "") === JOURNAL_ANALYTICS_PATH) return "수익 현황";
  return TITLE_OF_PLACE[place.id];
}

export type PhoneStockRoute = Extract<PhoneRoute, { readonly kind: "stock" }>;

export type PhoneLocation =
  | { readonly kind: "stock"; readonly route: PhoneStockRoute }
  | { readonly kind: "place"; readonly place: PhonePlaceId; readonly section: string | null };

export interface PhoneLocationFallbacks {
  readonly marketTab: PhoneMarketTabId;
  readonly flowTab: PhoneFlowTabId;
  readonly rankTab: PhoneRankTabId;
  readonly hasHomeScreen?: boolean;
}

const MARKET_PLACE_OF_VIEW: Record<MarketView, PhoneMarketTabId> = {
  flow: "flow",
  ranking: "flow",
  time: "flow",
  investors: "flow",
  money: "flow",
  funds: "flow",
  rotation: "rotation",
  breadth: "breadth",
  disclosures: "breadth",
};

const at = (place: PhonePlaceId, section: string | null = null): PhoneLocation => ({ kind: "place", place, section });

export function resolvePhoneLocation(
  pathname: string,
  search: string,
  { marketTab, flowTab, rankTab, hasHomeScreen = true }: PhoneLocationFallbacks,
): PhoneLocation {
  const page = pageOfPath(pathname);
  if (page === "market") {
    const params = new URLSearchParams(search);
    const view = viewOf(params.get("view")) ?? viewOf(params.get("section"));
    const place = view === null ? marketTab : MARKET_PLACE_OF_VIEW[view];
    return place === "flow" ? at("flow", "index") : at(place);
  }
  if (page !== null && page !== "workspace" && page !== "home") return at(page);

  const route = parsePhoneRoute(search, { hasHomeScreen, opensChart: page === "workspace" });
  if (route.kind === "stock") return { kind: "stock", route };
  if (route.kind === "flow") {
    if (route.section === null) return at("flow", flowTab);
    return at("flow", isPhoneFlowTabId(route.section) ? route.section : "whale");
  }
  switch (route.screen) {
    case "home":
      return at("today");
    case "watch":
      return at("watch", route.section);
    case "rank":
      return at(route.section === null ? rankTab : normalizeRankTab(route.section));
    case "find":
      return at(route.section === "screener" ? "screener" : "search");
    case "chat":
      return at("chat");
    case "me":
      if (route.section === null) return at("menu");
      return at("settings", route.section === "settings" ? null : route.section);
  }
}
