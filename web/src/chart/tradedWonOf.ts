import type { Bar } from "../api/generated/Bar";
import { estimatedTradedWon } from "../lib/tradedWon";

export const tradedWonOf = (bar: Bar, isIndex: boolean): number =>
  bar.a ?? (isIndex ? Number.NaN : estimatedTradedWon({ high: bar.h, low: bar.l, close: bar.c, volume: bar.v }));
