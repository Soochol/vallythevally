import { BOOK_RATE_SHOWN_FROM, isLadderKind, LADDER_RATE_WIDTH, type LadderKind, WINDOW_BORDER_X, type WindowKind } from "./kinds";
import { WINDOW_WIDTH_STEPS } from "./windowSteps";

const RATE_SHOWN_FROM: Readonly<Record<LadderKind, number>> = { book: BOOK_RATE_SHOWN_FROM + WINDOW_BORDER_X, order: WINDOW_WIDTH_STEPS.W2 + WINDOW_BORDER_X };

export function rateWidthChange(kinds: readonly WindowKind[], width: number, show: boolean): number {
  const ladders = kinds.filter(isLadderKind);
  if (ladders.length === 0) return 0;
  const change = show ? LADDER_RATE_WIDTH : -LADDER_RATE_WIDTH;
  const shownFrom = Math.min(...ladders.map((kind) => RATE_SHOWN_FROM[kind]));
  const rateShownAfter = show ? width + change >= shownFrom : width >= shownFrom;
  return rateShownAfter ? change : 0;
}
