import type { Period } from "../../api/generated/Period";
import type { FinancialMetric } from "../../api/generated/FinancialMetric";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { kstDay } from "../../lib/kst";
import { isCustom } from "./custom";
import type { IndicatorSpec } from "./kinds";

const PROGRAM = ["program_net", "program_day", "program_qty", "program_qty_day", "program_share"] as const;
const INVESTOR = ["foreign_net", "institution_net"] as const;
const FOREIGN_BROKER = ["foreign_broker_net", "foreign_broker_day"] as const;
const TIER_DAY = ["whale_day", "large_day", "mid_day", "retail_day"] as const;
const TIER = [...TIER_DAY, "whale_net"] as const;
const INDEX = ["kospi", "kosdaq"] as const;
const VI = ["vi_count"] as const;
const SESSION = ["session"] as const;
const TAPE = ["trade_speed", "trade_amount", "buy_ratio", "trade_strength"] as const;
const QUOTE = ["ask_total", "bid_total", "ask_total_won", "bid_total_won"] as const;
const FINANCIAL = ["revenue", "operating_income", "owner_roe", "investing_cash_flow", "dps", "debt_ratio"] as const satisfies readonly FinancialMetric[];

export type ProgramMaterial = (typeof PROGRAM)[number];
export type InvestorMaterial = (typeof INVESTOR)[number];
export type ForeignBrokerMaterial = (typeof FOREIGN_BROKER)[number];
export type TierMaterial = (typeof TIER_DAY)[number];
export type FeedMaterial = (typeof INDEX)[number] | (typeof VI)[number] | (typeof SESSION)[number];
export type TapeMaterial = (typeof TAPE)[number];
export type QuoteMaterial = (typeof QUOTE)[number];
export type FinancialMaterial = (typeof FINANCIAL)[number];

export const MATERIAL_FAMILIES = {
  program: PROGRAM,
  investor: INVESTOR,
  foreignBroker: FOREIGN_BROKER,
  tier: TIER,
  tape: TAPE,
  quote: QUOTE,
  financial: FINANCIAL,
  index: INDEX,
  vi: VI,
  session: SESSION,
} as const;

export type MaterialFamily = keyof typeof MATERIAL_FAMILIES;
export type ChartMaterial = (typeof MATERIAL_FAMILIES)[MaterialFamily][number];
export type MaterialColumns = Partial<Record<ChartMaterial, Float64Array>>;
export type MaterialValues = Partial<Record<ChartMaterial, number>>;

const FAMILY_OF: ReadonlyMap<string, MaterialFamily> = new Map(
  (Object.keys(MATERIAL_FAMILIES) as MaterialFamily[]).flatMap((family) => MATERIAL_FAMILIES[family].map((name) => [name, family] as const)),
);

const isChartMaterial = (name: string): name is ChartMaterial => FAMILY_OF.has(name);

export const familyOf = (name: ChartMaterial): MaterialFamily => FAMILY_OF.get(name)!;

export const materialsIn = (series: readonly string[]): ChartMaterial[] => series.filter(isChartMaterial);

export const INDEX_SYMBOLS = [["kospi", "IDX:001"], ["kosdaq", "IDX:101"]] as const satisfies readonly (readonly [(typeof INDEX)[number], SymbolCode])[];

export const materialsOf = (spec: IndicatorSpec): ChartMaterial[] => (isCustom(spec) && spec.definition ? materialsIn(spec.definition.series) : []);

export const readCodes = (spec: IndicatorSpec): string[] => (isCustom(spec) && spec.definition ? [...spec.definition.frames, ...spec.definition.symbols] : []);

export const usesFamily = (spec: IndicatorSpec, family: MaterialFamily): boolean => materialsOf(spec).some((name) => FAMILY_OF.get(name) === family);

export const usesProgramShare = (spec: IndicatorSpec): boolean => materialsOf(spec).includes("program_share");

export const materialsUsedBy = (configs: readonly { readonly visible: boolean; readonly spec: IndicatorSpec }[]): ChartMaterial[] =>
  [...new Set(configs.flatMap((config) => (config.visible ? materialsOf(config.spec) : [])))];

export const isFeedMaterial = (name: ChartMaterial): name is FeedMaterial => ["index", "vi", "session"].includes(familyOf(name));

export const readsFeeds = ({ visible, spec }: { readonly visible: boolean; readonly spec: IndicatorSpec }): boolean =>
  visible && (readCodes(spec).length > 0 || materialsOf(spec).some(isFeedMaterial));

export function netOfDayTotals(totals: ReadonlyMap<UnixSeconds, number>): Map<UnixSeconds, number> {
  let day = Number.NaN;
  let last = 0;
  return new Map([...totals].sort(([a], [b]) => a - b).map(([t, total]) => {
    if (kstDay(t) !== day) {
      day = kstDay(t);
      last = 0;
    }
    const net = total - last;
    last = total;
    return [t, net];
  }));
}

export const readsFinancials = (period: Period): boolean => period === "Q" || period === "Y";
