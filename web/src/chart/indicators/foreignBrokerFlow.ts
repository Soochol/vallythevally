import type { Bar } from "../../api/generated/Bar";
import type { FeedBrokers } from "../../api/generated/FeedBrokers";
import type { ForeignBrokerSeriesPoint } from "../../api/generated/ForeignBrokerSeriesPoint";
import type { Period } from "../../api/generated/Period";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { kstDay } from "../../lib/kst";
import type { ForeignBrokerFlowSpec } from "./kinds";
import { bucketStartSec } from "./microFamily";
import type { Point } from "./protocol";

export type ForeignBrokerSource = "auto" | "fid261" | "top5";

const FOREIGN_BROKER_KEYWORDS = [
  "모건",
  "모간",
  "JP모간",
  "제이피모간",
  "골드만",
  "메릴",
  "UBS",
  "유비에스",
  "씨티",
  "CLSA",
  "HSBC",
  "노무라",
  "맥쿼리",
  "다이와",
  "도이치",
  "BNP",
  "SG",
  "소시에테",
  "제프리스",
  "바클레이",
  "크레디트",
  "CS",
  "홍콩상하이",
  "미즈호",
  "스탠다드",
  "CIMB",
];

export function isForeignBrokerName(name: string): boolean {
  const normalized = name.replace(/[\s.]+/g, "").toUpperCase();
  return FOREIGN_BROKER_KEYWORDS.some((kw) => normalized.includes(kw.toUpperCase()));
}

export function top5ForeignNetQty(snapshot: FeedBrokers): number {
  let buy = 0;
  let sell = 0;
  for (const b of snapshot.buys) {
    if (isForeignBrokerName(b.name)) buy += b.qty;
  }
  for (const s of snapshot.sells) {
    if (isForeignBrokerName(s.name)) sell += s.qty;
  }
  return buy - sell;
}

type ResolvedSourceKind = "fid267" | "top5";

interface ResolvedQty {
  readonly cum: number;
  readonly kind: ResolvedSourceKind;
}

function resolveWithKind(foreignEstNetQty: number | undefined, top5Qty: number, source: ForeignBrokerSource): ResolvedQty | null {
  const hasFid = foreignEstNetQty !== undefined && Number.isFinite(foreignEstNetQty);
  const hasTop5 = Number.isFinite(top5Qty);
  if (source === "top5") return hasTop5 ? { cum: top5Qty, kind: "top5" } : null;
  if (hasFid) return { cum: foreignEstNetQty!, kind: "fid267" };
  if (source === "fid261") return null;
  return hasTop5 ? { cum: top5Qty, kind: "top5" } : null;
}

export interface ForeignBrokerDeltaPoint {
  readonly t: UnixSeconds;
  readonly cumNetQty: number;
  readonly deltaQty: number;
  readonly sourceSwitched: boolean;
}

export function diffForeignBrokerPoints(
  points: readonly ForeignBrokerSeriesPoint[],
  source: ForeignBrokerSource = "auto",
): ForeignBrokerDeltaPoint[] {
  const out: ForeignBrokerDeltaPoint[] = [];
  let prevDay: number | null = null;
  let prevCum: number | null = null;
  let prevKind: ResolvedSourceKind | null = null;
  for (const pt of points) {
    if (!Number.isFinite(pt.t)) continue;
    const day = kstDay(pt.t);
    const sameDay = prevDay === day;
    const raw = resolveWithKind(pt.foreignEstNetQty, pt.top5ForeignNetQty, source);
    if (raw === null) continue;
    const resolved: ResolvedQty =
      source === "auto" && sameDay && prevKind === "fid267" && raw.kind === "top5" && prevCum !== null
        ? { cum: prevCum, kind: "fid267" }
        : raw;
    const sourceSwitched = sameDay && prevKind !== null && prevKind !== resolved.kind;
    const deltaQty = sameDay && prevCum !== null
      ? (sourceSwitched ? 0 : resolved.cum - prevCum)
      : resolved.cum;
    prevDay = day;
    prevCum = resolved.cum;
    prevKind = resolved.kind;
    out.push({ t: pt.t, cumNetQty: resolved.cum, deltaQty, sourceSwitched });
  }
  return out;
}

export function resolveForeignNetQty(snapshot: FeedBrokers, source: ForeignBrokerSource): number {
  return resolveWithKind(snapshot.foreignEstNetQty, top5ForeignNetQty(snapshot), source)?.cum ?? 0;
}

export function applyLiveBrokersToPoints(
  points: Map<UnixSeconds, ForeignBrokerSeriesPoint>,
  snapshot: FeedBrokers,
  period: Period,
): ForeignBrokerSeriesPoint | null {
  const bucketT = bucketStartSec(snapshot.t, period);
  if (bucketT === null) return null;
  const existing = points.get(bucketT);
  const foreignEstNetQty = snapshot.foreignEstNetQty ?? existing?.foreignEstNetQty;
  const next: ForeignBrokerSeriesPoint = {
    t: bucketT,
    ...(foreignEstNetQty !== undefined ? { foreignEstNetQty } : {}),
    top5ForeignNetQty: top5ForeignNetQty(snapshot),
  };
  points.set(bucketT, next);
  return next;
}

export interface ForeignBrokerPoint {
  readonly t: UnixSeconds;
  readonly cumNetQty: number;
  readonly deltaQty: number;
}

export function buildForeignBrokerSeries(
  snapshots: readonly FeedBrokers[],
  period: Period,
  source: ForeignBrokerSource,
): ForeignBrokerPoint[] {
  const byBucket = new Map<UnixSeconds, ForeignBrokerSeriesPoint>();
  for (const snap of snapshots) {
    applyLiveBrokersToPoints(byBucket, snap, period);
  }
  const sorted = [...byBucket.values()].sort((a, b) => a.t - b.t);
  return diffForeignBrokerPoints(sorted, source).map(({ t, cumNetQty, deltaQty }) => ({
    t,
    cumNetQty,
    deltaQty,
  }));
}

export interface ForeignBrokerFlowEntry {
  readonly bar: number;
  readonly cum: number;
}

export interface ForeignBrokerFlowSeriesData {
  readonly bar: Point[];
  readonly cum: Point[];
  readonly byTime: ReadonlyMap<UnixSeconds, ForeignBrokerFlowEntry>;
}

function pushSeriesPoint(out: Point[], t: UnixSeconds, v: number, prevHad: boolean): void {
  out.push(prevHad ? { t, v } : { t, v, break: true });
}

export function buildForeignBrokerFlowSeries(
  bars: readonly Bar[],
  points: ReadonlyMap<UnixSeconds, ForeignBrokerSeriesPoint>,
  liveLatestT: UnixSeconds | null,
  spec: ForeignBrokerFlowSpec,
): ForeignBrokerFlowSeriesData {
  const barPoints: Point[] = [];
  const cumPoints: Point[] = [];
  const byTime = new Map<UnixSeconds, ForeignBrokerFlowEntry>();
  if (points.size === 0) {
    return { bar: barPoints, cum: cumPoints, byTime };
  }

  let prevHad = true;
  let prevDay: number | null = null;
  let prevCum: number | null = null;
  let prevKind: ResolvedSourceKind | null = null;

  const visit = (t: UnixSeconds, pt: ForeignBrokerSeriesPoint, drawn = true) => {
    const day = kstDay(t);
    const sameDay = prevDay === day;
    const raw = resolveWithKind(pt.foreignEstNetQty, pt.top5ForeignNetQty, spec.source);
    if (raw === null) {
      prevHad = false;
      return;
    }
    const resolved: ResolvedQty =
      spec.source === "auto" && sameDay && prevKind === "fid267" && raw.kind === "top5" && prevCum !== null
        ? { cum: prevCum, kind: "fid267" }
        : raw;
    const sourceSwitched = sameDay && prevKind !== null && prevKind !== resolved.kind;
    const barVal = sameDay && prevCum !== null
      ? (sourceSwitched ? 0 : resolved.cum - prevCum)
      : resolved.cum;
    prevDay = day;
    prevCum = resolved.cum;
    prevKind = resolved.kind;
    if (!drawn) return;
    byTime.set(t, { bar: barVal, cum: resolved.cum });
    pushSeriesPoint(barPoints, t, barVal, prevHad && !sourceSwitched);
    pushSeriesPoint(cumPoints, t, resolved.cum, prevHad && !sourceSwitched);
    prevHad = true;
  };

  const firstBarT = bars[0]?.t;
  if (firstBarT !== undefined) {
    const earlierSameDay = [...points.values()].filter((pt) => pt.t < firstBarT && kstDay(pt.t) === kstDay(firstBarT)).sort((a, b) => a.t - b.t);
    for (const pt of earlierSameDay) visit(pt.t, pt, false);
    prevHad = true;
  }

  for (let i = 0; i < bars.length; i++) {
    const t = bars[i]!.t;
    const pt = points.get(t);
    if (!pt) {
      prevHad = false;
      continue;
    }
    visit(t, pt);
  }

  const lastBarT = bars.at(-1)?.t ?? null;
  if (liveLatestT !== null && (lastBarT === null || liveLatestT > lastBarT)) {
    const livePt = points.get(liveLatestT);
    if (livePt) visit(liveLatestT, livePt);
  }

  return { bar: barPoints, cum: cumPoints, byTime };
}
