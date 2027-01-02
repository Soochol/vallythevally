import type { StockBusiness } from "../../api/generated/StockBusiness";
import type { StockBusinessBasis } from "../../api/generated/StockBusinessBasis";
import type { StockBusinessPart } from "../../api/generated/StockBusinessPart";
import { formatSignedWon } from "../symbol-card/symbolCardModel";

const PERIODS: Readonly<Record<number, string>> = { 1: " 1분기", 2: " 상반기", 3: " 1~3분기", 4: "" };
const BASIS_NAMES: Readonly<Record<StockBusinessBasis, string>> = { segment: "사업별", product: "제품별", region: "고객이 있는 지역별" };
const LEAST_CHANGE = 0.5;

export const shareText = (share: number): string => (share < 0.01 ? "1% 미만" : `${Math.round(share * 100)}%`);

function changeText({ amount, before }: StockBusinessPart): string | null {
  if (amount === null || before === null || before <= 0) return null;
  const percent = (amount / before - 1) * 100;
  if (Math.abs(percent) < LEAST_CHANGE) return "1년 전과 비슷함";
  return `1년 전보다 ${Math.round(Math.abs(percent))}% ${percent > 0 ? "늘어남" : "줄어듦"}`;
}

const filled = (texts: readonly (string | null)[]): readonly string[] => texts.filter((text) => text !== null && text !== "") as string[];

export const partNotes = (part: StockBusinessPart): readonly string[] =>
  filled([part.about, filled([part.amount === null ? null : formatSignedWon(part.amount), changeText(part)]).join(", ")]);

export function mixNote({ year, quarter, basis, overlaps }: StockBusiness): string {
  const named = `${year}년${PERIODS[quarter] ?? ""} 매출${basis === null ? "" : `, ${BASIS_NAMES[basis]}`}`;
  return overlaps ? `${named}. 사업끼리 사고판 금액이 들어 있어 비율은 어림값입니다` : named;
}
