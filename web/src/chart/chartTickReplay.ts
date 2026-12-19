import type { SeriesKey } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { Period } from "../api/generated/Period";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { ApiRequestError } from "../api/http";
import { useServerCalendarStore } from "../api/serverMode";
import { isMinutePeriod, type MinutePeriod } from "../lib/symbol";
import { planTickReplayTransition, projectTickReplayBars } from "../replay/chartBars";
import type { ReplayEngineFrame } from "../replay/replayEngine";
import { displayBars, type History } from "./barFeed";
import { lastBarBefore } from "./barJump";
import { barIndexAt, type CellStatus, type CellView, type ChartTickReplayConfig, type ReadyStatus } from "./chartTypes";
import type { CompareLayer } from "./compare";
import type { BarInterval } from "./crosshairSync";
import { PERIOD_ORDER } from "./crosshairSync";
import type { DaySeparators } from "./daySeparators";
import type { FineBars } from "./fineBars";
import type { IndicatorLayer } from "./indicators/layer";
import type { ChartViewport } from "./chartViewport";
import type { JumpableFeed } from "./jumpFeed";
import type { LegendScheduler } from "./legendScheduler";

interface ActiveChartTickReplay extends ChartTickReplayConfig {
  readonly priorBars: readonly Bar[];
  readonly priorPeriod: MinutePeriod | null;
  readonly unsub: () => void;
}

export interface ChartTickReplayHost {
  readonly el: HTMLElement;
  readonly disposed: () => boolean;
  readonly view: () => CellView | null;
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
  readonly viewport: () => ChartViewport;
  readonly feed: () => JumpableFeed;
  readonly fineBars: () => FineBars;
  readonly indicators: () => IndicatorLayer;
  readonly compare: () => CompareLayer;
  readonly daySeparators: () => DaySeparators;
  readonly legendScheduler: () => LegendScheduler;
  readonly syncCompare: () => void;
  readonly syncMicroFeeds: () => void;
  readonly stopMicroFeeds: () => void;
  readonly renderBadge: () => void;
}

export class ChartTickReplay {
  private current: ActiveChartTickReplay | null = null;

  constructor(private readonly host: ChartTickReplayHost) {}

  isActive(): boolean {
    return this.current !== null;
  }

  isArchive(): boolean {
    return this.current !== null && this.current.isArchive;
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

    if (
      this.current !== null
      && this.current.engine === config.engine
    ) {
      if (this.current.session !== config.session || this.current.isArchive !== config.isArchive) {
        this.current = { ...this.current, session: config.session, isArchive: config.isArchive };
        this.applyFrame(config.engine.getFrame(), false);
      }
      return;
    }

    const view = this.host.view();
    const rawHistory = this.host.rawHistory();
    const priorBars = this.current !== null
      ? this.current.priorBars
      : view !== null && isMinutePeriod(view.period)
        ? (rawHistory ? displayBars(rawHistory) : [...this.host.bars()])
        : [];
    const priorPeriod = this.current !== null
      ? this.current.priorPeriod
      : view !== null && isMinutePeriod(view.period)
        ? view.period
        : null;

    if (this.current !== null) {
      this.current.unsub();
    }

    this.host.el.dataset.tickReplay = "active";
    this.host.stopMicroFeeds();
    this.host.indicators().setReplayCursor(config.session.dayStartUnix * 1000 + config.engine.getFrame().cursorMs);
    let initialApplied = false;
    const active: ActiveChartTickReplay = {
      ...config,
      priorBars,
      priorPeriod,
      unsub: () => {},
    };
    this.current = active;
    this.host.syncCompare();
    this.host.syncMicroFeeds();
    this.host.renderBadge();
    const unsub = config.engine.subscribeFrame((frame) => {
      const refit = !initialApplied;
      initialApplied = true;
      this.applyFrame(frame, refit);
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
    this.host.indicators().setReplayCursor(null);
    delete this.host.el.dataset.tickReplay;
  }

  canLoadPrior(): boolean {
    const tr = this.current;
    const view = this.host.view();
    if (!tr || !view || tr.isArchive || !isMinutePeriod(view.period)) return false;
    const sourceMins = tr.priorPeriod !== null ? PERIOD_ORDER[tr.priorPeriod] : PERIOD_ORDER[view.period];
    const targetMins = PERIOD_ORDER[view.period];
    return targetMins >= sourceMins && targetMins % sourceMins === 0;
  }

  nextBefore(): UnixSeconds | null {
    return this.canLoadPrior() ? (this.host.rawHistory()?.nextBefore ?? null) : null;
  }

  applyCurrentFrame(refit: boolean, preserveRange = false): void {
    if (!this.current) return;
    this.applyFrame(this.current.engine.getFrame(), refit, preserveRange);
  }

  reload(period: Period): boolean {
    if (this.current === null) return false;
    if (!isMinutePeriod(period)) return true;
    const reloadPrior = !this.current.isArchive && this.current.priorBars.length === 0;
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
    if (!this.current.isArchive) {
      this.current = { ...this.current, priorBars: [], priorPeriod: view.period };
      const key = this.host.seriesKey(view);
      const date = this.host.feed().activeDate;
      this.host.setReady(null);
      this.host.feed().open(key, date !== null ? { date } : undefined);
      this.host.fineBars().open(key);
    }
    this.applyFrame(this.current.engine.getFrame(), true);
    if (this.host.ready() === null) this.host.onStatus({ kind: "loading" });
  }

  onReset(raw: History): boolean {
    if (this.current === null) return false;
    const view = this.host.view();
    if (this.current.priorBars.length === 0 && view !== null && isMinutePeriod(view.period)) {
      this.current = {
        ...this.current,
        priorBars: displayBars(raw),
        priorPeriod: this.current.priorPeriod ?? view.period,
      };
      this.applyFrame(this.current.engine.getFrame(), false, true);
    } else if (this.host.ready() === null) {
      this.applyFrame(this.current.engine.getFrame(), false, true);
    } else {
      this.host.updateHistoryEnd();
    }
    return true;
  }

  onJumpEntered(raw: History, jumpInterval: BarInterval | null): boolean {
    if (this.current === null) return false;
    this.host.viewport().cancelWaitingEnd();
    this.current = { ...this.current, priorBars: displayBars(raw) };
    this.applyFrame(this.current.engine.getFrame(), false);
    const bars = this.host.bars();
    const end = jumpInterval ? lastBarBefore(bars, jumpInterval) : null;
    if (end) this.host.viewport().showEndingAt(bars[end.index]!.t);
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
    this.current = { ...this.current, priorBars: displayBars(raw) };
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
      && this.current.priorBars.length === 0
      && view !== null
      && isMinutePeriod(view.period)
    ) {
      this.host.onStatus({ kind: "error", error });
    }
    return true;
  }

  private applyFrame(frame: ReplayEngineFrame, refit: boolean, preserveRange = false): void {
    const view = this.host.view();
    const tr = this.current;
    if (this.host.disposed() || !view || !tr || !isMinutePeriod(view.period)) return;

    const indicators = this.host.indicators();
    indicators.setReplayCursor(tr.session.dayStartUnix * 1000 + frame.cursorMs);

    const { bars, current } = projectTickReplayBars({
      session: tr.session,
      frame,
      period: view.period,
      priorBars: tr.priorBars,
      priorPeriod: tr.priorPeriod,
      regularHoursOnly: this.host.regularFilterActive(),
      isArchive: tr.isArchive,
      tradingHours: useServerCalendarStore.getState().tradingHours,
    });
    const prev = this.host.bars();
    const plan = planTickReplayTransition({
      prevHistory: this.host.history(),
      prevBars: prev,
      nextBars: bars,
      nextCurrent: current,
      nextBefore: this.nextBefore(),
      refit,
      preserveRange,
    });
    this.host.setHistory(plan.history);

    if (plan.kind === "noop") {
      return;
    }

    const next = plan.bars;
    const lastNext = next[next.length - 1];
    if (plan.kind === "tail") {
      this.host.setBarsRef(next, false);
      for (const bar of plan.drawBars) {
        this.host.queuePendingDraw(bar.t, bar);
      }
      this.host.exposeBarsToE2e();
      for (const step of plan.steps) {
        indicators.advance(step.history, step.bar, step.kind);
      }
      this.host.legendScheduler().requestTailLegendSources(next.length - 1);
    } else if (plan.preserveRange) {
      this.host.viewport().keep(() => {
        this.host.setBars(next);
        indicators.reset(plan.history);
      });
      const hoverTime = this.host.financialHoverTime();
      if (hoverTime !== null) this.host.setHoverIndex(barIndexAt(this.host.bars(), hoverTime));
      this.host.legendScheduler().renderLegend();
    } else {
      this.host.setHoverIndex(null);
      this.host.setFinancialHoverTime(null);
      this.host.viewport().silently(() => {
        this.host.setBars(next);
        indicators.reset(plan.history);
        if ((refit || prev.length === 0) && next.length > 0) this.host.viewport().showLatest();
      });
      this.host.legendScheduler().renderLegend();
    }

    this.host.daySeparators().sync();
    if (lastNext !== undefined) {
      const ready = this.host.ready();
      const wasNull = ready === null;
      this.host.setReady({
        kind: "ready",
        latest: lastNext,
        prev: next[next.length - 2] ?? null,
        isCurrent: plan.history.current !== null && lastNext.t === plan.history.current.t,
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
