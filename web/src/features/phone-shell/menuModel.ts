import {
  type ContentPageId,
  isContentPage,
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
    if (page.id === "workspace") {
      items.push(
        { id: "chart", label: "차트", target: { kind: "chart" } },
        { id: "watch", label: "관심종목", target: { kind: "screen", screen: "watch" } },
      );
      continue;
    }
    if (isContentPage(page.id)) {
      items.push({
        id: page.id,
        label: page.label,
        target: { kind: "page", page: page.id, path: page.path },
      });
      if (page.id === "etf") {
        items.push(
          { id: "screener", label: "스크리너", target: { kind: "screener" } },
          { id: "flow", label: "수급", target: { kind: "flow" } },
        );
      }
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
