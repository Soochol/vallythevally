import type { InvestorParty } from "../../api/generated/InvestorParty";
import { singlePartyOf } from "./flow";

const EDGE_PX = 24;
const GAP_PX = 8;
const DAY_PX = 52;
const CLOSE_EM = 4.7;
const RATE_EM = 4.1;
const AMOUNT_MIN_EM = 3.8;
const CLOSE_MIN_WIDTH = 440;
const SINGLE_PARTY_AMOUNTS = 3;
const ALL_PARTY_LINES = 3;
const INSTITUTION_LINES = [5, 4, 3] as const;

export interface FlowTableColumns {
  readonly close: boolean;
  readonly rate: boolean;
  readonly lineCount: number;
  readonly count: number;
  readonly amountPx: number;
  readonly template: string;
}

export function tableColumnsFor(party: InvestorParty, width: number, fontPx: number): FlowTableColumns {
  const closePx = Math.ceil(fontPx * CLOSE_EM);
  const ratePx = Math.ceil(fontPx * RATE_EM);
  const amountPxWith = (fixed: readonly number[], amounts: number) =>
    Math.floor((width - EDGE_PX - fixed.reduce((sum, px) => sum + px, 0) - GAP_PX * (fixed.length + amounts - 1)) / amounts);
  const fits = (fixed: readonly number[], amounts: number) => amountPxWith(fixed, amounts) >= fontPx * AMOUNT_MIN_EM;

  const single = singlePartyOf(party) !== null;
  const lineCount = party === "institution" ? (INSTITUTION_LINES.find((count) => fits([DAY_PX], count)) ?? 3) : single ? 1 : ALL_PARTY_LINES;
  const amounts = single ? SINGLE_PARTY_AMOUNTS : lineCount;
  const close = party !== "institution" && width >= CLOSE_MIN_WIDTH;
  const rate = close || fits([DAY_PX, ratePx], amounts);
  const fixed = [DAY_PX, ...(close ? [closePx] : []), ...(rate ? [ratePx] : [])];
  return {
    close,
    rate,
    lineCount,
    count: fixed.length + amounts,
    amountPx: amountPxWith(fixed, amounts),
    template: `${fixed.map((px) => `${px}px`).join(" ")} repeat(${amounts}, minmax(0, 1fr))`,
  };
}
