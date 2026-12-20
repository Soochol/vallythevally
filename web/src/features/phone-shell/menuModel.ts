import {
  type ContentPageId,
  type PageId,
  type PageVisibility,
  railPagesFor,
} from "../page-rail/pages";
import type { PhonePrimaryScreen, PhoneRoute } from "./routes";

export type PhoneMenuItemId =
  | "chart"
  | "watch"
  | "market"
  | "heatmap"
  | "etf"
  | "screener"
  | "flow"
  | "journal"
  | "backtest"
  | "ops"
  | "me";

export type PhoneMenuTarget =
  | { readonly kind: "chart" }
  | { readonly kind: "screen"; readonly screen: PhonePrimaryScreen }
  | { readonly kind: "page"; readonly page: ContentPageId; readonly path: string }
  | { readonly kind: "screener" }
  | { readonly kind: "flow" };

export interface PhoneMenuItem {
  readonly id: Exclude<PhoneMenuItemId, "me">;
  readonly label: string;
  readonly target: PhoneMenuTarget;
}

export function buildPhoneMenuItems(
  publicMode: boolean,
  visibility: PageVisibility = {},
): readonly PhoneMenuItem[] {
  const items: PhoneMenuItem[] = [];
  for (const page of railPagesFor(publicMode, visibility)) {
    switch (page.id) {
      case "workspace":
        items.push({ id: "chart", label: "차트", target: { kind: "chart" } });
        items.push({ id: "watch", label: "관심종목", target: { kind: "screen", screen: "watch" } });
        break;
      case "market":
        items.push({ id: "market", label: page.label, target: { kind: "page", page: "market", path: page.path } });
        break;
      case "heatmap":
        items.push({ id: "heatmap", label: page.label, target: { kind: "page", page: "heatmap", path: page.path } });
        break;
      case "etf":
        items.push({ id: "etf", label: page.label, target: { kind: "page", page: "etf", path: page.path } });
        items.push({ id: "screener", label: "스크리너", target: { kind: "screener" } });
        items.push({ id: "flow", label: "수급", target: { kind: "flow" } });
        break;
      case "journal":
        items.push({ id: "journal", label: page.label, target: { kind: "page", page: "journal", path: page.path } });
        break;
      case "backtest":
        items.push({ id: "backtest", label: page.label, target: { kind: "page", page: "backtest", path: page.path } });
        break;
      case "ops":
        items.push({ id: "ops", label: page.label, target: { kind: "page", page: "ops", path: page.path } });
        break;
    }
  }
  return items;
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
    return page === "home" ? null : page;
  }
  switch (route.kind) {
    case "chart":
      return "chart";
    case "flow":
      return "flow";
    case "stock":
      return null;
    case "screen":
      if (route.screen === "watch" || route.screen === "me") return route.screen;
      return null;
  }
}
