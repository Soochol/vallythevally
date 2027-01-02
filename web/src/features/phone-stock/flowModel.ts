import type { EtfStockHolders } from "../../api/generated/EtfStockHolders";
import type { ForeignBrokerSeriesPage } from "../../api/generated/ForeignBrokerSeriesPage";
import type { ProgramSeriesPage } from "../../api/generated/ProgramSeriesPage";
import type { TapeVelocityPage } from "../../api/generated/TapeVelocityPage";
import type { TickCvdPage } from "../../api/generated/TickCvdPage";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { kstDateOf } from "../../chart/barJump";
import { diffForeignBrokerPoints } from "../../chart/indicators/foreignBrokerFlow";
import { MINUS } from "../../lib/format";
import type { PhoneDirection } from "../phone-ui";

export const FLOW_WINDOW_MINUTES = [10, 30] as const;

export type FlowWindowMinutes = (typeof FLOW_WINDOW_MINUTES)[number];

export type FlowAxisKey = "whale" | "program" | "broker" | "pressure";

export type FlowCell =
  | { readonly kind: "value"; readonly text: string; readonly direction: PhoneDirection | null }
  | { readonly kind: "missing"; readonly reason: string };

export interface FlowAxis {
  readonly key: FlowAxisKey;
  readonly label: string;
  readonly cells: Readonly<Record<FlowWindowMinutes, FlowCell>>;
}

export interface StockFlowInput {
  readonly tickCvd: TickCvdPage | null | undefined;
  readonly program: ProgramSeriesPage | null | undefined;
  readonly foreignBroker: ForeignBrokerSeriesPage | null | undefined;
  readonly tapeVelocity: TapeVelocityPage | null | undefined;
}

interface TimedValue {
  readonly t: UnixSeconds;
  readonly value: number;
}

const signOf = (value: number): string => (value > 0 ? "+" : value < 0 ? MINUS : "");

const directionOf = (value: number): PhoneDirection => (value > 0 ? "up" : value < 0 ? "down" : "flat");

function signedEok(millionWon: number): FlowCell {
  const eok = millionWon / 100;
  const digits = Math.abs(eok) >= 100 ? 0 : 1;
  const shown = Number(eok.toFixed(digits));
  const size = Math.abs(shown);
  return { kind: "value", text: `${signOf(shown)}${size.toFixed(size >= 100 ? 0 : 1)}억`, direction: directionOf(shown) };
}

function signedShares(shares: number): FlowCell {
  const shown = Math.round(shares);
  return { kind: "value", text: `${signOf(shown)}${Math.abs(shown).toLocaleString("ko-KR")}주`, direction: directionOf(shown) };
}

function dedupeSortedByTime<T extends { readonly t: UnixSeconds }>(points: readonly T[]): readonly T[] {
  const byTime = new Map<UnixSeconds, T>();
  for (const point of points) {
    if (Number.isFinite(point.t)) byTime.set(point.t, point);
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

function diffCumulative(points: readonly TimedValue[]): readonly TimedValue[] {
  const deltas: TimedValue[] = [];
  let previous: TimedValue | null = null;
  for (const point of points) {
    if (!Number.isFinite(point.value)) continue;
    const sameDay = previous !== null && kstDateOf(previous.t) === kstDateOf(point.t);
    deltas.push({ t: point.t, value: sameDay ? point.value - previous!.value : point.value });
    previous = point;
  }
  return deltas;
}

function recentOf<T extends { readonly t: UnixSeconds }>(sorted: readonly T[], minutes: FlowWindowMinutes): readonly T[] {
  const latest = sorted.at(-1);
  if (latest === undefined) return [];
  const day = kstDateOf(latest.t);
  return sorted.filter((point) => latest.t - point.t < minutes * 60 && kstDateOf(point.t) === day);
}

function axisOf(key: FlowAxisKey, label: string, cellOf: (minutes: FlowWindowMinutes) => FlowCell): FlowAxis {
  return { key, label, cells: { 10: cellOf(10), 30: cellOf(30) } };
}

const KST_OFFSET_SECONDS = 9 * 3600;
const SESSION_OPEN_SECONDS = [8 * 3600, 9 * 3600] as const;

function startsAtSessionOpen(t: UnixSeconds): boolean {
  const secondOfDay = (t + KST_OFFSET_SECONDS) % 86_400;
  return SESSION_OPEN_SECONDS.some((open) => secondOfDay >= open && secondOfDay < open + 60);
}

function includesUnknownOpening(points: readonly { readonly t: UnixSeconds }[], recent: readonly TimedValue[]): boolean {
  const latest = points.at(-1);
  const earliest = recent[0];
  if (latest === undefined || earliest === undefined) return false;
  const day = kstDateOf(latest.t);
  const firstOfDay = points.find((point) => kstDateOf(point.t) === day);
  return firstOfDay !== undefined && firstOfDay.t === earliest.t && !startsAtSessionOpen(firstOfDay.t);
}

function summedAxis(
  key: FlowAxisKey,
  label: string,
  deltas: readonly TimedValue[],
  reason: string,
  format: (total: number) => FlowCell,
  cumulativePoints: readonly { readonly t: UnixSeconds }[] = [],
): FlowAxis {
  return axisOf(key, label, (minutes) => {
    const recent = recentOf(deltas, minutes);
    return recent.length === 0 || includesUnknownOpening(cumulativePoints, recent)
      ? { kind: "missing", reason }
      : format(recent.reduce((sum, point) => sum + point.value, 0));
  });
}

function readyPoints<P extends { readonly t: UnixSeconds }>(
  page: { readonly state: string; readonly points: readonly P[] } | null | undefined,
): readonly P[] {
  return page && page.state === "ready" ? dedupeSortedByTime(page.points) : [];
}

function whaleAxis(page: TickCvdPage | null | undefined): FlowAxis {
  const deltas = diffCumulative(readyPoints(page).map((point) => ({ t: point.t, value: point.whaleNetMillionWon })));
  return summedAxis("whale", "고래 체결", deltas, "체결 자료 없음", signedEok);
}

function programAxis(page: ProgramSeriesPage | null | undefined): FlowAxis {
  const points = readyPoints(page);
  const deltas = diffCumulative(points.map((point) => ({ t: point.t, value: point.netBuyAmountMillionWon })));
  return summedAxis("program", "프로그램", deltas, "프로그램 자료 없음", signedEok, points);
}

function brokerAxis(page: ForeignBrokerSeriesPage | null | undefined): FlowAxis {
  const points = readyPoints(page);
  const diffed = diffForeignBrokerPoints(points, "auto");
  const segmentStart = Math.max(0, diffed.findLastIndex((point) => point.sourceSwitched));
  const deltas = diffed.slice(segmentStart).map((point) => ({ t: point.t, value: point.deltaQty }));
  return summedAxis("broker", "외국계 창구", deltas, "창구 자료 없음", signedShares, points);
}

function pressureAxis(page: TapeVelocityPage | null | undefined): FlowAxis {
  const points = readyPoints(page).filter((point) => Number.isFinite(point.buyRatioPct));
  return axisOf("pressure", "체결 압력", (minutes) => {
    const recent = recentOf(points, minutes);
    if (recent.length === 0) return { kind: "missing", reason: "체결 압력 자료 없음" };
    const average = recent.reduce((sum, point) => sum + point.buyRatioPct, 0) / recent.length;
    return { kind: "value", text: `${Math.round(average)}%`, direction: null };
  });
}

export function etfInflowText(data: EtfStockHolders | null | undefined): string | null {
  const flows = (data?.holders ?? []).flatMap((holder) => {
    const flow = holder.fund.netFlow5dWon;
    return flow === null || !Number.isFinite(flow) ? [] : [flow];
  });
  if (!data || !flows.some((flow) => flow !== 0)) return null;
  return `${flows.filter((flow) => flow > 0).length} / ${data.holders.length} 유입`;
}

export function buildStockFlowModel(input: StockFlowInput): readonly FlowAxis[] {
  return [
    whaleAxis(input.tickCvd),
    programAxis(input.program),
    brokerAxis(input.foreignBroker),
    pressureAxis(input.tapeVelocity),
  ];
}
