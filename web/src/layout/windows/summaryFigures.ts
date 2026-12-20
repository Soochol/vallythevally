export type TradesFigure = "strength" | "cumulative";
export type ProgramNetUnit = "qty" | "amount";

export const isTradesFigure = (value: unknown): value is TradesFigure => value === "strength" || value === "cumulative";

export const isProgramNetUnit = (value: unknown): value is ProgramNetUnit => value === "qty" || value === "amount";
