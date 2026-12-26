import type { IChartApi } from "lightweight-charts";
import type { SeriesKey } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { Period } from "../api/generated/Period";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { ApiRequestError } from "../api/http";
import { useServerCalendarStore } from "../api/serverMode";
import { isMinutePeriod, type MinutePeriod } from "../lib/symbol";
import { DEFAULT_REPLAY_FUTURE_BARS, type ReplayFutureBarsMode } from "../persist/uiState";
import {
  type ArchiveBasisState,
  isCompatiblePeriod,
  planTickReplayTransition,
  type ProjectedTickReplayBars,
  projectTickReplayBars,
} from "../replay/chartBars";
import type { ReplayEngineFrame } from "../replay/replayEngine";
import { displayBars, type History } from "./barFeed";
import { lastBarBefore } from "./barJump";
import { barIndexAt, type CellStatus, type CellView, type ChartTickReplayConfig, type ReadyStatus } from "./chartTypes";
import type { CompareLayer } from "./compare";
import type { BarInterval } from "./crosshairSync";
import type { ArchiveDaySeparatorTag, DaySeparators } from "./daySeparators";
import type { FineBars } from "./fineBars";
import type { IndicatorLayer } from "./indicators/layer";
import type { LastPriceOverride } from "./lastPriceTag";
import type { ChartViewport } from "./chartViewport";
import type { JumpableFeed } from "./jumpFeed";
import type { LegendScheduler } from "./legendScheduler";
import { isDimmedAt, type ThemeTokens } from "./theme";
import type { TickReplayOverlay } from "./tickReplayOverlay";

interface ActiveChartTickReplay extends ChartTickReplayConfig {
  readonly futureBars: ReplayFutureBarsMode;
  readonly chartBars: readonly Bar[];
  readonly chartPeriod: MinutePeriod | null;
  readonly unsub: () => void;
}

export interface ChartTickReplayHost {
  readonly el: HTMLElement;
  readonly chart: () => IChartApi;
  readonly disposed: () => boolean;
  readonly view: () => CellView | null;
  readonly tokens: () => ThemeTokens;
  readonly seriesKey: (view: CellView) => SeriesKey;
  readonly bars: () => Bar[];
  readonly setBarsRef: (bars: Bar[], owned: boolean) => void;
  readonly rawHistory: () => History | null;
  readonly history: () => History | null;
  readonly setHistory: (h: History | null) => void;
  readonly ready: () => ReadyStatus | null;
  readonly setReady: (ready: ReadyStatus | null) => void;
  readonly setHoverIndex: (index: number | null) => void;
  readonly financialHoverTime: () => number | null;
  readonly setFinancialHoverTime: (t: number | null) => void;
  readonly regularFilterActive: () => boolean;
  readonly clearPendingKeep: () => void;
  readonly clearPendingDraw: () => void;
  readonly queuePendingDraw: (t: UnixSeconds, bar: Bar) => void;
  readonly exposeBarsToE2e: () => void;
  readonly setBars: (bars: Bar[]) => void;
  readonly hideOlderLoading: () => void;
  readonly emitReady: () => void;
  readonly refreshReady: () => void;
  readonly updateHistoryEnd: () => void;
  readonly onStatus: (status: CellStatus) => void;
  readonly onGoCursorChange?: (visible: boolean) => void;
  readonly viewport: () => ChartViewport;
  readonly feed: () => JumpableFeed;
  readonly fineBars: () => FineBars;
  readonly indicators: () => IndicatorLayer;
  readonly compare: () => CompareLayer;
  readonly daySeparators: () => DaySeparators;
  readonly overlay: () => TickReplayOverlay;
  readonly legendScheduler: () => LegendScheduler;
  readonly syncCompare: () => void;
  readonly syncMicroFeeds: () => void;
  readonly stopMicroFeeds: () => void;
  readonly renderBadge: () => void;
}

function sameBarValues(a: Bar, b: Bar): boolean {
  return a.t === b.t && a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c && a.v === b.v && a.a === b.a;
}

function sameDisplayBars(a: readonly Bar[], b: readonly Bar[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!sameBarValues(a[i]!, b[i]!)) return false;
  }
  return true;
}

function canPatchDisplayWithDrawBars(
  prevDisplay: readonly Bar[],
  nextDisplay: readonly Bar[],
  drawBars: readonly Bar[],
  prevDimAfterT: UnixSeconds | null | undefined,
  nextDimAfterT: UnixSeconds | null | undefined,
): boolean {
  if (prevDisplay.length === 0 || nextDisplay.length === 0) return false;
  const patchedTimes = new Set<UnixSeconds>();
  for (const bar of drawBars) patchedTimes.add(bar.t);

  if (nextDisplay.length === prevDisplay.length) {
    for (let i = 0; i < nextDisplay.length; i++) {
      const prev = prevDisplay[i]!;
      const next = nextDisplay[i]!;
      if (prev.t !== next.t) return false;
      if (patchedTimes.has(next.t)) continue;
      if (!sameBarValues(prev, next)) return false;
      if (isDimmedAt(prev.t, prevDimAfterT) !== isDimmedAt(next.t, nextDimAfterT)) return false;
    }
    return true;
  }

  if (nextDisplay.length > prevDisplay.length && prevDimAfterT === undefined && nextDimAfterT === undefined) {
    for (let i = 0; i < prevDisplay.length; i++) {
      const prev = prevDisplay[i]!;
      const next = nextDisplay[i]!;
      if (prev.t !== next.t) return false;
      if (patchedTimes.has(next.t)) continue;
      if (!sameBarValues(prev, next)) return false;
    }
    for (let i = prevDisplay.length; i < nextDisplay.length; i++) {
      if (!patchedTimes.has(nextDisplay[i]!.t)) return false;
    }
    return true;
  }

  return false;
}

function barsKeptAcross(prev: readonly Bar[], next: readonly Bar[]): readonly Bar[] {
  const nextTimes = new Set(next.map((bar) => bar.t));
  const kept = prev.filter((bar) => nextTimes.has(bar.t));
  return kept.length > 0 ? kept : prev;
}

export class ChartTickReplay {
  private current: ActiveChartTickReplay | null = null;
  private knownBars: Bar[] = [];
  private lastDimAfterT: UnixSeconds | null | undefined = undefined;
  private lastCursorBarT: UnixSeconds | null = null;
  private lastCursorSec: number | null = null;
  private lastFormingFull: Bar | null = null;
  private lastHasFormingCurrent = false;
  private lastKnownBar: Bar | null = null;
  private lastArchiveBasis: ArchiveBasisState = { kind: "not_archive" };
  private followState: "following" | "detached" = "following";
  private goCursorVisible = false;
  private programmaticRangeCount = 0;
  private programmaticRangeToken = 0;
  private readonly pendingProgrammaticRafs = new Set<number>();

  constructor(private readonly host: ChartTickReplayHost) {}

  isActive(): boolean {
    return this.current !== null;
  }

  isArchive(): boolean {
    return this.current !== null && this.current.isArchive;
  }

  dimAfterT(): UnixSeconds | null | undefined {
    return this.current !== null ? this.lastDimAfterT : undefined;
  }

  isFutureBar(t: UnixSeconds): boolean {
    if (this.current === null) return false;
    return isDimmedAt(t, this.lastDimAfterT);
  }

  defaultLegendIndex(bars: readonly Bar[]): number {
    if (this.current === null) return bars.length - 1;
    const targetT = this.lastKnownBar?.t ?? this.lastCursorBarT;
    if (targetT !== null) {
      const idx = barIndexAt(bars, targetT);
      if (idx >= 0) return idx;
    }
    return bars.length - 1;
  }

  lastPriceOverride(tokens: ThemeTokens): LastPriceOverride | null {
    if (this.current === null) return null;
    const bar = this.lastKnownBar;
    const price = bar?.c ?? this.current.engine.getFrame().price;
    if (price === null) return null;
    const color = bar !== null ? (bar.c >= bar.o ? tokens.candleUp : tokens.candleDown) : tokens.text2;
    return { price, color, expected: false };
  }

  archiveTag(): ArchiveDaySeparatorTag | null {
    if (this.current === null || !this.current.isArchive) return null;
    const reason = this.lastArchiveBasis.kind === "mismatched" ? "전일 종가 다름" : null;
    return { dayStartUnix: this.current.session.dayStartUnix, reason };
  }

  syncOverlay(): void {
    const tr = this.current;
    if (tr === null) {
      this.host.overlay().setState(null);
      return;
    }
    const formingGhost =
      tr.futureBars === "dim" && this.lastHasFormingCurrent ? this.lastFormingFull : null;
    this.host.overlay().setState({
      active: true,
      cursorBarT: this.lastCursorBarT,
      cursorSec: this.lastCursorSec,
      formingGhost,
      style: this.host.view()?.settings.style ?? "candle",
      tokens: this.host.tokens(),
    });
  }

  onUserRangeChange(isUserGesture: boolean): void {
    if (this.current === null) return;
    if (!isUserGesture && this.programmaticRangeCount > 0) {
      this.updateGoCursorVisible();
      this.host.daySeparators().syncArchiveTag();
      return;
    }
    this.followState = "detached";
    this.updateGoCursorVisible();
    this.host.daySeparators().syncArchiveTag();
  }

  jumpToReplayCursor(): void {
    if (this.current === null) return;
    this.followState = "following";
    const cursorIdx = this.cursorBarIndex();
    if (cursorIdx >= 0) {
      const range = this.host.chart().timeScale().getVisibleLogicalRange();
      const span = range !== null && range.to > range.from ? range.to - range.from : 130;
      const nextTo = cursorIdx + span * 0.25;
      const nextFrom = nextTo - span;
      this.runProgrammaticRange(() => {
        this.host.viewport().silently(() => {
          this.host.viewport().showRange({ from: nextFrom, to: nextTo });
        });
      });
      this.host.daySeparators().syncArchiveTag();
    }
    this.updateGoCursorVisible();
  }

  setTickReplay(config: ChartTickReplayConfig | null): void {
    if (this.host.disposed()) return;
    if (config === null) {
      if (this.current === null) return;
      this.detach();
      const view = this.host.view();
      if (!view) return;
      this.host.setHoverIndex(null);
      this.host.setFinancialHoverTime(null);
      this.host.clearPendingKeep();
      this.host.viewport().release();
      this.host.setReady(null);
      this.host.clearPendingDraw();
      this.host.onStatus({ kind: "loading" });
      const key = this.host.seriesKey(view);
      this.host.feed().open(key);
      this.host.fineBars().open(key);
      this.host.syncCompare();
      this.host.syncMicroFeeds();
      this.host.renderBadge();
      this.host.daySeparators().sync();
      return;
    }

    const futureBars = config.futureBars ?? DEFAULT_REPLAY_FUTURE_BARS;

    if (this.current !== null && this.current.engine === config.engine) {
      if (
        this.current.session !== config.session
        || this.current.isArchive !== config.isArchive
        || this.current.futureBars !== futureBars
      ) {
        this.current = {
          ...this.current,
          session: config.session,
          isArchive: config.isArchive,
          futureBars,
        };
        this.applyFrame(config.engine.getFrame(), false, true);
      }
      return;
    }

    const view = this.host.view();
    const rawHistory = this.host.rawHistory();
    const chartBars = this.current !== null
      ? this.current.chartBars
      : view !== null && isMinutePeriod(view.period)
        ? (rawHistory ? displayBars(rawHistory) : [...this.host.bars()])
        : [];
    const chartPeriod = this.current !== null
      ? this.current.chartPeriod
      : view !== null && isMinutePeriod(view.period)
        ? view.period
        : null;
    const hadPrevBars = this.host.bars().length > 0;

    if (this.current !== null) {
      this.current.unsub();
    }

    this.knownBars = [];
    this.lastDimAfterT = undefined;
    this.lastCursorBarT = null;
    this.lastCursorSec = null;
    this.lastFormingFull = null;
    this.lastHasFormingCurrent = false;
    this.lastKnownBar = null;
    this.lastArchiveBasis = { kind: "not_archive" };
    this.followState = "following";

    this.host.el.dataset.tickReplay = "active";
    this.host.chart().timeScale().applyOptions({ shiftVisibleRangeOnNewBar: false });
    this.host.stopMicroFeeds();
    this.host.indicators().setReplayCursor(config.session.dayStartUnix * 1000 + config.engine.getFrame().cursorMs);
    let initialApplied = false;
    const active: ActiveChartTickReplay = {
      ...config,
      futureBars,
      chartBars,
      chartPeriod,
      unsub: () => {},
    };
    this.current = active;
    this.host.syncCompare();
    this.host.syncMicroFeeds();
    this.host.renderBadge();
    const unsub = config.engine.subscribeFrame((frame) => {
      if (!initialApplied) {
        initialApplied = true;
        this.applyFrame(frame, !hadPrevBars, hadPrevBars);
      } else {
        this.applyFrame(frame, false, false);
      }
    });
    if (this.current === active) {
      this.current = { ...active, unsub };
      if (config.isArchive && this.host.ready() === null && view !== null && isMinutePeriod(view.period)) {
        this.host.onStatus({ kind: "loading" });
      }
    } else {
      unsub();
    }
  }

  detach(): void {
    if (this.current === null) return;
    this.current.unsub();
    this.current = null;
    this.knownBars = [];
    this.lastDimAfterT = undefined;
    this.lastCursorBarT = null;
    this.lastCursorSec = null;
    this.lastFormingFull = null;
    this.lastHasFormingCurrent = false;
    this.lastKnownBar = null;
    this.lastArchiveBasis = { kind: "not_archive" };
    this.followState = "following";
    this.clearProgrammaticRangeGuard();
    this.setGoCursorVisible(false);
    this.host.overlay().setState(null);
    this.host.indicators().setReplayCursor(null);
    this.host.indicators().setReplayFuture(null);
    this.clearReplayDataset();
    delete this.host.el.dataset.tickReplay;
    this.host.chart().timeScale().applyOptions({ shiftVisibleRangeOnNewBar: true });
  }

  canLoadPrior(): boolean {
    const tr = this.current;
    const view = this.host.view();
    if (!tr || !view || !isMinutePeriod(view.period)) return false;
    if (this.lastArchiveBasis.kind === "mismatched") return false;
    return isCompatiblePeriod(tr.chartPeriod, view.period);
  }

  nextBefore(): UnixSeconds | null {
    return this.canLoadPrior() ? (this.host.rawHistory()?.nextBefore ?? null) : null;
  }

  applyCurrentFrame(refit: boolean, preserveRange = false): void {
    if (!this.current) return;
    this.applyFrame(this.current.engine.getFrame(), refit, preserveRange);
  }

  onPeriodSwitch(): void {
    const tr = this.current;
    const view = this.host.view();
    if (!tr || !view || !isMinutePeriod(view.period)) return;
    const compatible = tr.chartPeriod !== null && isCompatiblePeriod(tr.chartPeriod, view.period);
    if (!compatible) {
      this.current = { ...tr, chartBars: [], chartPeriod: view.period };
      const key = this.host.seriesKey(view);
      const date = this.host.feed().activeDate;
      this.host.feed().open(key, date !== null ? { date } : undefined);
      this.host.fineBars().open(key);
    }
    this.applyFrame(tr.engine.getFrame(), false, false);
    if (this.lastCursorBarT !== null) {
      this.jumpToReplayCursor();
    } else if (this.host.bars().length > 0) {
      this.runProgrammaticRange(() => {
        this.host.viewport().silently(() => {
          this.host.viewport().showLatest();
        });
      });
    }
  }

  reload(period: Period): boolean {
    if (this.current === null) return false;
    if (!isMinutePeriod(period)) return true;
    const reloadPrior = this.current.chartBars.length === 0;
    if (reloadPrior) {
      this.host.feed().reload();
    }
    this.applyFrame(this.current.engine.getFrame(), false, true);
    if (this.host.ready() === null && (reloadPrior || this.current.isArchive)) {
      this.host.onStatus({ kind: "loading" });
    }
    return true;
  }

  reloadPriorBars(): void {
    const view = this.host.view();
    if (this.current === null || view === null || !isMinutePeriod(view.period)) return;
    this.current = { ...this.current, chartBars: [], chartPeriod: view.period };
    const key = this.host.seriesKey(view);
    const date = this.host.feed().activeDate;
    this.host.setReady(null);
    this.host.feed().open(key, date !== null ? { date } : undefined);
    this.host.fineBars().open(key);
    this.applyFrame(this.current.engine.getFrame(), true);
    if (this.host.ready() === null) this.host.onStatus({ kind: "loading" });
  }

  onReset(raw: History): boolean {
    if (this.current === null) return false;
    const view = this.host.view();
    if (this.current.chartBars.length === 0 && view !== null && isMinutePeriod(view.period)) {
      this.current = {
        ...this.current,
        chartBars: displayBars(raw),
        chartPeriod: this.current.chartPeriod ?? view.period,
      };
      this.applyFrame(this.current.engine.getFrame(), false, true);
    } else if (this.host.ready() === null) {
      this.applyFrame(this.current.engine.getFrame(), false, true);
    } else {
      this.host.updateHistoryEnd();
    }
    return true;
  }

  onRealtime(raw: History): boolean {
    if (this.current === null) return false;
    this.current = { ...this.current, chartBars: displayBars(raw) };
    if (this.lastArchiveBasis.kind === "mismatched") return true;
    if (this.current.futureBars === "dim") {
      this.applyFrame(this.current.engine.getFrame(), false, true);
    }
    return true;
  }

  onJumpEntered(raw: History, jumpInterval: BarInterval | null): boolean {
    if (this.current === null) return false;
    this.host.viewport().cancelWaitingEnd();
    this.current = { ...this.current, chartBars: displayBars(raw) };
    this.applyFrame(this.current.engine.getFrame(), false);
    const bars = this.host.bars();
    const end = jumpInterval ? lastBarBefore(bars, jumpInterval) : null;
    if (end) {
      this.runProgrammaticRange(() => {
        this.host.viewport().showEndingAt(bars[end.index]!.t);
      });
    }
    this.host.compare().coverFrom(this.host.legendScheduler().leftT());
    this.host.updateHistoryEnd();
    return true;
  }

  onPrepended(raw: History, added: number, more: boolean): boolean {
    if (this.current === null) return false;
    if (!more) this.host.hideOlderLoading();
    if (added === 0) {
      this.applyFrame(this.current.engine.getFrame(), false, true);
      return true;
    }
    this.current = { ...this.current, chartBars: displayBars(raw) };
    this.applyFrame(this.current.engine.getFrame(), false, true);
    this.host.compare().coverFrom(this.host.legendScheduler().leftT());
    return true;
  }

  onFailed(error: ApiRequestError): boolean {
    if (this.current === null) return false;
    const view = this.host.view();
    if (
      this.host.ready() === null
      && !this.current.isArchive
      && this.current.chartBars.length === 0
      && view !== null
      && isMinutePeriod(view.period)
    ) {
      this.host.onStatus({ kind: "error", error });
    }
    return true;
  }

  private cursorBarIndex(): number {
    if (this.lastCursorBarT === null) return -1;
    return barIndexAt(this.host.bars(), this.lastCursorBarT);
  }

  private setGoCursorVisible(visible: boolean): void {
    if (this.goCursorVisible === visible) return;
    this.goCursorVisible = visible;
    this.host.onGoCursorChange?.(visible);
  }

  private updateGoCursorVisible(): void {
    if (this.current === null || this.lastCursorBarT === null) {
      this.setGoCursorVisible(false);
      return;
    }
    const cursorIdx = this.cursorBarIndex();
    const range = this.host.chart().timeScale().getVisibleLogicalRange();
    const cursorOffscreen = cursorIdx < 0 || range === null || cursorIdx < range.from || cursorIdx > range.to;
    this.setGoCursorVisible(this.followState === "detached" || cursorOffscreen);
  }

  private clearProgrammaticRangeGuard(): void {
    this.programmaticRangeToken += 1;
    this.programmaticRangeCount = 0;
    if (typeof cancelAnimationFrame === "function") {
      for (const id of this.pendingProgrammaticRafs) cancelAnimationFrame(id);
    }
    this.pendingProgrammaticRafs.clear();
  }

  private runProgrammaticRange(fn: () => void): void {
    this.programmaticRangeCount += 1;
    const token = this.programmaticRangeToken;
    try {
      fn();
    } finally {
      if (typeof requestAnimationFrame === "function") {
        let outerId = 0;
        let innerId = 0;
        outerId = requestAnimationFrame(() => {
          this.pendingProgrammaticRafs.delete(outerId);
          if (this.programmaticRangeToken !== token) return;
          innerId = requestAnimationFrame(() => {
            this.pendingProgrammaticRafs.delete(innerId);
            if (this.programmaticRangeToken !== token) return;
            this.programmaticRangeCount = Math.max(0, this.programmaticRangeCount - 1);
          });
          this.pendingProgrammaticRafs.add(innerId);
        });
        this.pendingProgrammaticRafs.add(outerId);
      } else {
        this.programmaticRangeCount = Math.max(0, this.programmaticRangeCount - 1);
      }
    }
  }

  private syncFollowAndGoCursor(playing: boolean): void {
    if (playing && this.followState === "following") {
      const cursorIdx = this.cursorBarIndex();
      const range = this.host.chart().timeScale().getVisibleLogicalRange();
      if (cursorIdx >= 0 && range !== null) {
        const span = range.to - range.from;
        if (span > 0 && cursorIdx > range.to - span * 0.15) {
          const nextTo = cursorIdx + span * 0.2;
          const nextFrom = nextTo - span;
          this.runProgrammaticRange(() => {
            this.host.viewport().silently(() => {
              this.host.viewport().showRange({ from: nextFrom, to: nextTo });
            });
          });
        }
      }
    }
    this.updateGoCursorVisible();
  }

  private syncIndicatorFuture(projected: ProjectedTickReplayBars, futureMode: ReplayFutureBarsMode): void {
    const indicators = this.host.indicators();
    if (futureMode === "dim" && (projected.dimmedCount > 0 || (projected.formingFull !== null && projected.current !== null))) {
      indicators.setReplayFuture({
        fullBars: projected.fullBars,
        dimAfterT: projected.dimAfterT,
        formingFull: projected.formingFull,
        hasFormingCurrent: projected.current !== null,
      });
    } else {
      indicators.setReplayFuture(null);
    }
  }

  private exposeReplayDataset(projected: ProjectedTickReplayBars): void {
    const d = this.host.el.dataset;
    d.knownBarCount = String(projected.knownCount);
    d.dimmedBarCount = String(projected.dimmedCount);
    d.formingClose = projected.current !== null ? String(projected.current.c) : "";
    d.formingHigh = projected.current !== null ? String(projected.current.h) : "";
    d.formingLow = projected.current !== null ? String(projected.current.l) : "";
    d.formingVolume = projected.current !== null ? String(projected.current.v) : "";
    d.formingFullClose = projected.formingFull !== null ? String(projected.formingFull.c) : "";
    d.formingFullHigh = projected.formingFull !== null ? String(projected.formingFull.h) : "";
    d.formingFullLow = projected.formingFull !== null ? String(projected.formingFull.l) : "";
    d.formingFullVolume = projected.formingFull !== null ? String(projected.formingFull.v) : "";
  }

  private clearReplayDataset(): void {
    const d = this.host.el.dataset;
    delete d.knownBarCount;
    delete d.dimmedBarCount;
    delete d.formingClose;
    delete d.formingHigh;
    delete d.formingLow;
    delete d.formingVolume;
    delete d.formingFullClose;
    delete d.formingFullHigh;
    delete d.formingFullLow;
    delete d.formingFullVolume;
  }

  private applyFrame(frame: ReplayEngineFrame, refit: boolean, preserveRange = false): void {
    const view = this.host.view();
    const tr = this.current;
    if (this.host.disposed() || !view || !tr || !isMinutePeriod(view.period)) return;

    const indicators = this.host.indicators();
    indicators.setReplayCursor(tr.session.dayStartUnix * 1000 + frame.cursorMs);

    const projected = projectTickReplayBars({
      session: tr.session,
      frame,
      period: view.period,
      priorBars: tr.chartBars,
      priorPeriod: tr.chartPeriod,
      regularHoursOnly: this.host.regularFilterActive(),
      isArchive: tr.isArchive,
      futureMode: tr.futureBars,
      tradingHours: useServerCalendarStore.getState().tradingHours,
    });

    const prevDimAfterT = this.lastDimAfterT;
    const nextDimAfterT = tr.futureBars === "dim" ? projected.dimAfterT : undefined;
    this.lastDimAfterT = nextDimAfterT;
    this.lastCursorBarT = projected.cursorBarT;
    this.lastCursorSec = frame.cursorMs / 1_000;
    this.lastFormingFull = tr.futureBars === "dim" ? projected.formingFull : null;
    this.lastHasFormingCurrent = projected.current !== null;
    this.lastKnownBar = projected.current ?? projected.bars.at(-1) ?? null;
    this.lastArchiveBasis = projected.archiveBasis;

    const prevDisplay = this.host.bars();
    const nextDisplay = projected.displayBars;
    const plan = planTickReplayTransition({
      prevHistory: this.host.history(),
      prevBars: this.knownBars,
      nextBars: projected.bars,
      nextCurrent: projected.current,
      nextBefore: this.nextBefore(),
      refit,
      preserveRange,
    });
    this.host.setHistory(plan.history);

    const displayChanged = prevDimAfterT !== nextDimAfterT || !sameDisplayBars(prevDisplay, nextDisplay);

    if (plan.kind === "noop" && !displayChanged) {
      this.exposeReplayDataset(projected);
      this.syncOverlay();
      this.syncFollowAndGoCursor(frame.playing);
      this.host.daySeparators().syncArchiveTag();
      return;
    }

    if (
      plan.kind === "tail"
      && canPatchDisplayWithDrawBars(prevDisplay, nextDisplay, plan.drawBars, prevDimAfterT, nextDimAfterT)
    ) {
      this.knownBars = plan.bars;
      this.host.setBarsRef(nextDisplay, false);
      for (const bar of plan.drawBars) {
        this.host.queuePendingDraw(bar.t, bar);
      }
      this.host.exposeBarsToE2e();
      for (const step of plan.steps) {
        indicators.advance(step.history, step.bar, step.kind);
      }
      this.syncIndicatorFuture(projected, tr.futureBars);
      this.host.legendScheduler().requestTailLegendSources(Math.max(0, projected.knownCount - 1));
    } else if (plan.kind === "noop" || (plan.kind === "reset" && plan.preserveRange) || (preserveRange && prevDisplay.length > 0)) {
      if (plan.kind !== "noop") this.knownBars = plan.bars;
      this.runProgrammaticRange(() => {
        this.host.viewport().keep(() => {
          this.host.setBars(nextDisplay);
          if (plan.kind !== "noop") indicators.reset(plan.history);
          this.syncIndicatorFuture(projected, tr.futureBars);
        }, barsKeptAcross(prevDisplay, nextDisplay));
      });
      const hoverTime = this.host.financialHoverTime();
      if (hoverTime !== null) this.host.setHoverIndex(barIndexAt(this.host.bars(), hoverTime));
      this.host.legendScheduler().renderLegend();
    } else {
      this.knownBars = plan.bars;
      this.host.setHoverIndex(null);
      this.host.setFinancialHoverTime(null);
      this.runProgrammaticRange(() => {
        this.host.viewport().silently(() => {
          this.host.setBars(nextDisplay);
          indicators.reset(plan.history);
          this.syncIndicatorFuture(projected, tr.futureBars);
          if ((refit || prevDisplay.length === 0) && nextDisplay.length > 0) this.host.viewport().showLatest();
        });
      });
      this.host.legendScheduler().renderLegend();
    }

    this.exposeReplayDataset(projected);
    this.syncOverlay();
    this.syncFollowAndGoCursor(frame.playing);
    this.host.daySeparators().sync();

    const latestKnown = this.lastKnownBar ?? nextDisplay[nextDisplay.length - 1];
    if (latestKnown !== undefined) {
      const latestIdx = barIndexAt(nextDisplay, latestKnown.t);
      const ready = this.host.ready();
      const wasNull = ready === null;
      this.host.setReady({
        kind: "ready",
        latest: latestKnown,
        prev: latestIdx > 0 ? (nextDisplay[latestIdx - 1] ?? null) : null,
        isCurrent: plan.history.current !== null && latestKnown.t === plan.history.current.t,
        olderError: ready?.olderError ?? null,
        olderLoading: ready?.olderLoading ?? false,
        historyEnd: ready?.historyEnd ?? null,
      });
      if (wasNull) this.host.emitReady();
      else this.host.refreshReady();
    }
    this.host.updateHistoryEnd();
  }
}
