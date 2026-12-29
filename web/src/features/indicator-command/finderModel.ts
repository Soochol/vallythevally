import { initialColorsFor, KINDS, QUICK_MA_PERIODS, type IndicatorKind, type IndicatorSpec, type Placement, type SpecOf } from "../../chart/indicators/kinds";
import type { MaMethod } from "../../api/generated/MaMethod";
import type { IndicatorConfig } from "../../chart/settings";
import type { LibraryEntry } from "../../stores/customIndicators";
import { customConfigsOf, drawsNothing, isDrawable } from "../indicator-dialog/customConfig";
import { checkForm, draftStyle, nextColor, startDraft } from "../indicator-dialog/indicatorForm";
import { newCustomIndicator } from "../indicator-dialog/newCustomIndicator";
import type { MemoryKey } from "./memory";
import type { IndicatorCandidate } from "./parseInput";

export const MINE_CATEGORY = "내 지표";
export const FINDER_CATEGORIES = ["추세", "힘과 속도", "수급", "거래", "체결", "호가", "재무", MINE_CATEGORY] as const;
export type FinderCategory = (typeof FINDER_CATEGORIES)[number];

const CATEGORY_OF: Readonly<Record<IndicatorKind, FinderCategory>> = {
  ma: "추세",
  bollinger: "추세",
  ichimoku: "추세",
  anchoredVwap: "추세",
  rsi: "힘과 속도",
  macd: "힘과 속도",
  stochSlow: "힘과 속도",
  foreignFlow: "수급",
  institutionFlow: "수급",
  programFlow: "수급",
  foreignBrokerFlow: "수급",
  volume: "거래",
  tradedValue: "거래",
  volumeProfile: "거래",
  tickCvd: "체결",
  tapeVelocity: "체결",
  quoteTotals: "호가",
  quoteRatio: "호가",
  quoteDepth: "호가",
  freshWall: "호가",
  revenue: "재무",
  operating_income: "재무",
  owner_roe: "재무",
  investing_cash_flow: "재무",
  dps: "재무",
  debt_ratio: "재무",
  custom: MINE_CATEGORY,
};

export const categoryOf = (kind: IndicatorKind): FinderCategory => CATEGORY_OF[kind];

export const isSingleton = (kind: IndicatorKind): boolean =>
  !KINDS[kind].fields.some((field) => field.type === "int" || field.type === "float" || field.type === "optionalInt");

const LATER_MA_PERIODS = [10, 30, 200, 50, 100, 150, 15, 45] as const;

export function nextMaPeriod(indicators: readonly IndicatorConfig[]): number {
  const used = new Set(indicators.flatMap((item) => (item.spec.kind === "ma" ? [item.spec.period] : [])));
  const listed = [...QUICK_MA_PERIODS, ...LATER_MA_PERIODS].find((period) => !used.has(period));
  if (listed !== undefined) return listed;
  let period = 250;
  while (used.has(period)) period += 10;
  return period;
}

export function numbersOf(spec: IndicatorSpec): string[] {
  const values: Record<string, unknown> = { ...spec };
  return KINDS[spec.kind].fields.flatMap((field) => {
    const value = values[field.key];
    return (field.type === "int" || field.type === "float" || field.type === "optionalInt") && typeof value === "number" ? [String(value)] : [];
  });
}

export function candidateSpec(candidate: IndicatorCandidate, validator: unknown): IndicatorSpec | null {
  if (candidate.errors.length > 0) return null;
  const validate = typeof validator === "function" ? (validator as Parameters<typeof checkForm>[1]) : null;
  const check = checkForm(candidate.form, validate);
  if (!check.spec || check.errors.length > 0 || (validate && !check.ok)) return null;
  return check.spec;
}

export function draftedStyle(indicators: readonly IndicatorConfig[], spec: IndicatorSpec): { style: IndicatorConfig["style"]; placement: Placement } {
  const draft = startDraft(null, spec.kind);
  return { style: draftStyle(draft, initialColorsFor(spec, nextColor(indicators))), placement: draft.placement };
}

export type AddPlan =
  | { readonly type: "present"; readonly ids: readonly string[] }
  | { readonly type: "restore"; readonly forget: MemoryKey | null; readonly configs: readonly IndicatorConfig[] }
  | { readonly type: "add"; readonly spec: IndicatorSpec; readonly style: IndicatorConfig["style"]; readonly placement: Placement };

export type Remembered = (memory: MemoryKey) => readonly IndicatorConfig[];

const present = (configs: readonly IndicatorConfig[]): AddPlan => ({ type: "present", ids: configs.map((config) => config.id) });

export function planSpec(indicators: readonly IndicatorConfig[], spec: IndicatorSpec): AddPlan {
  if (spec.kind === "ma") {
    const same = indicators.filter((item) => item.spec.kind === "ma" && item.spec.period === spec.period && item.spec.method === spec.method);
    if (same.length > 0) return present(same);
  }
  return { type: "add", spec, ...draftedStyle(indicators, spec) };
}

export function planKind(indicators: readonly IndicatorConfig[], kind: Exclude<IndicatorKind, "custom">, maMethod: MaMethod, remembered: Remembered): AddPlan {
  const existing = indicators.filter((item) => item.spec.kind === kind);
  if (existing.length === 0) {
    const last = remembered(kind);
    if (last.length > 0) return { type: "restore", forget: kind, configs: last };
  } else if (isSingleton(kind)) return present(existing);
  if (kind !== "ma") return planSpec(indicators, KINDS[kind].defaults);
  const period = nextMaPeriod(indicators);
  const kept = remembered("ma").filter((item) => item.spec.kind === "ma" && item.spec.period === period).slice(0, 1);
  if (kept.length > 0) return { type: "restore", forget: null, configs: kept };
  const spec: SpecOf<"ma"> = { kind: "ma", method: maMethod, period };
  return planSpec(indicators, spec);
}

export function planCustom(indicators: readonly IndicatorConfig[], entry: LibraryEntry, remembered: Remembered): AddPlan | null {
  const existing = customConfigsOf({ indicators: [...indicators] }, entry.id);
  if (existing.length > 0) return present(existing);
  const memory = `custom:${entry.id}` as const;
  const last = remembered(memory);
  if (last.length > 0) return { type: "restore", forget: memory, configs: last };
  return isDrawable(entry) && !drawsNothing(entry) ? { type: "add", ...newCustomIndicator(entry, indicators) } : null;
}
