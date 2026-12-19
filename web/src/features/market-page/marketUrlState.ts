import type { Market } from "../../api/generated/Market";
import { canUseUnit, defaultUnitOf, FLOW_PERIODS, FLOW_UNITS, type FlowPeriod, type FlowUnit } from "./flowPeriod";
import { viewOf, type MarketView } from "./marketSections";

export const MARKETS = ["kospi", "kosdaq"] as const satisfies readonly Market[];

export const RRG_MODE_IDS = ["themes", "sectors"] as const;
export type RrgMode = (typeof RRG_MODE_IDS)[number];

const DEFAULT_PERIOD: FlowPeriod = "today";
const DEFAULT_RRG: RrgMode = "themes";

export function initialMarketOf(scopeParam: string | null, legacyMarketParam: string | null): Market {
  return scopeParam === "kosdaq" || (scopeParam === null && legacyMarketParam === "kosdaq") ? "kosdaq" : "kospi";
}

export const periodOf = (value: string | null): FlowPeriod => FLOW_PERIODS.find((period) => period === value) ?? DEFAULT_PERIOD;

export const unitOf = (value: string | null, period: FlowPeriod): FlowUnit => FLOW_UNITS.find((unit) => unit === value && canUseUnit(period, unit)) ?? defaultUnitOf(period);

export function rrgModeOf(value: string | null): RrgMode {
  if (value === "themes" || value === "sectors") return value;
  return DEFAULT_RRG;
}

export interface MarketUrlState {
  readonly view: MarketView | null;
  readonly initialMarket: Market;
  readonly period: FlowPeriod;
  readonly unit: FlowUnit;
  readonly rrg: RrgMode;
}

export interface MarketUrlPatch {
  view?: MarketView | null;
  period?: FlowPeriod;
  unit?: FlowUnit;
  rrg?: RrgMode;
}

export function parseMarketUrlState(params: URLSearchParams): MarketUrlState {
  const period = periodOf(params.get("period"));
  return {
    view: viewOf(params.get("view")),
    initialMarket: initialMarketOf(params.get("scope"), params.get("market")),
    period,
    unit: unitOf(params.get("unit"), period),
    rrg: rrgModeOf(params.get("rrg")),
  };
}

export function applyMarketUrlPatch(currentParams: URLSearchParams, patch: MarketUrlPatch): URLSearchParams {
  const current = parseMarketUrlState(currentParams);
  const nextPeriod = patch.period ?? current.period;
  const nextUnit = unitOf(patch.unit ?? current.unit, nextPeriod);
  const nextRrg = patch.rrg ?? current.rrg;
  const nextView = patch.view === undefined ? current.view : patch.view;

  const query = new URLSearchParams(currentParams);
  query.delete("market");
  query.delete("tab");
  query.delete("sector");

  if (nextView === null) query.delete("view");
  else query.set("view", nextView);

  if (nextPeriod === DEFAULT_PERIOD) query.delete("period");
  else query.set("period", nextPeriod);

  if (nextUnit === defaultUnitOf(nextPeriod)) query.delete("unit");
  else query.set("unit", nextUnit);

  if (nextRrg === DEFAULT_RRG) query.delete("rrg");
  else query.set("rrg", nextRrg);

  return query;
}
