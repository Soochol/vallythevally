import type { InvestorDay } from "../../api/generated/InvestorDay";
import type { InvestorPreset } from "../../api/generated/InvestorPreset";
import type { InvestorUnit } from "../../api/generated/InvestorUnit";
import type { InvestorViewUnit } from "../../api/generated/InvestorViewUnit";
import { withSign } from "../market-window/format";

export type InvestorFieldKey =
  | "individual"
  | "foreign"
  | "institution"
  | "financialInvestment"
  | "investmentTrust"
  | "pensionFund"
  | "privateFund"
  | "insurance"
  | "bank"
  | "otherFinancial"
  | "government"
  | "otherCorporation"
  | "domesticForeign";

export type InvestorColumnKey = "day" | "closeWon" | "changeRateBp" | InvestorFieldKey;

export type ResolvedPreset = "summary-narrow" | "summary" | "major" | "all";

export type ColumnTier = "meta" | "summary" | "major" | "extra";

export interface InvestorColumnDef {
  readonly key: InvestorColumnKey;
  readonly label: string;
  readonly tier: ColumnTier;
  readonly kind: "date" | "price" | "rate" | "investor";
  readonly investorKey?: InvestorFieldKey;
  readonly hideWhenNarrow?: boolean;
  readonly groupStart?: boolean;
}

export const CELL_PAD_X = 10;
const NARROW_CELL_PAD_X = 8;
const NARROW_SUMMARY_TRIM = 6;
const EDGE_EXTRA_PX = 7;
export const DATE_CONTENT_WIDTH = 44;
export const CLOSE_CONTENT_WIDTH = 52;
export const RATE_CONTENT_WIDTH = 48;
export const DETAIL_CONTENT_WIDTH = 48;

export const SUMMARY_CONTENT_WIDTH: Readonly<Record<InvestorViewUnit, number>> = {
  eok: 56,
  million: 64,
  shares: 76,
};

export const ALL_INVESTOR_COLUMNS: readonly InvestorColumnDef[] = [
  { key: "day", label: "일자", tier: "meta", kind: "date" },
  { key: "closeWon", label: "종가", tier: "meta", kind: "price", hideWhenNarrow: true },
  { key: "changeRateBp", label: "등락률", tier: "meta", kind: "rate" },
  { key: "individual", label: "개인", tier: "summary", kind: "investor", investorKey: "individual", groupStart: true },
  { key: "foreign", label: "외국인", tier: "summary", kind: "investor", investorKey: "foreign" },
  { key: "institution", label: "기관계", tier: "summary", kind: "investor", investorKey: "institution" },
  { key: "financialInvestment", label: "금융투자", tier: "major", kind: "investor", investorKey: "financialInvestment", groupStart: true },
  { key: "investmentTrust", label: "투신", tier: "major", kind: "investor", investorKey: "investmentTrust" },
  { key: "pensionFund", label: "연기금등", tier: "major", kind: "investor", investorKey: "pensionFund" },
  { key: "privateFund", label: "사모펀드", tier: "major", kind: "investor", investorKey: "privateFund" },
  { key: "insurance", label: "보험", tier: "extra", kind: "investor", investorKey: "insurance", groupStart: true },
  { key: "bank", label: "은행", tier: "extra", kind: "investor", investorKey: "bank" },
  { key: "otherFinancial", label: "기타금융", tier: "extra", kind: "investor", investorKey: "otherFinancial" },
  { key: "government", label: "국가", tier: "extra", kind: "investor", investorKey: "government" },
  { key: "otherCorporation", label: "기타법인", tier: "extra", kind: "investor", investorKey: "otherCorporation" },
  { key: "domesticForeign", label: "내외국인", tier: "extra", kind: "investor", investorKey: "domesticForeign" },
];

export function apiUnitOf(unit: InvestorViewUnit): InvestorUnit {
  return unit === "shares" ? "shares" : "amount";
}

export function columnWidth(col: InvestorColumnDef, unit: InvestorViewUnit, narrow = false): number {
  const padX = narrow ? NARROW_CELL_PAD_X : CELL_PAD_X;
  if (col.key === "day") return DATE_CONTENT_WIDTH + padX;
  if (col.key === "closeWon") return CLOSE_CONTENT_WIDTH + padX;
  if (col.key === "changeRateBp") return RATE_CONTENT_WIDTH + padX;
  if (col.tier === "summary") return SUMMARY_CONTENT_WIDTH[unit] - (narrow ? NARROW_SUMMARY_TRIM : 0) + padX;
  return DETAIL_CONTENT_WIDTH + padX;
}

export function columnsForPreset(preset: ResolvedPreset): readonly InvestorColumnDef[] {
  switch (preset) {
    case "summary-narrow":
      return ALL_INVESTOR_COLUMNS.filter((c) => (c.tier === "meta" || c.tier === "summary") && !c.hideWhenNarrow);
    case "summary":
      return ALL_INVESTOR_COLUMNS.filter((c) => c.tier === "meta" || c.tier === "summary");
    case "major":
      return ALL_INVESTOR_COLUMNS.filter((c) => c.tier !== "extra");
    case "all":
      return ALL_INVESTOR_COLUMNS;
  }
}

export function presetMinWidth(preset: ResolvedPreset, unit: InvestorViewUnit): number {
  return columnsForPreset(preset).reduce((sum, col) => sum + columnWidth(col, unit, preset === "summary-narrow"), 2 * EDGE_EXTRA_PX);
}

export function resolvePreset(
  preset: InvestorPreset,
  availableWidth: number,
  unit: InvestorViewUnit,
): ResolvedPreset {
  if (preset !== "auto") return preset;
  if (availableWidth >= presetMinWidth("all", unit)) return "all";
  if (availableWidth >= presetMinWidth("major", unit)) return "major";
  if (availableWidth >= presetMinWidth("summary", unit)) return "summary";
  return "summary-narrow";
}

export function gridTemplateFor(columns: readonly InvestorColumnDef[], unit: InvestorViewUnit, narrow = false): string {
  return columns
    .map((col, index) => {
      const minPx = columnWidth(col, unit, narrow) + (index === 0 || index === columns.length - 1 ? EDGE_EXTRA_PX : 0);
      return col.key === "day" ? `${minPx}px` : `minmax(${minPx}px, 1fr)`;
    })
    .join(" ");
}

const wholeNumber = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function formatInvestorValue(rawValue: number, unit: InvestorViewUnit): string {
  if (rawValue === 0) return "0";
  if (unit === "eok") {
    const absEok = Math.abs(rawValue) / 100;
    const roundedTenths = Math.round(absEok * 10) / 10;
    const formatted = roundedTenths < 10 ? oneDecimal.format(roundedTenths) : wholeNumber.format(Math.round(absEok));
    return withSign(rawValue, formatted);
  }
  return withSign(rawValue, wholeNumber.format(Math.abs(rawValue)));
}

export function formatDayShort(day: string): string {
  return day.length >= 10 ? `${day.slice(5, 7)}/${day.slice(8, 10)}` : day;
}

export function formatCloseWon(closeWon: number): string {
  return closeWon > 0 ? wholeNumber.format(closeWon) : "—";
}

export function formatChangeRateBp(changeRateBp: number, closeWon: number): string {
  if (closeWon === 0 && changeRateBp === 0) return "—";
  if (changeRateBp === 0) return "0.00%";
  const pct = (Math.abs(changeRateBp) / 100).toFixed(2);
  return `${withSign(changeRateBp, pct)}%`;
}

export function investorFieldValue(row: InvestorDay, key: InvestorFieldKey): number {
  return row[key];
}

export function valueTone(value: number): "up" | "down" | "flat" {
  return value > 0 ? "up" : value < 0 ? "down" : "flat";
}

export const UNIT_SUFFIX: Readonly<Record<InvestorViewUnit, string>> = {
  eok: "억",
  million: "백만",
  shares: "주",
};
