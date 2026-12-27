import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SeriesKey } from "../../api/bars";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { wallNow } from "../../api/serverClock";
import { barClosesAt, barEndsAt } from "../../lib/barClose";
import type { ShownVenue } from "../../lib/venue";
import type { IndicatorConfig } from "../settings";
import { isCustom } from "./custom";
import { INDEX_SYMBOLS, materialsOf, readCodes } from "./materials";
import type { AlertedIndicator } from "./protocol";
import { readKey } from "./readKey";

export const ALERT_NOTICED_LATE_MS = 45_000;
export const ALERT_VALUE_LATE_MS = 90_000;

export interface JudgedSeries {
  readonly symbol: SymbolCode;
  readonly venue: ShownVenue | null;
  readonly period: Period;
}

export interface IndicatorAlertHit extends JudgedSeries {
  readonly t: UnixSeconds;
  readonly indicatorId: string;
  readonly label: string;
}

export interface AlertAsk {
  ask: number;
  t: UnixSeconds;
  ids: string[];
}

type Computations = Map<IndicatorConfig["id"], string>;

interface Running {
  readonly computation: string;
  readonly sinceMs: number;
}

interface Asked {
  readonly series: JudgedSeries;
  readonly t: UnixSeconds;
  readonly computations: Computations;
}

export function alertsOn({ visible, alertsOff, spec }: IndicatorConfig): boolean {
  return visible && !alertsOff && isCustom(spec) && (spec.definition?.alerts.length ?? 0) > 0;
}

export function seriesReadByAlerts(configs: readonly IndicatorConfig[], charted: SeriesKey): SeriesKey[] {
  const alerting = configs.filter(alertsOn);
  if (alerting.length === 0) return [];
  const read = new Set(alerting.flatMap(({ spec }) => materialsOf(spec)));
  const indexes = INDEX_SYMBOLS.filter(([name]) => read.has(name)).map(([, symbol]) => ({ symbol, venue: null, period: charted.period }));
  const codes = new Set(alerting.flatMap(({ spec }) => readCodes(spec)));
  return [charted, ...indexes, ...[...codes].flatMap((code) => readKey(code, charted, (period) => ({ ...charted, period })) ?? [])];
}

function computationsOf(configs: readonly IndicatorConfig[]): Computations {
  return new Map(configs.flatMap((config) => {
    const { spec } = config;
    return alertsOn(config) && isCustom(spec) ? [[config.id, JSON.stringify([spec.definition!.source, spec.params])] as const] : [];
  }));
}

const lateMs = (t: UnixSeconds, period: Period): number => wallNow() - barClosesAt(t, period) * 1000;

function keepUnchanged(held: Computations, current: Computations): void {
  for (const [id, computation] of held) if (current.get(id) !== computation) held.delete(id);
}

export class AlertJudge {
  private readonly ended = new Map<UnixSeconds, Computations>();
  private readonly asked = new Map<number, Asked>();
  private readonly running = new Map<IndicatorConfig["id"], Running>();
  private asks = 0;

  noteEnded(t: UnixSeconds, period: Period): void {
    for (const held of this.ended.keys()) if (lateMs(held, period) > ALERT_VALUE_LATE_MS) this.ended.delete(held);
    if (lateMs(t, period) > ALERT_NOTICED_LATE_MS) return;
    const endedAtMs = barEndsAt(t, period) * 1000;
    this.ended.set(t, new Map([...this.running].flatMap(([id, { computation, sinceMs }]) => (sinceMs < endedAtMs ? [[id, computation] as const] : []))));
  }

  ask(series: JudgedSeries, t: UnixSeconds): AlertAsk | null {
    const computations = this.ended.get(t);
    this.ended.delete(t);
    if (!computations || computations.size === 0 || lateMs(t, series.period) > ALERT_VALUE_LATE_MS) return null;
    const ask = ++this.asks;
    this.asked.set(ask, { series, t, computations });
    return { ask, t, ids: [...computations.keys()] };
  }

  answer(ask: number, hits: readonly AlertedIndicator[]): IndicatorAlertHit[] {
    const asked = this.asked.get(ask);
    this.asked.delete(ask);
    if (!asked) return [];
    const { series, t, computations } = asked;
    return hits
      .filter(({ id }) => computations.has(id))
      .flatMap(({ id, labels }) => labels.map((label) => ({ ...series, t, indicatorId: id, label })));
  }

  keep(configs: readonly IndicatorConfig[]): void {
    const current = computationsOf(configs);
    for (const id of this.running.keys()) if (!current.has(id)) this.running.delete(id);
    for (const [id, computation] of current) if (this.running.get(id)?.computation !== computation) this.running.set(id, { computation, sinceMs: wallNow() });
    for (const held of this.ended.values()) keepUnchanged(held, current);
    for (const { computations } of this.asked.values()) keepUnchanged(computations, current);
  }

  reset(): void {
    this.ended.clear();
    this.asked.clear();
  }
}
