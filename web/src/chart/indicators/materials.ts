import type { Period } from "../../api/generated/Period";
import type { FinancialMetric } from "../../api/generated/FinancialMetric";
import { isCustom } from "./custom";
import type { IndicatorSpec } from "./kinds";

const PROGRAM = ["program_net", "program_day", "program_qty", "program_qty_day", "program_share"] as const;
const INVESTOR = ["foreign_net", "institution_net"] as const;
const FOREIGN_BROKER = ["foreign_broker_net", "foreign_broker_day"] as const;
const TIER = ["whale_day", "large_day", "mid_day", "retail_day"] as const;
const TAPE = ["trade_speed", "trade_amount", "buy_ratio", "trade_strength"] as const;
const QUOTE = ["ask_total", "bid_total", "ask_total_won", "bid_total_won"] as const;
const FINANCIAL = ["revenue", "operating_income", "owner_roe", "investing_cash_flow", "dps", "debt_ratio"] as const satisfies readonly FinancialMetric[];

export type ProgramMaterial = (typeof PROGRAM)[number];
export type InvestorMaterial = (typeof INVESTOR)[number];
export type ForeignBrokerMaterial = (typeof FOREIGN_BROKER)[number];
export type TierMaterial = (typeof TIER)[number];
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

export const materialsOf = (spec: IndicatorSpec): ChartMaterial[] => (isCustom(spec) && spec.definition ? materialsIn(spec.definition.series) : []);

export const usesFamily = (spec: IndicatorSpec, family: MaterialFamily): boolean => materialsOf(spec).some((name) => FAMILY_OF.get(name) === family);

export const usesProgramShare = (spec: IndicatorSpec): boolean => materialsOf(spec).includes("program_share");

export const materialsUsedBy = (configs: readonly { readonly visible: boolean; readonly spec: IndicatorSpec }[]): ChartMaterial[] =>
  [...new Set(configs.flatMap((config) => (config.visible ? materialsOf(config.spec) : [])))];

export const readsFinancials = (period: Period): boolean => period === "Q" || period === "Y";
