import type { Market } from "../../api/generated/Market";
import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";
import { canUseUnit, defaultUnitOf, FLOW_PERIODS, FLOW_UNITS, type FlowPeriod, type FlowUnit } from "./flowPeriod";
import { DEFAULT_SECTION, sectionOf, type MarketSectionId } from "./marketSections";

export const SCOPES = [
  { id: "all", label: "전체" },
  { id: "kospi", label: "코스피" },
  { id: "kosdaq", label: "코스닥" },
] as const satisfies readonly { id: MarketOverviewScope; label: string }[];

export const RRG_MODE_IDS = ["themes", "sectors"] as const;
export type RrgMode = (typeof RRG_MODE_IDS)[number];

const DEFAULT_SCOPE: MarketOverviewScope = "all";
const DEFAULT_PERIOD: FlowPeriod = "today";
const DEFAULT_RRG: RrgMode = "themes";

export function scopeOf(scopeParam: string | null, legacyMarketParam: string | null): MarketOverviewScope {
  if (scopeParam === "all" || scopeParam === "kospi" || scopeParam === "kosdaq") return scopeParam;
  if (legacyMarketParam === "kospi" || legacyMarketParam === "kosdaq") return legacyMarketParam;
  return DEFAULT_SCOPE;
}

export const periodOf = (value: string | null): FlowPeriod => FLOW_PERIODS.find((period) => period === value) ?? DEFAULT_PERIOD;

export const unitOf = (value: string | null, period: FlowPeriod): FlowUnit => FLOW_UNITS.find((unit) => unit === value && canUseUnit(period, unit)) ?? defaultUnitOf(period);

const MARKETS_OF_SCOPE: Record<MarketOverviewScope, readonly [Market, ...Market[]]> = { all: ["kospi", "kosdaq"], kospi: ["kospi"], kosdaq: ["kosdaq"] };

export const marketsOf = (scope: MarketOverviewScope): readonly [Market, ...Market[]] => MARKETS_OF_SCOPE[scope];

const shareMarket = (left: MarketOverviewScope, right: MarketOverviewScope): boolean => marketsOf(left).some((market) => marketsOf(right).includes(market));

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
  readonly view: MarketSectionId;
  readonly scope: MarketOverviewScope;
  readonly period: FlowPeriod;
  readonly unit: FlowUnit;
  readonly sector: string | null;
  readonly rrg: RrgMode;
}

export interface MarketUrlPatch {
  view?: MarketSectionId;
  scope?: MarketOverviewScope;
  period?: FlowPeriod;
  unit?: FlowUnit;
  sector?: string | null;
  rrg?: RrgMode;
}

export function parseMarketUrlState(params: URLSearchParams): MarketUrlState {
  const period = periodOf(params.get("period"));
  return {
    view: sectionOf(params.get("view")),
    scope: scopeOf(params.get("scope"), params.get("market")),
    period,
    unit: unitOf(params.get("unit"), period),
    sector: sectorCodeOf(params.get("sector")),
    rrg: rrgModeOf(params.get("rrg")),
  };
}

export function applyMarketUrlPatch(currentParams: URLSearchParams, patch: MarketUrlPatch): URLSearchParams {
  const current = parseMarketUrlState(currentParams);
  const nextScope = patch.scope ?? current.scope;
  const nextSector =
    patch.sector !== undefined
      ? sectorCodeOf(patch.sector)
      : shareMarket(current.scope, nextScope)
        ? current.sector
        : null;
  const nextPeriod = patch.period ?? current.period;
  const nextUnit = unitOf(patch.unit ?? current.unit, nextPeriod);
  const nextRrg = patch.rrg ?? current.rrg;
  const nextView = patch.view ?? current.view;

  const query = new URLSearchParams(currentParams);
  query.delete("market");
  query.delete("tab");
  query.set("scope", nextScope);

  if (nextView === DEFAULT_SECTION) query.delete("view");
  else query.set("view", nextView);

  if (nextPeriod === DEFAULT_PERIOD) query.delete("period");
  else query.set("period", nextPeriod);

  if (nextUnit === defaultUnitOf(nextPeriod)) query.delete("unit");
  else query.set("unit", nextUnit);

  if (nextSector === null) query.delete("sector");
  else query.set("sector", nextSector);

  if (nextRrg === DEFAULT_RRG) query.delete("rrg");
  else query.set("rrg", nextRrg);

  return query;
}
