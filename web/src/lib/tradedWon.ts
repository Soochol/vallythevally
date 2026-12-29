export interface TradedRange {
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume: number;
}

export const estimatedTradedWon = ({ high, low, close, volume }: TradedRange): number => ((high + low + close) / 3) * volume;
