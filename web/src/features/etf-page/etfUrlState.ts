import type { EtfAccumulationDirection } from "../../api/generated/EtfAccumulationDirection";
import type { EtfAccumulationStyle } from "../../api/generated/EtfAccumulationStyle";
import type { EtfFlowDirection } from "../../api/generated/EtfFlowDirection";
import type { EtfFlowScope } from "../../api/generated/EtfFlowScope";
import type { EtfFlowSort } from "../../api/generated/EtfFlowSort";
import {
  NO_FILTER,
  SORT_CHOICES,
  type FundFilter,
  type FundSort,
  type HistoryKindFilter,
  type StyleFilter,
  type TabId,
  type TreemapLens,
} from "./etfModel";

export interface ListUrlState {
  filter: FundFilter;
  sort: FundSort;
}

export const DEFAULT_LIST_STATE: ListUrlState = {
  filter: NO_FILTER,
  sort: "name",
};

export interface OrderUrlState {
  key: string;
  descending: boolean;
}

export type AccumulationWindowOption = "5" | "20";
export type AccumulationFilterKey = "added" | "aligned" | "multi";

export interface AccumulationUrlState {
  direction: EtfAccumulationDirection;
  window: AccumulationWindowOption;
  scope: EtfAccumulationStyle;
  filters: readonly AccumulationFilterKey[];
  selected: string | null;
}

export const DEFAULT_ACCUMULATION_STATE: AccumulationUrlState = {
  direction: "buy",
  window: "5",
  scope: "active",
  filters: [],
  selected: null,
};

export type FlowWindowOption = "1" | "5" | "20" | "60";
export type FlowFilterKey = "streak" | "large";

export interface FlowUrlState {
  window: FlowWindowOption;
  direction: EtfFlowDirection;
  scope: EtfFlowScope;
  filters: readonly FlowFilterKey[];
  sort: EtfFlowSort;
}

export const DEFAULT_FLOW_STATE: FlowUrlState = {
  window: "5",
  direction: "all",
  scope: "all",
  filters: [],
  sort: "amount",
};

export interface HoldingsUrlState {
  lens: TreemapLens;
}

export const DEFAULT_HOLDINGS_STATE: HoldingsUrlState = {
  lens: "weight",
};

export type HistoryXrayOption = "on" | "off";

export interface HistoryUrlState {
  pair: string | null;
  xray: HistoryXrayOption;
  kind: HistoryKindFilter;
  fullRange: boolean;
}

export const DEFAULT_HISTORY_STATE: HistoryUrlState = {
  pair: null,
  xray: "on",
  kind: "all",
  fullRange: false,
};

export type SharesDaysOption = "20" | "60" | "120";
export type SharesOverlayKey = "shares" | "cumFlow" | "aum" | "nav";

export interface SharesUrlState {
  days: SharesDaysOption;
  overlays: readonly SharesOverlayKey[];
}

export const DEFAULT_SHARES_OVERLAYS: readonly SharesOverlayKey[] = ["shares", "cumFlow"];

export const DEFAULT_SHARES_STATE: SharesUrlState = {
  days: "60",
  overlays: DEFAULT_SHARES_OVERLAYS,
};

export interface OverlapPair {
  rowCode: string;
  columnCode: string;
}

export type OverlapViewMode = "three" | "butterfly";

export interface OverlapUrlState {
  cmp: OverlapPair | null;
  view: OverlapViewMode;
}

export const DEFAULT_OVERLAP_STATE: OverlapUrlState = {
  cmp: null,
  view: "three",
};

export interface ReverseUrlState {
  stock: string | null;
  hstyle: StyleFilter;
}

export const DEFAULT_REVERSE_STATE: ReverseUrlState = {
  stock: null,
  hstyle: "all",
};

export interface DrilldownFrom {
  tab: TabId;
  search: string;
}

const FUND_SORTS: readonly FundSort[] = SORT_CHOICES.map((choice) => choice.value);
const STYLE_FILTERS: readonly StyleFilter[] = ["all", "active", "passive"];
const ACC_FILTERS: readonly AccumulationFilterKey[] = ["added", "aligned", "multi"];
const FLOW_WINDOWS: readonly FlowWindowOption[] = ["1", "5", "20", "60"];
const FLOW_DIRECTIONS: readonly EtfFlowDirection[] = ["all", "inflow", "outflow"];
const FLOW_SCOPES: readonly EtfFlowScope[] = ["all", "catalog", "active", "passive"];
const FLOW_FILTERS: readonly FlowFilterKey[] = ["streak", "large"];
const FLOW_SORTS: readonly EtfFlowSort[] = ["amount", "flow_ratio", "share_pct", "aum", "streak"];
const TREEMAP_LENSES: readonly TreemapLens[] = ["weight", "ma", "flow"];
const HISTORY_KINDS: readonly HistoryKindFilter[] = ["all", "changed", "buy", "sell"];
const SHARES_DAYS: readonly SharesDaysOption[] = ["20", "60", "120"];
const SHARES_OVERLAYS: readonly SharesOverlayKey[] = ["shares", "cumFlow", "aum", "nav"];

export const TAB_SPECIFIC_KEYS = [
  "dir",
  "win",
  "scope",
  "f",
  "sel",
  "lens",
  "xray",
  "kind",
  "range",
  "pair",
  "days",
  "ov",
  "cmp",
  "view",
  "hstyle",
  "stock",
  "order",
] as const;

function parseOneOf<T extends string>(raw: string | null, allowed: readonly T[], fallback: T): T {
  if (raw === null) return fallback;
  return (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
}

function parseTokenList<T extends string>(raw: string | null, allowed: readonly T[]): T[] {
  if (raw === null || raw === "") return [];
  const present = new Set(raw.split(",").filter((token) => token !== ""));
  return allowed.filter((item) => present.has(item));
}

function nonEmpty(raw: string | null): string | null {
  return raw !== null && raw !== "" ? raw : null;
}

export function clearTabSpecificParams(query: URLSearchParams): void {
  for (const key of TAB_SPECIFIC_KEYS) query.delete(key);
}

export function parseListState(params: URLSearchParams): ListUrlState {
  const query = params.get("q") ?? "";
  const style = parseOneOf(params.get("style"), STYLE_FILTERS, "all");
  const issuer = nonEmpty(params.get("issuer"));
  const sort = parseOneOf(params.get("sort"), FUND_SORTS, "name");
  return { filter: { query, style, issuer }, sort };
}

export function writeListState(query: URLSearchParams, state: ListUrlState): void {
  query.delete("q");
  query.delete("style");
  query.delete("issuer");
  query.delete("sort");
  if (state.filter.query !== "") query.set("q", state.filter.query);
  if (state.filter.style !== "all") query.set("style", state.filter.style);
  if (state.filter.issuer !== null && state.filter.issuer !== "") query.set("issuer", state.filter.issuer);
  if (state.sort !== "name") query.set("sort", state.sort);
}

export function parseOrder(params: URLSearchParams): OrderUrlState | null {
  const raw = params.get("order");
  if (raw === null || raw === "" || raw === "-") return null;
  if (raw.startsWith("-")) return { key: raw.slice(1), descending: true };
  return { key: raw, descending: false };
}

export function writeOrder(query: URLSearchParams, order: OrderUrlState | null): void {
  query.delete("order");
  if (order === null || order.key === "") return;
  query.set("order", order.descending ? `-${order.key}` : order.key);
}

export function parseAccumulationState(params: URLSearchParams): AccumulationUrlState {
  return {
    direction: params.get("dir") === "sell" ? "sell" : "buy",
    window: params.get("win") === "20" ? "20" : "5",
    scope: params.get("scope") === "all" ? "all" : "active",
    filters: parseTokenList(params.get("f"), ACC_FILTERS),
    selected: nonEmpty(params.get("sel")),
  };
}

export function writeAccumulationState(query: URLSearchParams, state: AccumulationUrlState): void {
  query.delete("dir");
  query.delete("win");
  query.delete("scope");
  query.delete("f");
  query.delete("sel");
  if (state.direction !== "buy") query.set("dir", state.direction);
  if (state.window !== "5") query.set("win", state.window);
  if (state.scope !== "active") query.set("scope", state.scope);
  const filters = ACC_FILTERS.filter((item) => state.filters.includes(item));
  if (filters.length > 0) query.set("f", filters.join(","));
  if (state.selected !== null && state.selected !== "") query.set("sel", state.selected);
}

export function parseFlowState(params: URLSearchParams): FlowUrlState {
  const parsedOrder = parseOrder(params);
  const sort = parseOneOf(parsedOrder?.key ?? null, FLOW_SORTS, "amount");
  return {
    window: parseOneOf(params.get("win"), FLOW_WINDOWS, "5"),
    direction: parseOneOf(params.get("dir"), FLOW_DIRECTIONS, "all"),
    scope: parseOneOf(params.get("scope"), FLOW_SCOPES, "all"),
    filters: parseTokenList(params.get("f"), FLOW_FILTERS),
    sort,
  };
}

export function writeFlowState(query: URLSearchParams, state: FlowUrlState): void {
  query.delete("win");
  query.delete("dir");
  query.delete("scope");
  query.delete("f");
  query.delete("order");
  if (state.window !== "5") query.set("win", state.window);
  if (state.direction !== "all") query.set("dir", state.direction);
  if (state.scope !== "all") query.set("scope", state.scope);
  const filters = FLOW_FILTERS.filter((item) => state.filters.includes(item));
  if (filters.length > 0) query.set("f", filters.join(","));
  if (state.sort !== "amount") writeOrder(query, { key: state.sort, descending: true });
}

export function parseHoldingsState(params: URLSearchParams): HoldingsUrlState {
  return {
    lens: parseOneOf(params.get("lens"), TREEMAP_LENSES, "weight"),
  };
}

export function writeHoldingsState(query: URLSearchParams, state: HoldingsUrlState): void {
  query.delete("lens");
  if (state.lens !== "weight") query.set("lens", state.lens);
}

export function parseHistoryState(params: URLSearchParams): HistoryUrlState {
  return {
    pair: nonEmpty(params.get("pair")),
    xray: params.get("xray") === "off" ? "off" : "on",
    kind: parseOneOf(params.get("kind"), HISTORY_KINDS, "all"),
    fullRange: params.get("range") === "full",
  };
}

export function writeHistoryState(query: URLSearchParams, state: HistoryUrlState): void {
  query.delete("pair");
  query.delete("xray");
  query.delete("kind");
  query.delete("range");
  if (state.pair !== null && state.pair !== "") query.set("pair", state.pair);
  if (state.xray === "off") query.set("xray", "off");
  if (state.kind !== "all") query.set("kind", state.kind);
  if (state.fullRange) query.set("range", "full");
}

function isDefaultOverlays(overlays: readonly SharesOverlayKey[]): boolean {
  return (
    overlays.length === DEFAULT_SHARES_OVERLAYS.length &&
    overlays.every((item, index) => item === DEFAULT_SHARES_OVERLAYS[index])
  );
}

export function parseSharesState(params: URLSearchParams): SharesUrlState {
  const days = parseOneOf(params.get("days"), SHARES_DAYS, "60");
  const parsedOverlays = parseTokenList(params.get("ov"), SHARES_OVERLAYS);
  return {
    days,
    overlays: parsedOverlays.length > 0 ? parsedOverlays : DEFAULT_SHARES_OVERLAYS,
  };
}

export function writeSharesState(query: URLSearchParams, state: SharesUrlState): void {
  query.delete("days");
  query.delete("ov");
  if (state.days !== "60") query.set("days", state.days);
  const canonical = SHARES_OVERLAYS.filter((item) => state.overlays.includes(item));
  if (canonical.length > 0 && !isDefaultOverlays(canonical)) {
    query.set("ov", canonical.join(","));
  }
}

export function parseOverlapPair(raw: string | null, basket: readonly string[]): OverlapPair | null {
  if (raw === null || raw === "") return null;
  const parts = raw.split(":");
  if (parts.length !== 2) return null;
  const rowCode = parts[0]!;
  const columnCode = parts[1]!;
  if (rowCode === "" || columnCode === "" || rowCode === columnCode) return null;
  if (!basket.includes(rowCode) || !basket.includes(columnCode)) return null;
  return { rowCode, columnCode };
}

export function parseOverlapState(params: URLSearchParams, basket: readonly string[]): OverlapUrlState {
  return {
    cmp: parseOverlapPair(params.get("cmp"), basket),
    view: params.get("view") === "butterfly" ? "butterfly" : "three",
  };
}

export function writeOverlapState(
  query: URLSearchParams,
  state: OverlapUrlState,
  basket: readonly string[],
): void {
  query.delete("cmp");
  query.delete("view");
  if (
    state.cmp !== null &&
    state.cmp.rowCode !== "" &&
    state.cmp.columnCode !== "" &&
    state.cmp.rowCode !== state.cmp.columnCode &&
    basket.includes(state.cmp.rowCode) &&
    basket.includes(state.cmp.columnCode)
  ) {
    query.set("cmp", `${state.cmp.rowCode}:${state.cmp.columnCode}`);
  }
  if (state.view !== "three") query.set("view", state.view);
}

export function parseReverseState(params: URLSearchParams): ReverseUrlState {
  return {
    stock: nonEmpty(params.get("stock")),
    hstyle: parseOneOf(params.get("hstyle"), STYLE_FILTERS, "all"),
  };
}

export function writeReverseState(query: URLSearchParams, state: ReverseUrlState): void {
  query.delete("stock");
  query.delete("hstyle");
  if (state.stock !== null && state.stock !== "") query.set("stock", state.stock);
  if (state.hstyle !== "all") query.set("hstyle", state.hstyle);
}
