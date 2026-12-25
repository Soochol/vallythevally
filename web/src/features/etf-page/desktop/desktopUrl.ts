import { isGlobalTab, parseBasket, tabOf } from "../etfModel";
import { parseOverlapPair } from "../etfUrlState";

export type MoveWindow = "5" | "20";
export type FlowWindow = "daily" | "1" | "5" | "20";
export type FundKind = "all" | "active" | "passive";
export type FinderSort = "activity" | "flow_in" | "flow_out" | "cap" | "name";
export type FundSection = "changes" | "cash" | "similar";

export interface OverviewState {
  readonly window: MoveWindow;
  readonly stock: string | null;
  readonly flowWindow: FlowWindow;
  readonly query: string;
  readonly kind: FundKind;
  readonly sort: FinderSort;
}

export type DesktopView =
  | { readonly page: "overview"; readonly state: OverviewState; readonly startAt: "flows" | "stock" | null }
  | { readonly page: "fund"; readonly code: string; readonly compareWith: string | null; readonly startAt: FundSection | null };

const FLOW_WINDOWS: readonly FlowWindow[] = ["daily", "1", "5", "20"];
const FUND_KINDS: readonly FundKind[] = ["all", "active", "passive"];
const FINDER_SORTS: readonly FinderSort[] = ["activity", "flow_in", "flow_out", "cap", "name"];
const SECTION_OF_TAB: Readonly<Record<string, FundSection>> = { history: "changes", shares: "cash", similar: "similar" };

const oneOf = <T extends string>(raw: string | null, allowed: readonly T[], fallback: T): T => allowed.find((value) => value === raw) ?? fallback;

export const DEFAULT_OVERVIEW: OverviewState = { window: "5", stock: null, flowWindow: "daily", query: "", kind: "all", sort: "activity" };

export function parseDesktopView(params: URLSearchParams): DesktopView {
  const rawTab = params.get("tab");
  const tab = rawTab === null ? null : tabOf(rawTab);
  const code = params.get("code");
  if (tab === "overlap") {
    const basket = parseBasket(params.get("basket"));
    const pair = parseOverlapPair(params.get("cmp"), basket);
    const fund = pair?.rowCode ?? basket[0];
    if (fund !== undefined) return { page: "fund", code: fund, compareWith: pair?.columnCode ?? basket[1] ?? null, startAt: "similar" };
  }
  if (code !== null && code !== "" && (tab === null || !isGlobalTab(tab))) {
    return { page: "fund", code, compareWith: params.get("with"), startAt: (rawTab !== null && SECTION_OF_TAB[rawTab]) || null };
  }
  const stock = tab === "reverse" ? params.get("stock") : params.get("sel");
  return {
    page: "overview",
    state: {
      window: tab !== "flows" && params.get("win") === "20" ? "20" : "5",
      stock: stock === "" ? null : stock,
      flowWindow: tab === "flows" ? oneOf(params.get("win"), FLOW_WINDOWS, "5") : oneOf(params.get("flow"), FLOW_WINDOWS, DEFAULT_OVERVIEW.flowWindow),
      query: params.get("q") ?? "",
      kind: oneOf(params.get("style"), FUND_KINDS, "all"),
      sort: oneOf(params.get("sort"), FINDER_SORTS, "activity"),
    },
    startAt: tab === "flows" ? "flows" : tab === "reverse" && stock !== null && stock !== "" ? "stock" : null,
  };
}

export function overviewParams(state: OverviewState): URLSearchParams {
  const params = new URLSearchParams();
  if (state.window !== DEFAULT_OVERVIEW.window) params.set("win", state.window);
  if (state.stock !== null) params.set("sel", state.stock);
  if (state.flowWindow !== DEFAULT_OVERVIEW.flowWindow) params.set("flow", state.flowWindow);
  if (state.query !== "") params.set("q", state.query);
  if (state.kind !== DEFAULT_OVERVIEW.kind) params.set("style", state.kind);
  if (state.sort !== DEFAULT_OVERVIEW.sort) params.set("sort", state.sort);
  return params;
}

export function fundParams(code: string, compareWith: string | null = null): URLSearchParams {
  const params = new URLSearchParams({ code });
  if (compareWith !== null) params.set("with", compareWith);
  return params;
}
