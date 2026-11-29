import type { Market } from "../../api/generated/Market";
import type { MarketOverviewPeriod } from "../../api/generated/MarketOverviewPeriod";
import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";

export const SCOPES = [
  { id: "all", label: "전체" },
  { id: "kospi", label: "코스피" },
  { id: "kosdaq", label: "코스닥" },
] as const satisfies readonly { id: MarketOverviewScope; label: string }[];

export const PERIODS = ["5", "20", "60"] as const satisfies readonly MarketOverviewPeriod[];

export const STOCK_TAB_IDS = ["value", "gainers", "losers", "foreign", "institution", "vi"] as const;
export type StockTab = (typeof STOCK_TAB_IDS)[number];

export const RRG_MODE_IDS = ["themes", "sectors"] as const;
export type RrgMode = (typeof RRG_MODE_IDS)[number];

const DEFAULT_SCOPE: MarketOverviewScope = "all";
const DEFAULT_PERIOD: MarketOverviewPeriod = "20";
const DEFAULT_TAB: StockTab = "value";
const DEFAULT_RRG: RrgMode = "themes";

export function scopeOf(scopeParam: string | null, legacyMarketParam: string | null): MarketOverviewScope {
  if (scopeParam === "all" || scopeParam === "kospi" || scopeParam === "kosdaq") return scopeParam;
  if (legacyMarketParam === "kospi" || legacyMarketParam === "kosdaq") return legacyMarketParam;
  return DEFAULT_SCOPE;
}

export const periodOf = (value: string | null): MarketOverviewPeriod => (value === "5" || value === "60" ? value : DEFAULT_PERIOD);

export const activeMarketOf = (scope: MarketOverviewScope): Market => (scope === "kosdaq" ? "kosdaq" : "kospi");

export function stockTabOf(value: string | null): StockTab {
  if (value !== null && (STOCK_TAB_IDS as readonly string[]).includes(value)) return value as StockTab;
  return DEFAULT_TAB;
}

export function rrgModeOf(value: string | null): RrgMode {
  if (value === "themes" || value === "sectors") return value;
  return DEFAULT_RRG;
}

export function sectorCodeOf(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export interface MarketUrlState {
  readonly scope: MarketOverviewScope;
  readonly period: MarketOverviewPeriod;
  readonly tab: StockTab;
  readonly sector: string | null;
  readonly rrg: RrgMode;
}

export interface MarketUrlPatch {
  scope?: MarketOverviewScope;
  period?: MarketOverviewPeriod;
  tab?: StockTab;
  sector?: string | null;
  rrg?: RrgMode;
}

export function parseMarketUrlState(params: URLSearchParams): MarketUrlState {
  return {
    scope: scopeOf(params.get("scope"), params.get("market")),
    period: periodOf(params.get("period")),
    tab: stockTabOf(params.get("tab")),
    sector: sectorCodeOf(params.get("sector")),
    rrg: rrgModeOf(params.get("rrg")),
  };
}

export function applyMarketUrlPatch(currentParams: URLSearchParams, patch: MarketUrlPatch): URLSearchParams {
  const current = parseMarketUrlState(currentParams);
  const nextScope = patch.scope ?? current.scope;
  const marketChanged = activeMarketOf(nextScope) !== activeMarketOf(current.scope);
  const nextSector =
    patch.sector !== undefined
      ? sectorCodeOf(patch.sector)
      : marketChanged
        ? null
        : current.sector;
  const nextPeriod = patch.period ?? current.period;
  const nextTab = patch.tab ?? current.tab;
  const nextRrg = patch.rrg ?? current.rrg;

  const query = new URLSearchParams(currentParams);
  query.delete("market");
  query.set("scope", nextScope);
  query.set("period", nextPeriod);

  if (nextTab === DEFAULT_TAB) query.delete("tab");
  else query.set("tab", nextTab);

  if (nextSector === null) query.delete("sector");
  else query.set("sector", nextSector);

  if (nextRrg === DEFAULT_RRG) query.delete("rrg");
  else query.set("rrg", nextRrg);

  return query;
}
