import { isIndicatorColor, isTradeBar, type IndicatorColor, type IndicatorKind, type IndicatorSpec, isFinancial, isFinancialBar } from "./kinds";
import type { Point } from "./protocol";

export const SIGN_BASES = ["price", "change", "single"] as const;
export type SignBasis = (typeof SIGN_BASES)[number];
export type SignSide = "up" | "down";
export type CandleColors = Readonly<Partial<Record<SignSide, IndicatorColor>>>;

export interface SignLook extends CandleColors {
  readonly basis?: Exclude<SignBasis, "price">;
}

export interface SignRow {
  readonly side: SignSide;
  readonly label: string;
}

const rows = (up: string, down: string): readonly SignRow[] => [{ side: "up", label: up }, { side: "down", label: down }];

const TRADE_BAR_ROWS: Record<SignBasis, readonly SignRow[]> = {
  price: rows("오른 봉", "내린 봉"),
  change: rows("늘어난 봉", "줄어든 봉"),
  single: [{ side: "up", label: "막대" }],
};
const NET_ROWS = rows("순매수", "순매도");
const FINANCIAL_ROWS = rows("0 이상", "0 미만");

export function signRowsOf(spec: IndicatorSpec, basis: SignBasis = "price"): readonly SignRow[] {
  if (isFinancial(spec)) return isFinancialBar(spec.kind) ? FINANCIAL_ROWS : [];
  switch (spec.kind) {
    case "volume":
    case "tradedValue":
      return TRADE_BAR_ROWS[basis];
    case "macd":
      return rows("히스토그램 0보다 위", "히스토그램 0보다 아래");
    case "tapeVelocity":
      return rows("매수 우위", "매도 우위");
    case "programFlow":
    case "foreignFlow":
    case "institutionFlow":
    case "foreignBrokerFlow":
      return NET_ROWS;
    case "quoteTotals":
      if (spec.view !== "split") return [{ side: "down", label: "매도 많음" }, { side: "up", label: "매수 많음" }];
      return [
        ...(spec.showAsk ? [{ side: "down", label: "매도" } as const] : []),
        ...(spec.showBid ? [{ side: "up", label: "매수" } as const] : []),
      ];
    case "volumeProfile":
      return spec.showDelta ? rows("매수", "매도") : [];
    default:
      return [];
  }
}

export const signStartOf = (kind: IndicatorKind, side: SignSide, candle: CandleColors | undefined): IndicatorColor =>
  (isTradeBar(kind) ? candle?.[side] : undefined) ?? side;

export type SignPatch = { readonly [K in keyof SignLook]?: SignLook[K] | undefined };

export function withSign(look: SignLook | undefined, patch: SignPatch): SignLook | undefined {
  const next: SignLook = Object.fromEntries(Object.entries({ ...look, ...patch }).filter(([, value]) => value !== undefined));
  return Object.keys(next).length === 0 ? undefined : next;
}

export const sameSign = (a: SignLook | undefined, b: SignLook | undefined): boolean =>
  a === b || (a?.up === b?.up && a?.down === b?.down && a?.basis === b?.basis);

export function readCandleColors(raw: unknown): CandleColors | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { up, down } = raw as Record<string, unknown>;
  return withSign(undefined, { up: isIndicatorColor(up) ? up : undefined, down: isIndicatorColor(down) ? down : undefined });
}

export function readSign(kind: IndicatorKind, raw: unknown): SignLook | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { basis } = raw as Record<string, unknown>;
  const kept = isTradeBar(kind) && (basis === "change" || basis === "single") ? basis : undefined;
  return withSign(readCandleColors(raw), { basis: kept });
}

export function tradeBarRises(look: SignLook | undefined, point: Point, before: Point | undefined): boolean {
  switch (look?.basis) {
    case "single":
      return true;
    case "change":
      return before === undefined || point.v >= before.v;
    default:
      return point.up !== false;
  }
}

export const pointBefore = (points: readonly Point[], t: Point["t"]): Point | undefined => points.findLast((point) => point.t < t);
