import {
  type ContentPageId,
  isPageShown,
  JOURNAL_ANALYTICS_PATH,
  type PageId,
  type PageVisibility,
  pathOfPage,
} from "../page-rail/pages";
import type { PhonePrimaryScreen, PhoneRoute } from "./routes";

export type PhoneMenuGroupId = "mine" | "market" | "other";

export type PhoneMenuTileId =
  | "home"
  | "watch"
  | "journal"
  | "market"
  | "heatmap"
  | "rank"
  | "flow"
  | "etf"
  | "screener"
  | "community"
  | "chat"
  | "backtest"
  | "requests"
  | "me"
  | "ops";

export type PhoneMenuItemId = "stock" | PhoneMenuTileId;

export type PhoneMenuTarget =
  | { readonly kind: "stock" }
  | { readonly kind: "screen"; readonly screen: PhonePrimaryScreen }
  | { readonly kind: "page"; readonly page: ContentPageId; readonly path: string }
  | { readonly kind: "screener" }
  | { readonly kind: "flow" };

export interface PhoneMenuItem {
  readonly id: PhoneMenuTileId;
  readonly label: string;
  readonly target: PhoneMenuTarget;
}

export interface PhoneMenuGroup {
  readonly id: PhoneMenuGroupId;
  readonly label: string;
  readonly items: readonly PhoneMenuItem[];
}

export type PhoneHeaderTitle =
  | { readonly kind: "brand" }
  | { readonly kind: "title"; readonly title: string };

const SCREEN_LABELS = {
  home: "시장",
  watch: "관심종목",
  journal: "매매 복기",
  market: "시장 종합",
  heatmap: "히트맵",
  rank: "순위",
  flow: "시장 수급",
  etf: "ETF",
  screener: "스크리너",
  community: "커뮤니티",
  chat: "채팅",
  backtest: "백테스트",
  requests: "요청사항",
  me: "계정 · 설정",
  ops: "운영",
  stock: "종목",
  journalAnalytics: "수익 분석",
} as const;

const GROUP_LABELS: Readonly<Record<PhoneMenuGroupId, string>> = {
  mine: "내 화면",
  market: "시장",
  other: "그 밖",
};

function pageTarget(page: ContentPageId): PhoneMenuTarget {
  return { kind: "page", page, path: pathOfPage(page) };
}

export function buildPhoneMenuGroups(
  publicMode: boolean,
  visibility: PageVisibility = {},
): readonly PhoneMenuGroup[] {
  const otherItems: PhoneMenuItem[] = [
    { id: "community", label: SCREEN_LABELS.community, target: pageTarget("board") },
    { id: "chat", label: SCREEN_LABELS.chat, target: { kind: "screen", screen: "chat" } },
    { id: "backtest", label: SCREEN_LABELS.backtest, target: pageTarget("backtest") },
  ];
  if (isPageShown("requests", publicMode, visibility)) {
    otherItems.push({ id: "requests", label: SCREEN_LABELS.requests, target: pageTarget("requests") });
  }
  otherItems.push({ id: "me", label: SCREEN_LABELS.me, target: { kind: "screen", screen: "me" } });
  if (isPageShown("ops", publicMode, visibility)) {
    otherItems.push({ id: "ops", label: SCREEN_LABELS.ops, target: pageTarget("ops") });
  }

  return [
    {
      id: "mine",
      label: GROUP_LABELS.mine,
      items: [
        { id: "home", label: SCREEN_LABELS.home, target: { kind: "screen", screen: "home" } },
        { id: "watch", label: SCREEN_LABELS.watch, target: { kind: "screen", screen: "watch" } },
        { id: "journal", label: SCREEN_LABELS.journal, target: pageTarget("journal") },
      ],
    },
    {
      id: "market",
      label: GROUP_LABELS.market,
      items: [
        { id: "market", label: SCREEN_LABELS.market, target: pageTarget("market") },
        { id: "heatmap", label: SCREEN_LABELS.heatmap, target: pageTarget("heatmap") },
        { id: "rank", label: SCREEN_LABELS.rank, target: { kind: "screen", screen: "rank" } },
        { id: "flow", label: SCREEN_LABELS.flow, target: { kind: "flow" } },
        { id: "etf", label: SCREEN_LABELS.etf, target: pageTarget("etf") },
        { id: "screener", label: SCREEN_LABELS.screener, target: { kind: "screener" } },
      ],
    },
    {
      id: "other",
      label: GROUP_LABELS.other,
      items: otherItems,
    },
  ];
}

export function buildPhoneMenuItems(
  publicMode: boolean,
  visibility: PageVisibility = {},
): readonly PhoneMenuItem[] {
  return buildPhoneMenuGroups(publicMode, visibility).flatMap((group) => group.items);
}

export function activePhoneMenuId({
  page,
  route,
  screenerOpen,
}: {
  readonly page: PageId;
  readonly route: PhoneRoute;
  readonly screenerOpen: boolean;
}): PhoneMenuItemId | null {
  if (screenerOpen) return "screener";
  if (page !== "workspace") {
    if (page === "home") return null;
    if (page === "board") return "community";
    return page;
  }
  switch (route.kind) {
    case "stock":
      return "stock";
    case "flow":
      return "flow";
    case "screen":
      return route.screen;
  }
}

export function resolvePhoneHeaderTitle({
  page,
  route,
  pathname,
  screenerOpen,
}: {
  readonly page: PageId;
  readonly route: PhoneRoute;
  readonly pathname: string;
  readonly screenerOpen: boolean;
}): PhoneHeaderTitle {
  if (screenerOpen) return { kind: "title", title: SCREEN_LABELS.screener };
  if (page !== "workspace") {
    switch (page) {
      case "home":
        return { kind: "brand" };
      case "market":
        return { kind: "title", title: SCREEN_LABELS.market };
      case "heatmap":
        return { kind: "title", title: SCREEN_LABELS.heatmap };
      case "etf":
        return { kind: "title", title: SCREEN_LABELS.etf };
      case "board":
        return { kind: "title", title: SCREEN_LABELS.community };
      case "requests":
        return { kind: "title", title: SCREEN_LABELS.requests };
      case "journal": {
        const normalizedPath = pathname.replace(/\/+$/, "") || "/";
        return {
          kind: "title",
          title:
            normalizedPath === JOURNAL_ANALYTICS_PATH
              ? SCREEN_LABELS.journalAnalytics
              : SCREEN_LABELS.journal,
        };
      }
      case "backtest":
        return { kind: "title", title: SCREEN_LABELS.backtest };
      case "ops":
        return { kind: "title", title: SCREEN_LABELS.ops };
    }
  }
  switch (route.kind) {
    case "stock":
      return { kind: "title", title: SCREEN_LABELS.stock };
    case "flow":
      return { kind: "title", title: SCREEN_LABELS.flow };
    case "screen":
      switch (route.screen) {
        case "home":
          return { kind: "brand" };
        case "watch":
          return { kind: "title", title: SCREEN_LABELS.watch };
        case "rank":
          return { kind: "title", title: SCREEN_LABELS.rank };
        case "me":
          return { kind: "title", title: SCREEN_LABELS.me };
        case "chat":
          return { kind: "title", title: SCREEN_LABELS.chat };
      }
  }
}
