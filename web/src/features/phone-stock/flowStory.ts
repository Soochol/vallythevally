import { subject } from "../../lib/josa";
import type { StockFlowModel } from "./flowModel";

const COUNT_WORD = ["없음", "하나", "둘", "셋", "넷", "다섯"] as const;
const wordOf = (count: number): string => COUNT_WORD[count] ?? String(count);

export function flowLeadOf({ availableCount, totalCount, buyCount, sellCount }: Pick<StockFlowModel, "availableCount" | "totalCount" | "buyCount" | "sellCount">): string {
  if (availableCount === 0) return "아직 들어온 수급 자료가 없습니다";
  const group = availableCount === totalCount ? wordOf(totalCount) : `자료가 있는 ${wordOf(availableCount)}`;
  if (buyCount === sellCount) return `${group} 가운데 사는 쪽과 파는 쪽이 같습니다`;
  return buyCount > sellCount
    ? `${group} 가운데 ${subject(wordOf(buyCount))} 사고 있습니다`
    : `${group} 가운데 ${subject(wordOf(sellCount))} 팔고 있습니다`;
}

const ridgeOf = (heights: readonly number[], sign: 1 | -1): string => {
  const crest = heights.map((height, index) => `L${index} ${(1 - sign * Math.max(0, sign * height)).toFixed(3)}`).join("");
  return `M0 1${crest}L${heights.length - 1} 1Z`;
};

export function flowRidgesOf(strip: readonly (number | null)[]): { readonly up: string; readonly down: string } {
  const heights = strip.map((value) => Math.max(-1, Math.min(1, value ?? 0)));
  return { up: ridgeOf(heights, 1), down: ridgeOf(heights, -1) };
}

export interface YearRangeStory {
  readonly percent: number;
  readonly lead: string;
}

export function yearRangeStoryOf(high: number | null, low: number | null, price: number | null): YearRangeStory | null {
  if (high === null || low === null || price === null || !Number.isFinite(price) || high <= low) return null;
  const percent = Math.max(0, Math.min(100, Math.round(((price - low) / (high - low)) * 100)));
  if (percent === 100) return { percent, lead: "52주 가격대의 맨 위에 있습니다" };
  if (percent === 0) return { percent, lead: "52주 가격대의 맨 아래에 있습니다" };
  return { percent, lead: percent >= 50 ? `52주 가격대의 위쪽 ${100 - percent}%에 있습니다` : `52주 가격대의 아래쪽 ${percent}%에 있습니다` };
}
