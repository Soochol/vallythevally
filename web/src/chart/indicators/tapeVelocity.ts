import type { FeedTrade } from "../../api/generated/FeedTrade";
import type { Period } from "../../api/generated/Period";
import type { TapeVelocityPoint } from "../../api/generated/TapeVelocityPoint";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { feedTradeSide } from "../../feed/tradeSide";
import { minutePeriodMinutes } from "../../lib/symbol";
import { formatMillionWonValue } from "./flowSeries";
import { bucketStartSec } from "./microSeries";

export type TapeVelocityMetric = "tps" | "turnover" | "buyRatio";

const dec1Fmt = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export interface LiveTapeBucket {
  readonly t: UnixSeconds;
  tickCount: number;
  turnoverMillionWon: number;
  buyTurnoverMillionWon: number;
  sellTurnoverMillionWon: number;
  strength: number | null;
}

export function applyLiveTradeToTape(
  buckets: Map<UnixSeconds, LiveTapeBucket>,
  points: Map<UnixSeconds, TapeVelocityPoint>,
  tick: FeedTrade,
  period: Period,
): TapeVelocityPoint | null {
  const bucketT = bucketStartSec(tick.t, period);
  const minutes = minutePeriodMinutes(period);
  if (bucketT === null || minutes === null || tick.price <= 0 || tick.qty === 0) return null;
  const periodSec = minutes * 60;
  let bucket = buckets.get(bucketT);
  if (!bucket) {
    const existing = points.get(bucketT);
    const seedTurnover = existing ? Math.max(0, existing.turnoverMillionWon) : 0;
    const seedBuyRatio = existing ? Math.min(100, Math.max(0, existing.buyRatioPct)) / 100 : 0.5;
    bucket = {
      t: bucketT,
      tickCount: existing ? Math.round(existing.tps * periodSec) : 0,
      turnoverMillionWon: seedTurnover,
      buyTurnoverMillionWon: seedTurnover * seedBuyRatio,
      sellTurnoverMillionWon: seedTurnover * (1 - seedBuyRatio),
      strength: existing?.strength ?? null,
    };
    buckets.set(bucketT, bucket);
  }
  const tickTurnoverMillionWon = (tick.price * Math.abs(tick.qty)) / 1_000_000;
  bucket.tickCount += 1;
  bucket.turnoverMillionWon += tickTurnoverMillionWon;
  const side = feedTradeSide(tick);
  const buyShare = side === "none" ? 0.5 : side === "buy" ? 1 : 0;
  bucket.buyTurnoverMillionWon += tickTurnoverMillionWon * buyShare;
  bucket.sellTurnoverMillionWon += tickTurnoverMillionWon * (1 - buyShare);
  if (tick.strength !== null && Number.isFinite(tick.strength)) {
    bucket.strength = tick.strength;
  }
  const totalTurnover = bucket.buyTurnoverMillionWon + bucket.sellTurnoverMillionWon;
  const buyRatioPct = totalTurnover > 0 ? (bucket.buyTurnoverMillionWon / totalTurnover) * 100 : 50;
  const next: TapeVelocityPoint = {
    t: bucketT,
    tps: bucket.tickCount / periodSec,
    turnoverMillionWon: bucket.turnoverMillionWon,
    buyRatioPct,
    strength: bucket.strength ?? undefined,
  };
  points.set(bucketT, next);
  return next;
}

export function tapeMetricValue(point: TapeVelocityPoint, metric: TapeVelocityMetric): number {
  switch (metric) {
    case "tps":
      return point.tps;
    case "turnover":
      return point.turnoverMillionWon;
    case "buyRatio":
      return point.buyRatioPct;
  }
}

export function tapeMetricLabel(metric: TapeVelocityMetric): string {
  switch (metric) {
    case "tps":
      return "체결속도";
    case "turnover":
      return "체결대금";
    case "buyRatio":
      return "매수우위";
  }
}

export function formatTapeMetric(value: number, metric: TapeVelocityMetric): string {
  if (!Number.isFinite(value)) return "—";
  switch (metric) {
    case "tps":
      return `${dec1Fmt.format(value)}/초`;
    case "turnover":
      return value < 0 ? "—" : formatMillionWonValue(value, false);
    case "buyRatio":
      return `${dec1Fmt.format(value)}%`;
  }
}

export function formatTapeStrength(strength: number | null | undefined): string {
  if (strength === null || strength === undefined || !Number.isFinite(strength)) return "—";
  return `${dec1Fmt.format(strength)}%`;
}
