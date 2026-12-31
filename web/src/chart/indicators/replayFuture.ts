import type { Bar } from "../../api/generated/Bar";
import type { Period } from "../../api/generated/Period";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { IndicatorConfig } from "../settings";
import { signedTokens, type ThemeTokens } from "../theme";
import { tradedWonOf } from "../tradedWonOf";
import { VolumeFormingGhost } from "../tickReplayOverlay";
import { type AnchoredVwapPoint, computeAnchoredVwap, resolveQuickAnchor } from "./anchoredVwap";
import type { IndicatorPort, OpenPort } from "./client";
import { applyToPoints, pointAtTime } from "./drawQueue";
import { alertOutputs, customOutputs, customParams, isCustom } from "./custom";
import {
  type AnchoredVwapSpec,
  isAnchoredVwap,
  isProPriceOverlay,
  isTechnical,
  isTradeBarLine,
  type PlotLineId,
} from "./kinds";
import { type ChartMaterial, type MaterialColumns, materialsIn, materialsUsedBy, readCodes } from "./materials";
import { pointBefore, type SignLook, tradeBarRises } from "./signLook";
import type { Columns, EngineRequest, Frames, FromWorker, OutputId, Point } from "./protocol";

export interface ReplayFutureIndicatorState {
  readonly fullBars: readonly Bar[];
  readonly dimAfterT: UnixSeconds | null;
  readonly formingFull: Bar | null;
  readonly hasFormingCurrent: boolean;
}

export interface ReplayFutureLine {
  readonly id: PlotLineId;
  shift: number;
  readonly overlay: boolean;
  readonly sign?: SignLook;
  readonly series: {
    attachPrimitive?(primitive: VolumeFormingGhost): void;
    detachPrimitive?(primitive: VolumeFormingGhost): void;
  };
  readonly points: readonly Point[];
  futurePoints: Point[];
  volumeGhost?: VolumeFormingGhost;
}

export interface OutputPoints {
  readonly id: OutputId;
  readonly shift: number;
  points: Point[];
  futurePoints: Point[];
}

export interface ReplayFutureShown<TLine extends ReplayFutureLine = ReplayFutureLine> {
  readonly config: IndicatorConfig;
  readonly lines: readonly TLine[];
  readonly outputs?: readonly OutputPoints[];
}

export interface ReplayFutureHost<
  TLine extends ReplayFutureLine,
  TShown extends ReplayFutureShown<TLine>,
> {
  readonly openPort: OpenPort;
  readonly period: () => Period;
  readonly isIndex: () => boolean;
  readonly tokens: () => ThemeTokens;
  readonly viTimes: () => readonly UnixSeconds[];
  readonly isBroken: () => boolean;
  readonly configs: () => readonly IndicatorConfig[];
  readonly shownEntries: () => Iterable<TShown>;
  readonly shownById: (id: string) => TShown | undefined;
  readonly materialsOf: (names: readonly ChartMaterial[], bars: readonly Bar[]) => MaterialColumns;
  readonly framesOf: (configs: readonly IndicatorConfig[]) => Frames;
  readonly guard: (draw: () => void) => void;
  readonly redrawLine: (line: TLine) => void;
  readonly redrawCloud: (shown: TShown) => void;
  readonly restyleAll: () => void;
  readonly requestFrame: () => void;
}

export const volumePoint = (b: Bar): Point => ({ t: b.t, v: b.v, up: b.c >= b.o });
const tradedValuePoint = (bar: Bar, isIndex: boolean): Point => ({ ...volumePoint(bar), v: tradedWonOf(bar, isIndex) });
export const isPlainVolume = (spec: IndicatorConfig["spec"]): boolean =>
  spec.kind === "volume" && spec.maPeriod === null;
export const usesWorker = (config: IndicatorConfig): boolean =>
  isCustom(config.spec) ? config.spec.definition !== null : isTechnical(config.spec) && !isPlainVolume(config.spec);

export function engineRequest({ id, spec }: IndicatorConfig): EngineRequest {
  if (!isCustom(spec) || !spec.definition) return { id, spec: JSON.stringify(spec) };
  const lines = customOutputs(spec.definition);
  const alerts = alertOutputs(spec.definition);
  return { id, script: { source: spec.definition.source, params: Object.fromEntries(customParams(spec).map(({ key, value }) => [key, value])), materials: materialsIn(spec.definition.series), reads: readCodes(spec), lines, alerts } };
}

export function columnsOf(bars: readonly Bar[], isIndex: boolean): Columns {
  const col = (f: (b: Bar) => number) => Float64Array.from(bars, f);
  return {
    t: col((b) => b.t),
    o: col((b) => b.o),
    h: col((b) => b.h),
    l: col((b) => b.l),
    c: col((b) => b.c),
    v: col((b) => b.v),
    value: col((b) => tradedWonOf(b, isIndex)),
  };
}

export const transferOf = (cols: Columns, materials: MaterialColumns = {}, frames: Frames = {}) =>
  [cols, materials, ...Object.values(frames)].flatMap((group) => Object.values(group).filter((column) => column instanceof Float64Array)).map((column) => column.buffer);

export function firstAtOrAfter(bars: readonly { readonly t: UnixSeconds }[], t: UnixSeconds): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function computeAnchoredVwapForBars(
  spec: AnchoredVwapSpec,
  bars: readonly Bar[],
  viTimes: readonly UnixSeconds[],
): readonly AnchoredVwapPoint[] {
  const anchorTime =
    spec.anchorPreset === "custom" && spec.anchorTime !== null
      ? spec.anchorTime
      : resolveQuickAnchor(bars, spec.anchorPreset === "custom" ? "open" : spec.anchorPreset, viTimes);
  return anchorTime !== null ? computeAnchoredVwap(bars, anchorTime, spec.priceSource) : [];
}

export function anchoredVwapLinePoints(
  computed: readonly AnchoredVwapPoint[],
  lineId: PlotLineId,
): Point[] {
  return computed.map((pt) => ({
    t: pt.t,
    v:
      lineId === "avwapUpper1"
        ? pt.upper1
        : lineId === "avwapLower1"
          ? pt.lower1
          : lineId === "avwapUpper2"
            ? pt.upper2
            : lineId === "avwapLower2"
              ? pt.lower2
              : pt.vwap,
  }));
}

export function mergeReplayFuturePoints(
  known: readonly Point[],
  futurePoints: readonly Point[],
  dimAfterT: UnixSeconds | null,
  shift: number,
): readonly Point[] {
  if (futurePoints.length === 0) return known;
  if (dimAfterT === null) {
    return futurePoints.map((pt) => ({ ...pt, dim: true }));
  }
  let keptKnown = known;
  if (shift <= 0 && keptKnown.length > 0 && keptKnown[keptKnown.length - 1]!.t > dimAfterT) {
    keptKnown = keptKnown.slice(0, firstAtOrAfter(keptKnown, dimAfterT + 1));
  }
  const lastKeptT = keptKnown.at(-1)?.t ?? null;
  const cutoffT = lastKeptT ?? dimAfterT;
  const startIdx = firstAtOrAfter(futurePoints, cutoffT + 1);
  if (startIdx >= futurePoints.length) return keptKnown;
  const tail: Point[] = [];
  for (let i = startIdx; i < futurePoints.length; i++) {
    tail.push({ ...futurePoints[i]!, dim: true });
  }
  return keptKnown.length === 0 ? tail : [...keptKnown, ...tail];
}

export const sameBar = (x: Bar, y: Bar): boolean => x.t === y.t && x.o === y.o && x.h === y.h && x.l === y.l && x.c === y.c && x.v === y.v && x.a === y.a;

export function sameBarListValues(a: readonly Bar[], b: readonly Bar[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!sameBar(a[i]!, b[i]!)) return false;
  return true;
}

export class ReplayFutureIndicators<
  TLine extends ReplayFutureLine,
  TShown extends ReplayFutureShown<TLine>,
> {
  private port: IndicatorPort | null = null;
  private gen = 0;
  private current: ReplayFutureIndicatorState | null = null;

  constructor(private readonly host: ReplayFutureHost<TLine, TShown>) {}

  isActive(): boolean {
    return this.current !== null;
  }

  fullBars(): readonly Bar[] | null {
    return this.current?.fullBars ?? null;
  }

  dimAfterT(): UnixSeconds | null | undefined {
    return this.current ? this.current.dimAfterT : undefined;
  }

  cloudDimAfterT(spanA: readonly Point[], spanB: readonly Point[]): UnixSeconds | null | undefined {
    if (this.current === null) return undefined;
    const base = this.current.dimAfterT;
    if (base === null) return null;
    const spanALast = spanA.at(-1)?.t ?? null;
    const spanBLast = spanB.at(-1)?.t ?? null;
    if (spanALast !== null && spanBLast !== null) {
      return Math.max(base, Math.min(spanALast, spanBLast));
    }
    return Math.max(base, spanALast ?? base, spanBLast ?? base);
  }

  setState(next: ReplayFutureIndicatorState | null): void {
    if (next === null) {
      if (this.current === null) return;
      this.current = null;
      this.gen += 1;
      this.port?.post({ type: "drop", chart: this.port.chart, ids: "all" });
      this.syncVolumeGhosts();
      this.host.guard(() => {
        this.host.restyleAll();
        for (const s of this.host.shownEntries()) {
          for (const output of s.outputs ?? []) output.futurePoints = [];
          let hadFuture = false;
          for (const line of s.lines) {
            if (line.futurePoints.length > 0) {
              line.futurePoints = [];
              hadFuture = true;
            }
          }
          if (hadFuture) {
            for (const line of s.lines) this.host.redrawLine(line);
          }
          this.host.redrawCloud(s);
        }
      });
      return;
    }

    const prev = this.current;
    this.current = next;
    const becameActive = prev === null;
    const fullChanged = prev === null || !sameBarListValues(prev.fullBars, next.fullBars);
    const dimChanged = prev === null || prev.dimAfterT !== next.dimAfterT;
    this.syncVolumeGhosts();

    if (becameActive) {
      this.host.guard(() => this.host.restyleAll());
    }
    if (fullChanged) {
      this.recomputeAll();
      return;
    }
    if (dimChanged) {
      this.host.guard(() => {
        for (const s of this.host.shownEntries()) {
          if (!s.config.visible) continue;
          let hasFuture = false;
          for (const line of s.lines) {
            if (line.futurePoints.length > 0) {
              hasFuture = true;
              this.host.redrawLine(line);
            }
          }
          if (hasFuture) this.host.redrawCloud(s);
        }
      });
    }
  }

  recomputeAll(): void {
    const state = this.current;
    if (state === null) return;
    const workerConfigs: IndicatorConfig[] = [];
    const viTimes = this.host.viTimes();
    this.host.guard(() => {
      for (const config of this.host.configs()) {
        const s = this.host.shownById(config.id);
        if (!s || !config.visible) continue;
        if (isPlainVolume(config.spec)) {
          const pts = state.fullBars.map(volumePoint);
          for (const line of s.lines) {
            line.futurePoints = pts;
            this.host.redrawLine(line);
          }
        } else if (isProPriceOverlay(config.spec) && isAnchoredVwap(config.spec)) {
          const computed = computeAnchoredVwapForBars(config.spec, state.fullBars, viTimes);
          for (const line of s.lines) {
            line.futurePoints = anchoredVwapLinePoints(computed, line.id);
            this.host.redrawLine(line);
          }
        } else if (usesWorker(config)) {
          workerConfigs.push(config);
        }
      }
    });

    const gen = ++this.gen;
    if (workerConfigs.length === 0 || state.fullBars.length === 0 || this.host.isBroken()) {
      this.port?.post({ type: "drop", chart: this.port.chart, ids: "all" });
      return;
    }
    if (this.port === null) {
      this.port = this.host.openPort({
        message: (m) => this.onMessage(m),
        broken: () => {},
      });
    }
    const cols = columnsOf(state.fullBars, this.host.isIndex());
    const materials = this.host.materialsOf(materialsUsedBy(workerConfigs), state.fullBars);
    const frames = this.host.framesOf(workerConfigs);
    this.port.post(
      {
        type: "create",
        chart: this.port.chart,
        gen,
        period: this.host.period(),
        cols,
        current: null,
        engines: workerConfigs.map(engineRequest),
        materials: { cols: materials, current: {} },
        frames,
      },
      transferOf(cols, materials, frames),
    );
  }

  attachVolumeGhost(line: TLine, visible: boolean): void {
    if (line.overlay || !isTradeBarLine(line.id) || typeof line.series.attachPrimitive !== "function") return;
    const ghost = new VolumeFormingGhost();
    line.series.attachPrimitive(ghost);
    line.volumeGhost = ghost;
    if (this.current?.hasFormingCurrent && visible) {
      this.showGhost(line, this.current.formingFull);
    }
  }

  private showGhost(line: TLine, bar: Bar | null): void {
    const point = this.ghostPoint(line.id, bar);
    line.volumeGhost?.setState(
      point && { ...point, up: tradeBarRises(line.sign, point, pointBefore(line.points, point.t)) },
      signedTokens(this.host.tokens(), line.sign),
    );
  }

  private ghostPoint(line: PlotLineId, bar: Bar | null): Point | null {
    if (bar === null) return null;
    return line === "tradedValue" ? tradedValuePoint(bar, this.host.isIndex()) : volumePoint(bar);
  }

  detachVolumeGhost(line: TLine): void {
    if (line.volumeGhost && typeof line.series.detachPrimitive === "function") {
      line.series.detachPrimitive(line.volumeGhost);
    }
  }

  syncVolumeGhosts(): void {
    const ghost = this.current?.hasFormingCurrent ? this.current.formingFull : null;
    for (const s of this.host.shownEntries()) {
      for (const line of s.lines) this.showGhost(line, s.config.visible ? ghost : null);
    }
  }

  mergedPoints(line: Pick<ReplayFutureLine, "shift" | "futurePoints">, known: readonly Point[]): readonly Point[] {
    if (this.current === null || line.futurePoints.length === 0) return known;
    return mergeReplayFuturePoints(known, line.futurePoints, this.current.dimAfterT, line.shift);
  }

  futurePointForLegend(line: Pick<ReplayFutureLine, "futurePoints">, time: UnixSeconds): Point | undefined {
    if (this.current === null) return undefined;
    const dimAfterT = this.current.dimAfterT;
    if (dimAfterT !== null && time <= dimAfterT) return undefined;
    return pointAtTime(line.futurePoints, time);
  }

  dispose(): void {
    this.current = null;
    this.gen += 1;
    this.port?.close();
    this.port = null;
  }

  private onMessage(m: Exclude<FromWorker, { type: "fatal" }>): void {
    if (this.current === null || m.type !== "created") return;
    this.host.guard(() => {
      for (const r of m.results) {
        if (!r.ok || r.gen !== this.gen) continue;
        const s = this.host.shownById(r.id);
        if (!s || !s.config.visible) continue;
        r.lines.forEach((l, i) => {
          const line = s.lines[i];
          if (line) line.shift = l.shift;
        });
        r.draws.forEach((d, i) => {
          const line = s.lines[i];
          const output = s.outputs?.[i - s.lines.length];
          if (output) output.futurePoints = applyToPoints(output.futurePoints, d);
          if (!line) return;
          if (d.op === "set") line.futurePoints = d.points;
          else if (d.op === "update") line.futurePoints = applyToPoints(line.futurePoints, d);
          this.host.redrawLine(line);
        });
        this.host.redrawCloud(s);
      }
    });
    this.host.requestFrame();
  }
}
