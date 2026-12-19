import type { IChartApi } from "lightweight-charts";
import type { Bar } from "../api/generated/Bar";
import type { KstDate } from "../api/generated/KstDate";
import type { Period } from "../api/generated/Period";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { ApiRequestError } from "../api/http";
import { isIntraday } from "../lib/time";
import { copyDisplayBars, displayBars, type History } from "./barFeed";
import { barAtRightEdge, type JumpAnchor, jumpAnchor, jumpHeld, type JumpOutcome, jumpRoute, kstDateOf, lastBarBefore, type PeriodKeepAnchor, periodKeepAnchor, periodKeepCappedNotice, periodKeepNotice } from "./barJump";
import type { AxisSizer } from "./axisSizer";
import type { ChartTickReplay } from "./chartTickReplay";
import { barIndexAt, type CellStatus, type CellView, type HistoryEnd, type JumpRequest, type NoticeAction, type ReadyStatus } from "./chartTypes";
import type { ChartViewport } from "./chartViewport";
import type { CompareLayer } from "./compare";
import type { BarInterval } from "./crosshairSync";
import { cutoffAt, type DayCutoff, stepCutoff } from "./dayCutoff";
import type { IndicatorLayer } from "./indicators/layer";
import { isTailChange } from "./indicators/sync";
import { dayInterval, stepTradingWeekday } from "./jumpDate";
import { jumpBadgeEqual, type JumpBadgeState } from "./jumpBadge";
import type { JumpableFeed } from "./jumpFeed";
import { compareEntries, type LegendScheduler } from "./legendScheduler";
import { olderCover } from "./olderCover";
import { OlderFillSchedule } from "./olderFillSchedule";
import type { SavedMode } from "./savedMode";
import { type MainSeries, updateMainBar } from "./series";
import { chartTimeProjection } from "./timeAxis";

const MAX_JUMP_PRESERVE_PAGES = 12;

const nowSeconds = (): UnixSeconds => Math.floor(Date.now() / 1000);

type DayCutoffState =
  | { readonly kind: "live" }
  | { readonly kind: "pendingLoad"; readonly date: KstDate }
  | { readonly kind: "entering"; readonly date: KstDate; readonly previous: DayCutoff | null }
  | { readonly kind: "active"; readonly cutoff: DayCutoff };

const LIVE_DAY_CUTOFF: DayCutoffState = { kind: "live" };

function activeCutoffOf(state: DayCutoffState): DayCutoff | null {
  switch (state.kind) {
    case "active": return state.cutoff;
    case "entering": return state.previous;
    case "live":
    case "pendingLoad":
      return null;
  }
}

function targetDateOf(state: DayCutoffState): KstDate | null {
  switch (state.kind) {
    case "active": return state.cutoff.date;
    case "entering":
    case "pendingLoad":
      return state.date;
    case "live":
      return null;
  }
}

function enteringDateOf(state: DayCutoffState): KstDate | null {
  switch (state.kind) {
    case "entering":
    case "pendingLoad":
      return state.date;
    case "active":
    case "live":
      return null;
  }
}

interface PendingKeep extends PeriodKeepAnchor {
  readonly liveExtend?: boolean;
}

type KeepFallback = "capped" | "empty" | "failed";

export interface ChartTimeTravelLiveFocus {
  readonly isExtending: () => boolean;
  readonly hasPendingFocus: () => boolean;
  readonly onLiveBarsLoaded: () => void;
  readonly onJumpToPastDate: () => void;
}

export interface ChartTimeTravelHost {
  readonly el: HTMLElement;
  readonly disposed: () => boolean;
  readonly chart: () => IChartApi;
  readonly main: () => MainSeries;
  readonly view: () => CellView | null;
  readonly period: () => Period;
  readonly bars: () => Bar[];
  readonly setBarsRef: (bars: Bar[], owned: boolean) => void;
  readonly rawHistory: () => History | null;
  readonly setRawHistory: (raw: History | null) => void;
  readonly history: () => History | null;
  readonly setHistory: (h: History | null) => void;
  readonly ready: () => ReadyStatus | null;
  readonly setReady: (ready: ReadyStatus | null) => void;
  readonly setHoverIndex: (index: number | null) => void;
  readonly financialHoverTime: () => number | null;
  readonly setFinancialHoverTime: (t: number | null) => void;
  readonly setRealtimeSeen: (seen: boolean) => void;
  readonly regularFilterActive: () => boolean;
  readonly deriveHistory: (raw: History) => History;
  readonly setBars: (bars: Bar[], owned?: boolean) => void;
  readonly clearPendingDraw: () => void;
  readonly exposeBarsToE2e: () => void;
  readonly syncFinancials: () => void;
  readonly syncCompare: () => void;
  readonly syncMicroFeeds: () => void;
  readonly notifyViewport: () => void;
  readonly onStatus: (status: CellStatus) => void;
  readonly onJumpBadge?: (state: JumpBadgeState | null) => void;
  readonly liveFocus?: () => ChartTimeTravelLiveFocus;
  readonly onNotice?: (message: string, action?: NoticeAction) => void;
  readonly feed: () => JumpableFeed;
  readonly viewport: () => ChartViewport;
  readonly savedMode: () => SavedMode;
  readonly indicators: () => IndicatorLayer;
  readonly compare: () => CompareLayer;
  readonly axisSizer: () => AxisSizer;
  readonly legendScheduler: () => LegendScheduler;
  readonly tickReplay: () => ChartTickReplay;
}

export class ChartTimeTravel {
  private lastJumpBadge: JumpBadgeState | null = null;
  private jumpToken = 0;
  private jumpInterval: BarInterval | null = null;
  private enteringJump: { date: KstDate; interval: BarInterval; forceMode: boolean } | null = null;
  private exitingJump: number | null = null;
  private returningToLive = false;
  private extendingJump = false;
  private pendingKeep: PendingKeep | null = null;
  private settlingKeep: PendingKeep | null = null;
  private readonly olderFill = new OlderFillSchedule(
    () => {
      this.updateHistoryEnd();
      this.ensureOlderCover();
    },
    () => {
      if (this.host.feed().filling) this.patchReady({ olderLoading: true });
    },
  );
  private reloadingShownBars = false;
  private preserveMicroOnReset = false;
  private dayCutoffState: DayCutoffState = LIVE_DAY_CUTOFF;

  constructor(private readonly host: ChartTimeTravelHost) {}

  dispose(): void {
    this.olderFill.dispose();
    this.returningToLive = false;
    this.preserveMicroOnReset = false;
    this.dayCutoffState = LIVE_DAY_CUTOFF;
    if (this.lastJumpBadge !== null) {
      this.lastJumpBadge = null;
      this.host.onJumpBadge?.(null);
    }
  }

  activeCutoff(): DayCutoff | null {
    return activeCutoffOf(this.dayCutoffState);
  }

  isPastView(): boolean {
    return activeCutoffOf(this.dayCutoffState) !== null || this.host.feed().activeDate !== null;
  }

  isCutoffBlockingRealtime(): boolean {
    return this.dayCutoffState.kind !== "live";
  }

  isAwaitingKeep(): boolean {
    return this.settlingKeep !== null || this.pendingKeep !== null;
  }

  clearPendingKeep(): void {
    this.pendingKeep = null;
  }

  coverNextFrame(): void {
    this.olderFill.coverNextFrame();
  }

  onFocusVisibleRange(): void {
    this.jumpToken += 1;
    this.pendingKeep = null;
    this.settlingKeep = null;
    this.extendingJump = false;
  }

  reloadCoverFrom(): UnixSeconds | null {
    return this.keepsViewOnReset() ? this.host.legendScheduler().leftT() : null;
  }

  private keepsViewOnReset(): boolean {
    return (this.host.ready() !== null || this.reloadingShownBars)
      && this.host.bars().length > 0
      && this.pendingKeep === null
      && !this.host.viewport().waitsForSize
      && this.exitingJump === null
      && !this.returningToLive
      && !this.host.tickReplay().isActive();
  }

  private clearReturningToLive(): boolean {
    if (!this.returningToLive) return false;
    this.returningToLive = false;
    this.renderBadge();
    return true;
  }

  onReloadReset(preserveMicro = false): void {
    this.reloadingShownBars = this.host.feed().activeDate === null && this.keepsViewOnReset();
    this.preserveMicroOnReset = preserveMicro;
    this.jumpToken++;
    this.enteringJump = null;
    this.exitingJump = null;
    this.extendingJump = false;
    const activeCutoff = activeCutoffOf(this.dayCutoffState);
    this.dayCutoffState = activeCutoff !== null ? { kind: "active", cutoff: activeCutoff } : LIVE_DAY_CUTOFF;
    this.pendingKeep = null;
    this.settlingKeep = null;
    this.clearReturningToLive();
  }

  retryOlder(): void {
    this.patchReady({ olderError: null });
    this.host.feed().retryOlder();
  }

  onOlderFailed(error: ApiRequestError): void {
    this.olderFill.cancelLoading();
    if (this.settlingKeep !== null || this.enteringJump !== null) return;
    if (this.host.ready() === null) {
      if ((this.extendingJump || this.host.liveFocus?.().isExtending()) && this.host.bars().length > 0) return;
      this.onFailed(error, false);
    } else {
      this.patchReady({ olderError: error, olderLoading: false });
    }
  }

  onOlderLoading(): void {
    this.patchReady({ olderError: null });
    if (!this.host.ready()?.olderLoading) this.olderFill.showLoadingLater();
  }

  prepareTargetChange(prev: CellView | null, next: CellView, wasArchiveTickReplay: boolean): KstDate | undefined {
    const prevPendingKeep = this.pendingKeep;
    const prevJumpInterval = this.jumpInterval;
    const prevEnteringJump = this.enteringJump;
    const prevDayState = this.dayCutoffState;
    const prevSettlingKeep = this.settlingKeep;
    const wasSettlingKeep = prevSettlingKeep !== null;
    const wasExtendingJump = this.extendingJump;
    const wasExitingJump = this.exitingJump !== null;
    this.jumpToken++;
    this.reloadingShownBars = false;
    this.preserveMicroOnReset = false;
    this.enteringJump = null;
    this.exitingJump = null;
    this.extendingJump = false;
    this.pendingKeep = null;
    this.settlingKeep = null;
    this.dayCutoffState = LIVE_DAY_CUTOFF;
    const wasReturningToLive = this.clearReturningToLive() || wasExitingJump;
    const periodOnly = prev !== null && prev.symbol === next.symbol && prev.venue === next.venue && prev.period !== next.period;
    const regularOnly = prev !== null && prev.symbol === next.symbol && prev.venue === next.venue && prev.period === next.period;
    this.preserveMicroOnReset = regularOnly && isIntraday(next.period);
    const activeDate = this.host.feed().activeDate;
    const wasInJumpMode = activeDate !== null;
    const activeKeep = prevPendingKeep ?? prevSettlingKeep;
    if (regularOnly && !wasReturningToLive && isIntraday(next.period)) {
      if (prevEnteringJump !== null) {
        this.jumpInterval = prevEnteringJump.interval;
        this.pendingKeep = { date: prevEnteringJump.date, interval: prevEnteringJump.interval };
        return prevEnteringJump.date;
      }
      if (wasInJumpMode) {
        this.jumpInterval = activeKeep?.interval ?? prevJumpInterval;
        this.pendingKeep = activeKeep;
        return activeDate;
      }
    }
    const today = kstDateOf(nowSeconds());
    const prevDayDate = !wasReturningToLive ? targetDateOf(prevDayState) : null;
    if (regularOnly && next.period === "D" && !wasReturningToLive && prevDayDate !== null && prevDayDate < today) {
      this.dayCutoffState = { kind: "pendingLoad", date: prevDayDate };
      this.jumpInterval = null;
      this.pendingKeep = null;
      return undefined;
    }
    if (regularOnly && !wasReturningToLive && activeKeep !== null) {
      this.jumpInterval = activeKeep.interval;
      this.pendingKeep = activeKeep;
      return undefined;
    }
    const minuteModeDate = !wasReturningToLive ? (activeDate ?? (prevEnteringJump?.forceMode ? prevEnteringJump.date : null)) : null;
    const intradayPair = periodOnly && isIntraday(prev.period) && isIntraday(next.period);
    const carryDayToIntraday = periodOnly && prev.period === "D" && isIntraday(next.period) && prevDayDate !== null && prevDayDate < today;
    const carryIntradayToDay = periodOnly && isIntraday(prev.period) && next.period === "D" && minuteModeDate !== null && minuteModeDate < today;
    const pendingDirectEnter = !wasReturningToLive && intradayPair && prevEnteringJump !== null && prevEnteringJump.forceMode ? prevEnteringJump : null;
    const keepsJump = wasInJumpMode && intradayPair && !wasReturningToLive;
    const keepsPastView = keepsJump || pendingDirectEnter !== null;
    const keepEnabled = periodOnly && !wasReturningToLive && !carryIntradayToDay && (Boolean(next.keepDateOnPeriodChange) || keepsPastView || carryDayToIntraday);
    const liveAtEnd = (!wasInJumpMode && activeCutoffOf(prevDayState) === null && !wasArchiveTickReplay) || keepsJump;
    const prevDayFallback = prevDayDate !== null ? { date: prevDayDate, interval: dayInterval(prevDayDate) } : null;
    const awaitingDayTarget = prevDayState.kind === "pendingLoad" || prevDayState.kind === "entering";
    const bars = this.host.bars();
    const preservedKeep = pendingDirectEnter !== null
      ? { date: pendingDirectEnter.date, interval: pendingDirectEnter.interval }
      : periodOnly && keepEnabled && (bars.length === 0 || wasSettlingKeep || wasExtendingJump || awaitingDayTarget)
        ? prevPendingKeep ?? (prevJumpInterval !== null ? { date: kstDateOf(prevJumpInterval.end - 1), interval: prevJumpInterval } : prevDayFallback)
        : null;
    const keep = wasReturningToLive
      ? null
      : preservedKeep ?? (keepEnabled ? periodKeepAnchor(bars, this.rightEdgeT(prev.period), prev.period, liveAtEnd) : null);
    const liveExtend = intradayPair && !wasInJumpMode && pendingDirectEnter === null && !wasArchiveTickReplay;
    const directJumpDate = pendingDirectEnter !== null
      ? pendingDirectEnter.date
      : carryDayToIntraday
        ? prevDayDate
        : !keepsJump && !liveExtend && keepEnabled && keep !== null && isIntraday(next.period) && keep.date < today
          ? keep.date
          : undefined;
    const carriedPendingKeep = prevPendingKeep ?? (wasSettlingKeep ? preservedKeep : null);
    if (carryIntradayToDay) {
      this.dayCutoffState = { kind: "pendingLoad", date: minuteModeDate };
      this.jumpInterval = null;
      this.pendingKeep = null;
    } else if (carryDayToIntraday) {
      const carriedInterval = keep?.interval ?? dayInterval(prevDayDate);
      this.jumpInterval = carriedInterval;
      this.pendingKeep = { date: prevDayDate, interval: carriedInterval };
    } else {
      this.jumpInterval = keep?.interval ?? null;
      this.pendingKeep = !keepEnabled ? null : keepsJump ? carriedPendingKeep : keep === null ? null : { date: keep.date, interval: keep.interval, liveExtend };
    }
    return directJumpDate;
  }

  endJumpMode(): void {
    this.preserveMicroOnReset = false;
    const feed = this.host.feed();
    if (this.dayCutoffState.kind !== "live") {
      this.jumpToken++;
      this.enteringJump = null;
      this.exitingJump = null;
      this.pendingKeep = null;
      this.settlingKeep = null;
      this.extendingJump = false;
      this.dayCutoffState = LIVE_DAY_CUTOFF;
      if (this.host.rawHistory() !== null) {
        this.applyDayCutoff(null, "live");
      } else {
        this.renderBadge();
      }
      return;
    }
    if (feed.activeDate === null) {
      if (feed.mode === null || this.settlingKeep !== null) return;
      this.jumpToken++;
      this.enteringJump = null;
      this.exitingJump = null;
      void feed.endMode();
      if (this.host.ready() === null && this.host.bars().length > 0) {
        this.host.viewport().showLatest();
        this.commitReady(false);
      }
      return;
    }
    this.jumpToken++;
    this.enteringJump = null;
    this.exitingJump = null;
    this.returningToLive = true;
    this.pendingKeep = null;
    this.settlingKeep = null;
    this.extendingJump = false;
    void feed.endMode();
  }

  returnToLive(): void {
    if (this.dayCutoffState.kind !== "live" || this.host.feed().mode !== null) {
      this.endJumpMode();
      return;
    }
    if (this.settlingKeep === null && this.host.bars().length > 0) {
      this.host.viewport().showLatest();
    }
  }

  jumpBadgeState(): JumpBadgeState | null {
    return this.lastJumpBadge;
  }

  rightEdgeT(period = this.host.period()): UnixSeconds | null {
    const chart = this.host.chart();
    const r = chart.timeScale().getVisibleLogicalRange();
    if (!r || this.host.bars().length === 0) return null;
    return chartTimeProjection(chart.timeScale(), period).toTime(Math.floor(r.to + 0.5 + 1e-6));
  }

  jumpAnchor(): JumpAnchor | null {
    return jumpAnchor(barAtRightEdge(this.host.bars(), this.rightEdgeT()), this.host.period());
  }

  async jumpTo(request: JumpRequest): Promise<JumpOutcome> {
    const view = this.host.view();
    if (!view || this.host.disposed()) return "cancelled";
    this.preserveMicroOnReset = false;
    this.pendingKeep = null;
    this.settlingKeep = null;
    this.extendingJump = false;
    this.exitingJump = null;
    this.enteringJump = null;
    this.returningToLive = false;
    const hadDayCutoff = this.dayCutoffState.kind !== "live";
    this.dayCutoffState = LIVE_DAY_CUTOFF;
    const rawHistory = this.host.rawHistory();
    if (hadDayCutoff && rawHistory !== null) {
      const h = this.host.deriveHistory(rawHistory);
      this.host.setHistory(h);
      const bars = copyDisplayBars(h);
      this.host.viewport().silently(() => {
        this.host.setBars(bars, true);
        this.host.indicators().reset(h);
        this.host.syncFinancials();
      });
    }
    const token = ++this.jumpToken;
    this.host.feed().cancelEntering();
    this.renderBadge();
    const outcome = await this.moveTo(request, token);
    if (this.host.disposed() || token !== this.jumpToken || outcome === "cancelled") return outcome;
    if (!this.extendingJump && this.host.ready() === null) {
      if (this.host.bars().length > 0) {
        if (outcome === "empty" || outcome === "failed") this.host.viewport().showLatest();
        this.commitReady(this.isPastView());
      } else if (outcome === "empty" && this.host.history() !== null) {
        this.host.compare().coverFrom(this.host.legendScheduler().leftT());
        this.host.legendScheduler().renderLegend();
        this.host.onStatus({ kind: "error", error: new ApiRequestError("internal", "받은 봉이 없습니다") });
      }
    }
    return outcome;
  }

  async loadDailyDate(date: KstDate): Promise<JumpOutcome> {
    const view = this.host.view();
    if (!view || view.period !== "D" || this.host.disposed()) return "cancelled";
    return this.jumpTo({ date, interval: dayInterval(date), forceMode: false });
  }

  async jumpToDate(date: KstDate): Promise<JumpOutcome | "live"> {
    const view = this.host.view();
    if (!view || this.host.disposed() || this.host.tickReplay().isActive()) return "cancelled";
    const today = kstDateOf(nowSeconds());
    if (date >= today) {
      if (this.dayCutoffState.kind !== "live" || this.host.feed().mode !== null) this.endJumpMode();
      else if (this.host.bars().length > 0) this.host.viewport().showLatest();
      return "live";
    }
    this.host.liveFocus?.().onJumpToPastDate();
    if (view.period === "D") return this.enterDayCutoff(date);
    return this.jumpTo({ date, interval: dayInterval(date), forceMode: isIntraday(view.period) });
  }

  async stepJumpDate(dir: -1 | 1): Promise<{ readonly date: KstDate; readonly outcome: JumpOutcome | "live" | "noop" }> {
    const today = kstDateOf(nowSeconds());
    const view = this.host.view();
    if (!view || this.host.disposed() || this.host.tickReplay().isActive()) return { date: today, outcome: "cancelled" };
    const feed = this.host.feed();
    const mode = feed.mode;
    const bars = this.host.bars();
    if (mode === null) {
      if (view.period === "D") {
        return this.stepDayCutoff(dir, today);
      }
      if (!isIntraday(view.period)) {
        const rightBar = barAtRightEdge(bars, this.rightEdgeT());
        const idx = rightBar ? barIndexAt(bars, rightBar.t) : -1;
        if (dir > 0) {
          if (idx === -1 || idx >= bars.length - 1) return { date: today, outcome: "noop" };
          if (idx + 1 >= bars.length - 1) {
            this.host.viewport().showLatest();
            return { date: today, outcome: "live" };
          }
          const nextBar = bars[idx + 1]!;
          this.host.viewport().showEndingAt(nextBar.t);
          return { date: kstDateOf(nextBar.t), outcome: "moved" };
        }
        if (idx > 0) {
          const prevBar = bars[idx - 1]!;
          this.host.viewport().showEndingAt(prevBar.t);
          return { date: kstDateOf(prevBar.t), outcome: "moved" };
        }
        if (idx === 0) {
          const firstT = bars[0]!.t;
          this.pendingKeep = null;
          this.settlingKeep = null;
          const token = ++this.jumpToken;
          const reached = await this.extendToReach((nextBars) => nextBars.length > 0 && nextBars[0]!.t < firstT, token);
          if (this.host.disposed() || token !== this.jumpToken || reached === "stale") {
            return { date: kstDateOf(firstT), outcome: "cancelled" };
          }
          const currentBars = this.host.bars();
          const newIdx = barIndexAt(currentBars, firstT);
          if (newIdx > 0) {
            const prevBar = currentBars[newIdx - 1]!;
            this.host.viewport().showEndingAt(prevBar.t);
            return { date: kstDateOf(prevBar.t), outcome: "moved" };
          }
          return { date: kstDateOf(firstT), outcome: reached === "failed" ? "failed" : "empty" };
        }
        return { date: today, outcome: "empty" };
      }
      const rightBar = barAtRightEdge(bars, this.rightEdgeT());
      const lastBar = bars.at(-1);
      const atLiveEnd = rightBar === null || lastBar === undefined || rightBar.t >= lastBar.t;
      if (dir > 0) {
        if (atLiveEnd) return { date: today, outcome: "noop" };
        const target = stepTradingWeekday(kstDateOf(rightBar.t), 1);
        if (target >= today) {
          this.host.viewport().showLatest();
          return { date: today, outcome: "live" };
        }
        return { date: target, outcome: await this.jumpToDate(target) };
      }
      const base = atLiveEnd ? today : kstDateOf(rightBar.t);
      const target = stepTradingWeekday(base, -1);
      return { date: target, outcome: await this.jumpToDate(target) };
    }
    const modeDate = mode.date;
    if (dir > 0) {
      const target = stepTradingWeekday(modeDate, 1);
      if (target >= today) {
        this.endJumpMode();
        return { date: today, outcome: "live" };
      }
      return { date: target, outcome: await this.jumpToDate(target) };
    }
    const lastBar = bars.at(-1);
    const lastDate = lastBar ? kstDateOf(lastBar.t) : null;
    const base = !mode.entering && feed.activeDate === modeDate && lastDate !== null && lastDate < modeDate ? lastDate : modeDate;
    const target = stepTradingWeekday(base, -1);
    return { date: target, outcome: await this.jumpToDate(target) };
  }

  private applyDayCutoff(next: DayCutoff | null, fit: "cutoff" | "live"): void {
    const raw = this.host.rawHistory();
    this.dayCutoffState = next === null ? LIVE_DAY_CUTOFF : { kind: "active", cutoff: next };
    if (!raw) {
      this.renderBadge();
      return;
    }
    const prev = this.host.bars();
    const h = this.host.deriveHistory(raw);
    const bars = displayBars(h);
    this.host.setHistory(h);
    this.host.setHoverIndex(null);
    this.host.setFinancialHoverTime(null);
    const addedBar = bars.at(-1);
    const tail = next !== null && addedBar !== undefined && prev.length > 0 && isTailChange(prev, bars, addedBar);
    if (tail) {
      this.host.setBarsRef(bars, false);
      this.host.clearPendingDraw();
      this.host.viewport().silently(() => {
        updateMainBar(this.host.main(), addedBar);
        this.host.compare().realign(bars);
        this.host.exposeBarsToE2e();
        this.host.indicators().advance(h, addedBar, "confirmed");
        this.host.syncFinancials();
        this.host.viewport().showEndingAt(addedBar.t);
      });
      this.host.legendScheduler().requestTailLegendSources(bars.length - 1);
    } else {
      this.host.viewport().silently(() => {
        this.host.setBars(copyDisplayBars(h), true);
        this.host.indicators().reset(h);
        this.host.syncFinancials();
        if (bars.length > 0) {
          if (fit === "live") {
            this.host.viewport().showLatest();
          } else {
            this.host.viewport().showEndingAt(bars[bars.length - 1]!.t);
          }
        }
      });
    }
    if (bars.length > 0) {
      this.commitReady(this.isPastView());
    } else if (this.host.ready() === null) {
      this.host.compare().coverFrom(this.host.legendScheduler().leftT());
      this.host.legendScheduler().renderLegend();
      this.host.onStatus({ kind: "error", error: new ApiRequestError("internal", "받은 봉이 없습니다") });
    }
    this.renderBadge();
  }

  private restoreDayCutoffAfterCancel(previous: DayCutoff | null): void {
    const raw = this.host.rawHistory();
    if (this.host.ready() === null && raw !== null) {
      this.applyDayCutoff(previous, previous !== null ? "cutoff" : "live");
      return;
    }
    this.dayCutoffState = previous !== null ? { kind: "active", cutoff: previous } : LIVE_DAY_CUTOFF;
    if (raw !== null) {
      const next = this.host.deriveHistory(raw);
      if (next !== this.host.history()) {
        this.host.setHistory(next);
        const bars = copyDisplayBars(next);
        this.host.setHoverIndex(null);
        this.host.setFinancialHoverTime(null);
        this.host.viewport().keep(() => {
          this.host.setBars(bars, true);
          this.host.indicators().reset(next);
          this.host.syncFinancials();
        });
        if (bars.length > 0) {
          this.commitReady(this.isPastView());
        }
      }
    }
    this.renderBadge();
  }

  private async enterDayCutoff(date: KstDate): Promise<JumpOutcome> {
    const view = this.host.view();
    if (!view || view.period !== "D" || this.host.disposed() || this.host.tickReplay().isActive()) return "cancelled";
    if (this.dayCutoffState.kind === "pendingLoad" && this.host.rawHistory() === null) return "cancelled";
    const previous = activeCutoffOf(this.dayCutoffState);
    this.preserveMicroOnReset = false;
    this.pendingKeep = null;
    this.settlingKeep = null;
    this.extendingJump = false;
    this.exitingJump = null;
    this.enteringJump = null;
    this.returningToLive = false;
    this.dayCutoffState = previous !== null ? { kind: "active", cutoff: previous } : LIVE_DAY_CUTOFF;
    const token = ++this.jumpToken;
    this.host.feed().cancelEntering();
    const interval = dayInterval(date);
    let rawHistory = this.host.rawHistory();
    let rawBars = rawHistory ? displayBars(rawHistory) : [];
    let end = lastBarBefore(rawBars, interval);
    if (end === null) {
      if (!rawHistory || rawHistory.nextBefore === null) {
        this.restoreDayCutoffAfterCancel(previous);
        return "empty";
      }
      this.dayCutoffState = { kind: "entering", date, previous };
      this.renderBadge();
      const reached = await this.extendToReach((bars) => lastBarBefore(bars, interval) !== null, token, true);
      if (this.host.disposed() || token !== this.jumpToken || reached === "stale") {
        if (token === this.jumpToken) {
          this.restoreDayCutoffAfterCancel(previous);
        }
        return "cancelled";
      }
      rawHistory = this.host.rawHistory();
      rawBars = rawHistory ? displayBars(rawHistory) : [];
      end = lastBarBefore(rawBars, interval);
      if (end === null) {
        this.restoreDayCutoffAfterCancel(previous);
        return reached === "failed" ? "failed" : "empty";
      }
    }
    const cutoff = cutoffAt(rawBars, date);
    if (!cutoff) {
      this.restoreDayCutoffAfterCancel(previous);
      return "empty";
    }
    this.applyDayCutoff(cutoff, "cutoff");
    return end.inInterval ? "moved" : "previous";
  }

  private async settlePendingDayCutoff(date: KstDate, token: number): Promise<void> {
    this.dayCutoffState = { kind: "entering", date, previous: null };
    this.renderBadge();
    const interval = dayInterval(date);
    const reached = await this.extendToReach((bars) => lastBarBefore(bars, interval) !== null, token, true);
    if (this.host.disposed() || token !== this.jumpToken || reached === "stale") {
      if (token === this.jumpToken) {
        this.restoreDayCutoffAfterCancel(null);
      }
      return;
    }
    const rawHistory = this.host.rawHistory();
    const rawBars = rawHistory ? displayBars(rawHistory) : [];
    const end = lastBarBefore(rawBars, interval);
    const cutoff = cutoffAt(rawBars, date);
    if (cutoff !== null && end !== null) {
      this.applyDayCutoff(cutoff, "cutoff");
      if (!end.inInterval) {
        const notice = periodKeepNotice("previous", date, "D");
        if (notice) this.host.onNotice?.(notice);
      }
      return;
    }
    const notice = periodKeepNotice(reached === "failed" ? "failed" : "empty", date, "D");
    if (notice) this.host.onNotice?.(notice);
    this.applyDayCutoff(null, "live");
  }

  private async stepDayCutoff(dir: -1 | 1, today: KstDate): Promise<{ readonly date: KstDate; readonly outcome: JumpOutcome | "live" | "noop" }> {
    if (this.dayCutoffState.kind === "pendingLoad") {
      return { date: this.dayCutoffState.date, outcome: "cancelled" };
    }
    const entering = enteringDateOf(this.dayCutoffState);
    if (entering !== null) {
      const target = stepTradingWeekday(entering, dir);
      if (dir > 0 && target >= today) {
        this.endJumpMode();
        return { date: today, outcome: "live" };
      }
      return { date: target, outcome: await this.enterDayCutoff(target) };
    }
    const rawHistory = this.host.rawHistory();
    const raw = rawHistory ? displayBars(rawHistory) : [];
    if (raw.length === 0) return { date: today, outcome: "empty" };
    const bars = this.host.bars();
    if (activeCutoffOf(this.dayCutoffState) === null) {
      const rightBar = barAtRightEdge(bars, this.rightEdgeT());
      const lastBar = raw[raw.length - 1]!;
      const atLiveEnd = rightBar === null || rightBar.t >= lastBar.t;
      if (dir > 0 && atLiveEnd) return { date: today, outcome: "noop" };
      const anchorCut = atLiveEnd
        ? raw
        : raw.slice(0, Math.max(0, barIndexAt(raw, rightBar.t) + 1));
      return this.applyStepDayCutoff(raw, anchorCut, dir, today);
    }
    return this.applyStepDayCutoff(raw, bars, dir, today);
  }

  private async applyStepDayCutoff(
    raw: readonly Bar[],
    cut: readonly Bar[],
    dir: -1 | 1,
    today: KstDate,
  ): Promise<{ readonly date: KstDate; readonly outcome: JumpOutcome | "live" | "noop" }> {
    const step = stepCutoff(raw, cut, dir, today);
    const activeCutoff = activeCutoffOf(this.dayCutoffState);
    if (step.kind === "live") {
      if (activeCutoff !== null) {
        this.endJumpMode();
      } else {
        this.host.viewport().showLatest();
      }
      return { date: today, outcome: "live" };
    }
    if (step.kind === "moved") {
      this.jumpToken++;
      this.pendingKeep = null;
      this.settlingKeep = null;
      this.extendingJump = false;
      this.applyDayCutoff(step.cutoff, "cutoff");
      return { date: step.cutoff.date, outcome: "moved" };
    }
    const firstBar = cut[0] ?? raw[0];
    if (!firstBar) return { date: today, outcome: "empty" };
    const firstT = firstBar.t;
    const firstDate = kstDateOf(firstT);
    this.pendingKeep = null;
    this.settlingKeep = null;
    if (activeCutoff === null) {
      this.dayCutoffState = { kind: "entering", date: stepTradingWeekday(firstDate, -1), previous: null };
    }
    const token = ++this.jumpToken;
    const reached = await this.extendToReach((bars) => bars.length > 0 && bars[0]!.t < firstT, token, true);
    if (this.host.disposed() || token !== this.jumpToken || reached === "stale") {
      if (token === this.jumpToken) {
        this.restoreDayCutoffAfterCancel(activeCutoff);
      }
      return { date: firstDate, outcome: "cancelled" };
    }
    const rawHistory = this.host.rawHistory();
    const updatedRaw = rawHistory ? displayBars(rawHistory) : [];
    const newIdx = barIndexAt(updatedRaw, firstT);
    if (newIdx > 0) {
      const prevBar = updatedRaw[newIdx - 1]!;
      const prevDate = kstDateOf(prevBar.t);
      this.applyDayCutoff({ date: prevDate, end: dayInterval(prevDate).end }, "cutoff");
      return { date: prevDate, outcome: "moved" };
    }
    this.restoreDayCutoffAfterCancel(activeCutoff);
    return { date: firstDate, outcome: reached === "failed" ? "failed" : "empty" };
  }

  extendLiveOlderUntil(reaches: (bars: readonly Bar[]) => boolean): Promise<"reached" | "exhausted" | "failed" | "stale"> {
    return this.olderUntilCapped(reaches, false);
  }

  private olderUntilCapped(reaches: (bars: readonly Bar[]) => boolean, raw = false) {
    let checks = 0;
    return this.host.feed().olderUntil((history) => {
      if (reaches(displayBars(raw ? history : this.host.deriveHistory(history)))) return true;
      if (history.nextBefore === null) return false;
      checks += 1;
      return checks > MAX_JUMP_PRESERVE_PAGES;
    });
  }

  private async extendToReach(reaches: (bars: readonly Bar[]) => boolean, token: number, raw = false): Promise<"reached" | "exhausted" | "failed" | "stale"> {
    const rawHistory = this.host.rawHistory();
    const held = raw ? (rawHistory ? displayBars(rawHistory) : []) : this.host.bars();
    if (reaches(held)) return "reached";
    this.extendingJump = true;
    if (this.host.ready() === null) this.host.onStatus({ kind: "loading" });
    this.renderBadge();
    try {
      const reached = await this.olderUntilCapped(reaches, raw);
      if (this.host.disposed() || token !== this.jumpToken) return "stale";
      return reached;
    } finally {
      if (token === this.jumpToken) {
        this.extendingJump = false;
        this.renderBadge();
      }
    }
  }

  private async moveTo(request: JumpRequest, token: number, liveExtend = false): Promise<JumpOutcome> {
    const view = this.host.view();
    if (!view || this.host.disposed() || token !== this.jumpToken) return "cancelled";
    const today = kstDateOf(nowSeconds());
    const feed = this.host.feed();
    const modeDate = feed.activeDate;
    const held = jumpHeld({ bars: this.host.bars(), interval: request.interval, date: request.date, modeDate });
    const route = jumpRoute({ period: view.period, date: request.date, today, held, modeDate, forceMode: request.forceMode, liveExtend });
    if (route === "mode") {
      const pending = { date: request.date, interval: request.interval, forceMode: Boolean(request.forceMode) };
      this.enteringJump = pending;
      const entry = await feed.enterMode(request.date);
      if (entry !== "entered") {
        if (this.enteringJump === pending) this.enteringJump = null;
        return entry;
      }
      if (this.host.disposed() || token !== this.jumpToken) return "cancelled";
      const reached = await this.extendToReach((bars) => lastBarBefore(bars, request.interval) !== null, token);
      if (reached === "stale" || token !== this.jumpToken) return "cancelled";
      if (lastBarBefore(this.host.bars(), request.interval) === null) return reached === "failed" ? "failed" : "empty";
    } else {
      if (route === "view" && request.date >= today && modeDate !== null) {
        this.exitingJump = token;
        this.host.setReady(null);
        this.host.onStatus({ kind: "loading" });
        const exit = await feed.endMode();
        if (this.exitingJump === token) this.exitingJump = null;
        if (this.host.disposed() || token !== this.jumpToken || exit === "cancelled") return "cancelled";
        if (exit === "failed") return "failed";
      }
      const reaches = route === "extend"
        ? (bars: readonly Bar[]) => lastBarBefore(bars, request.interval) !== null
        : request.date >= today
          ? (bars: readonly Bar[]) => (bars[0]?.t ?? Infinity) <= request.interval.start
          : null;
      if (reaches) {
        const reached = await this.extendToReach(reaches, token);
        if (reached === "stale" || token !== this.jumpToken) return "cancelled";
        if (lastBarBefore(this.host.bars(), request.interval) === null) return reached === "failed" ? "failed" : "empty";
      }
    }
    if (feed.activeDate === request.date) this.jumpInterval = request.interval;
    const outcome = this.endingOutcome(request.interval);
    if (outcome === "empty") return outcome;
    const bars = this.host.bars();
    const end = lastBarBefore(bars, request.interval, view.period);
    if (end) this.host.viewport().showEndingAt(bars[end.index]!.t);
    return outcome;
  }

  commitReady(isJumpMode: boolean): void {
    const bars = this.host.bars();
    const latest = bars[bars.length - 1];
    const history = this.host.history();
    if (!latest || !history) return;
    this.publishReady({
      kind: "ready",
      latest,
      prev: bars[bars.length - 2] ?? null,
      isCurrent: !isJumpMode && history.current !== null && latest.t === history.current.t,
      olderError: null,
      olderLoading: false,
      historyEnd: null,
    });
    this.host.compare().coverFrom(this.host.legendScheduler().leftT());
    this.host.legendScheduler().renderLegend();
    this.updateHistoryEnd();
    this.host.notifyViewport();
  }

  publishReady(ready: ReadyStatus): void {
    this.host.setReady(ready);
    this.host.onStatus(ready);
    this.olderFill.coverNextFrame();
  }

  private cappedNoticeAction(keep: PeriodKeepAnchor): NoticeAction | undefined {
    const view = this.host.view();
    if (!view || keep.date >= kstDateOf(nowSeconds()) || !isIntraday(this.host.period())) return undefined;
    const { symbol, venue } = view;
    return {
      label: `${keep.date}로 이동`,
      run: () => {
        const current = this.host.view();
        if (this.host.disposed() || this.host.tickReplay().isActive()) return;
        if (!current || current.symbol !== symbol || current.venue !== venue || !isIntraday(current.period)) return;
        void this.jumpTo({ date: keep.date, interval: keep.interval, forceMode: true }).then((next) => {
          if (this.host.disposed() || next === "moved" || next === "cancelled") return;
          const fallback = periodKeepNotice(next, keep.date, this.host.period());
          if (fallback) this.host.onNotice?.(fallback);
        });
      },
    };
  }

  private fallbackPendingKeep(keep: PeriodKeepAnchor, outcome: KeepFallback): void {
    this.pendingKeep = null;
    this.jumpInterval = null;
    if (outcome === "capped") {
      this.host.onNotice?.(periodKeepCappedNotice(keep.date, this.host.period()), this.cappedNoticeAction(keep));
    } else {
      const notice = periodKeepNotice(outcome, keep.date, this.host.period());
      if (notice) this.host.onNotice?.(notice);
    }
    const feed = this.host.feed();
    if (feed.activeDate !== null) {
      this.returningToLive = true;
      this.host.setReady(null);
      this.host.onStatus({ kind: "loading" });
      void feed.endMode();
      return;
    }
    if (this.host.bars().length > 0) {
      this.host.viewport().showLatest();
      this.commitReady(false);
      return;
    }
    this.host.compare().coverFrom(this.host.legendScheduler().leftT());
    this.host.legendScheduler().renderLegend();
    this.host.setReady(null);
    this.host.onStatus({ kind: "error", error: new ApiRequestError("internal", "받은 봉이 없습니다") });
  }

  private async settleKeep(keep: PendingKeep, token: number): Promise<void> {
    this.settlingKeep = keep;
    try {
      const outcome = await this.moveTo({ date: keep.date, interval: keep.interval }, token, keep.liveExtend);
      if (this.host.disposed() || token !== this.jumpToken || outcome === "cancelled") return;
      if (outcome === "empty" || outcome === "failed") {
        const fallback: KeepFallback = outcome === "empty" && keep.liveExtend && this.host.history()?.nextBefore !== null
          ? "capped"
          : outcome;
        this.fallbackPendingKeep(keep, fallback);
        return;
      }
      const notice = periodKeepNotice(outcome, keep.date, this.host.period());
      if (notice) this.host.onNotice?.(notice);
      this.commitReady(this.isPastView());
    } finally {
      if (token === this.jumpToken) {
        this.settlingKeep = null;
        this.extendingJump = false;
        this.renderBadge();
      }
    }
  }

  private endingOutcome(interval: BarInterval): JumpOutcome {
    const end = lastBarBefore(this.host.bars(), interval, this.host.period());
    return end === null ? "empty" : end.inInterval ? "moved" : "previous";
  }

  onReset(raw: History): void {
    const keepsView = this.keepsViewOnReset();
    const preserveMicro = this.preserveMicroOnReset;
    this.reloadingShownBars = false;
    this.preserveMicroOnReset = false;
    this.clearReturningToLive();
    this.host.setRawHistory(raw);
    if (this.host.tickReplay().onReset(raw)) return;
    const fromExitingJump = this.exitingJump !== null && this.exitingJump === this.jumpToken;
    if (fromExitingJump) this.exitingJump = null;
    const pendingDayCutoff = this.dayCutoffState.kind === "pendingLoad" ? this.dayCutoffState.date : null;
    if (pendingDayCutoff !== null) this.dayCutoffState = LIVE_DAY_CUTOFF;
    const pendingKeep = this.pendingKeep;
    this.pendingKeep = null;
    this.host.viewport().cancelWaitingEnd();
    if (pendingDayCutoff !== null && this.host.view()?.period === "D") {
      this.host.setHoverIndex(null);
      this.host.setFinancialHoverTime(null);
      this.host.setRealtimeSeen(false);
      const rawBars = displayBars(raw);
      if (rawBars.length > 0) {
        const cutoff = cutoffAt(rawBars, pendingDayCutoff);
        if (cutoff !== null) {
          const end = lastBarBefore(rawBars, dayInterval(pendingDayCutoff));
          this.applyDayCutoff(cutoff, "cutoff");
          if (end && !end.inInterval) {
            const notice = periodKeepNotice("previous", pendingDayCutoff, "D");
            if (notice) this.host.onNotice?.(notice);
          }
          return;
        }
        if (raw.nextBefore !== null) {
          this.dayCutoffState = { kind: "entering", date: pendingDayCutoff, previous: null };
          this.host.setReady(null);
          this.host.onStatus({ kind: "loading" });
          void this.settlePendingDayCutoff(pendingDayCutoff, this.jumpToken);
          return;
        }
        const notice = periodKeepNotice("empty", pendingDayCutoff, "D");
        if (notice) this.host.onNotice?.(notice);
      }
    }
    this.host.savedMode().consumeReplace();
    const h = this.host.deriveHistory(raw);
    this.host.setHistory(h);
    this.host.setHoverIndex(null);
    this.host.setFinancialHoverTime(null);
    this.host.setRealtimeSeen(false);
    const bars = copyDisplayBars(h);
    const applyBars = (): void => {
      this.host.setBars(bars, true);
      this.host.indicators().reset(h, preserveMicro);
      this.host.syncFinancials();
    };
    const liveFocus = this.host.liveFocus?.();
    const pendingLiveFocus = !keepsView && pendingKeep === null && !fromExitingJump && bars.length > 0 && liveFocus?.hasPendingFocus() === true;
    if (keepsView && bars.length > 0) {
      this.host.viewport().reload(applyBars);
      this.olderFill.coverNextFrame();
    } else {
      this.host.viewport().silently(() => {
        applyBars();
        if (bars.length > 0 && pendingKeep === null && !fromExitingJump && !pendingLiveFocus) this.host.viewport().showLatest();
      });
    }
    if (fromExitingJump) {
      this.host.setReady(null);
      return;
    }
    const latest = bars[bars.length - 1];
    const activeCutoff = activeCutoffOf(this.dayCutoffState);
    if (latest) {
      if (pendingKeep !== null) {
        this.host.setReady(null);
        this.host.onStatus({ kind: "loading" });
        void this.settleKeep(pendingKeep, this.jumpToken);
        return;
      }
      if (pendingLiveFocus) {
        liveFocus?.onLiveBarsLoaded();
        return;
      }
      this.commitReady(this.isPastView());
      this.renderBadge();
    } else if (activeCutoff !== null && h.nextBefore !== null) {
      this.dayCutoffState = { kind: "entering", date: activeCutoff.date, previous: null };
      this.host.setReady(null);
      this.host.onStatus({ kind: "loading" });
      void this.settlePendingDayCutoff(activeCutoff.date, this.jumpToken);
    } else if (this.host.regularFilterActive() && h.nextBefore !== null) {
      this.pendingKeep = pendingKeep;
      this.host.setReady(null);
      this.host.onStatus({ kind: "loading" });
      this.host.feed().needOlder();
    } else {
      this.dayCutoffState = LIVE_DAY_CUTOFF;
      this.renderBadge();
      this.host.compare().coverFrom(this.host.legendScheduler().leftT());
      this.host.legendScheduler().renderLegend();
      this.host.setReady(null);
      this.host.onStatus({ kind: "error", error: new ApiRequestError("internal", "받은 봉이 없습니다") });
    }
  }

  onJumpEntered(raw: History): void {
    this.preserveMicroOnReset = false;
    this.clearReturningToLive();
    this.host.setRawHistory(raw);
    const feed = this.host.feed();
    if (this.host.tickReplay().isActive()) {
      if (this.enteringJump !== null && this.enteringJump.date === feed.activeDate && feed.mode?.entering !== true) {
        this.jumpInterval = this.enteringJump.interval;
        this.enteringJump = null;
      }
      this.host.tickReplay().onJumpEntered(raw, this.jumpInterval);
      return;
    }
    const fromEnterMode = this.enteringJump !== null && this.enteringJump.date === feed.activeDate && feed.mode?.entering !== true;
    if (fromEnterMode) {
      this.jumpInterval = this.enteringJump!.interval;
      this.enteringJump = null;
    }
    const pendingKeep = this.pendingKeep;
    this.pendingKeep = null;
    this.host.viewport().release();
    this.host.setRawHistory(raw);
    const h = this.host.deriveHistory(raw);
    this.host.setHistory(h);
    this.host.setHoverIndex(null);
    this.host.setFinancialHoverTime(null);
    this.host.setRealtimeSeen(false);
    this.host.syncMicroFeeds();
    const bars = copyDisplayBars(h);
    this.host.viewport().silently(() => {
      this.host.setBars(bars, true);
      this.host.indicators().reset(h);
    });
    if (fromEnterMode) {
      this.host.setReady(null);
      return;
    }
    const latest = bars[bars.length - 1];
    if (latest) {
      if (pendingKeep !== null) {
        this.host.setReady(null);
        this.extendingJump = true;
        this.host.onStatus({ kind: "loading" });
        this.renderBadge();
        void this.settleKeep(pendingKeep, this.jumpToken);
        return;
      }
      const end = this.jumpInterval ? lastBarBefore(bars, this.jumpInterval) : null;
      if (end === null && this.jumpInterval !== null && h.nextBefore !== null) {
        this.startJumpExtend(this.jumpInterval);
      } else {
        this.publishReady({ kind: "ready", latest, prev: bars[bars.length - 2] ?? null, isCurrent: false, olderError: null, olderLoading: false, historyEnd: null });
        if (end) this.host.viewport().showEndingAt(bars[end.index]!.t);
        else this.host.viewport().showLatest();
        if (feed.activeDate !== null) this.renderBadge();
      }
    } else if (this.host.regularFilterActive() && h.nextBefore !== null) {
      this.pendingKeep = pendingKeep;
      this.host.setReady(null);
      this.host.onStatus({ kind: "loading" });
      feed.needOlder();
    } else if (pendingKeep !== null) {
      this.fallbackPendingKeep(pendingKeep, "empty");
      return;
    } else {
      this.host.setReady(null);
      this.host.onStatus({ kind: "error", error: new ApiRequestError("internal", "받은 봉이 없습니다") });
    }
    this.host.compare().coverFrom(this.host.legendScheduler().leftT());
    this.host.legendScheduler().renderLegend();
    this.updateHistoryEnd();
    this.host.notifyViewport();
  }

  private startJumpExtend(target: BarInterval): void {
    this.host.setReady(null);
    this.extendingJump = true;
    this.host.onStatus({ kind: "loading" });
    this.renderBadge();
    void this.extendJumpToInterval(target, this.jumpToken);
  }

  private async extendJumpToInterval(target: BarInterval, token: number): Promise<void> {
    try {
      const reached = await this.olderUntilCapped((bars) => lastBarBefore(bars, target) !== null);
      if (this.host.disposed() || token !== this.jumpToken || reached === "stale" || this.host.feed().activeDate === null) return;
      const bars = this.host.bars();
      const latest = bars[bars.length - 1];
      if (!latest) return;
      const end = lastBarBefore(bars, target);
      if (end) this.host.viewport().showEndingAt(bars[end.index]!.t);
      else this.host.viewport().showLatest();
      this.commitReady(true);
    } finally {
      if (token === this.jumpToken) {
        this.extendingJump = false;
        this.renderBadge();
      }
    }
  }

  onModeChanged(): void {
    if (this.host.feed().mode === null) {
      this.jumpInterval = null;
      this.enteringJump = null;
      this.extendingJump = false;
    }
    this.host.syncCompare();
    this.host.syncMicroFeeds();
    this.renderBadge();
  }

  renderBadge(): void {
    const feed = this.host.feed();
    const mode = feed.mode;
    const view = this.host.view();
    let next: JumpBadgeState | null = null;
    if (view !== null && !this.host.tickReplay().isActive()) {
      const enteringDay = enteringDateOf(this.dayCutoffState);
      const activeCutoff = activeCutoffOf(this.dayCutoffState);
      const bars = this.host.bars();
      if (mode !== null) {
        const rightBar = !mode.entering && feed.activeDate !== null && bars.length > 0
          ? barAtRightEdge(bars, this.rightEdgeT())
          : null;
        next = {
          date: mode.date,
          viewingDate: rightBar ? kstDateOf(rightBar.t) : null,
          receiving: mode.entering || this.extendingJump || this.host.ready()?.olderLoading === true,
          returningToLive: this.returningToLive,
          unadjustedDays: mode.unadjustedDays,
          compareHidden: feed.activeDate !== null && compareEntries(view).length > 0,
        };
      } else if (enteringDay !== null) {
        next = {
          date: enteringDay,
          viewingDate: null,
          receiving: true,
          returningToLive: false,
          unadjustedDays: [],
          compareHidden: false,
        };
      } else if (activeCutoff !== null) {
        const rightBar = bars.length > 0 ? barAtRightEdge(bars, this.rightEdgeT()) : null;
        next = {
          date: activeCutoff.date,
          viewingDate: rightBar ? kstDateOf(rightBar.t) : null,
          receiving: this.extendingJump || this.host.ready()?.olderLoading === true,
          returningToLive: false,
          unadjustedDays: [],
          compareHidden: false,
        };
      } else if (this.returningToLive && this.lastJumpBadge !== null) {
        next = { ...this.lastJumpBadge, receiving: false, returningToLive: true };
      }
    }
    if (jumpBadgeEqual(this.lastJumpBadge, next)) return;
    this.lastJumpBadge = next;
    this.host.onJumpBadge?.(next);
  }

  onPrepended(raw: History, added: number, more = false): void {
    this.host.setRawHistory(raw);
    if (added > 0) this.olderFill.coverNextFrame();
    if (this.host.tickReplay().onPrepended(raw, added, more)) return;
    if (this.dayCutoffState.kind === "pendingLoad" || this.dayCutoffState.kind === "entering") {
      return;
    }
    const extendingLiveFocus = this.host.liveFocus?.().isExtending() === true;
    const wasLoadingEmpty = this.host.ready() === null && (this.host.bars().length === 0 || this.pendingKeep !== null || extendingLiveFocus);
    const prevLen = this.host.bars().length;
    const h = this.host.deriveHistory(raw);
    this.host.setHistory(h);
    const bars = copyDisplayBars(h);
    if (bars.length > prevLen) this.host.viewport().clearSoughtPast();
    if (wasLoadingEmpty) {
      if (this.enteringJump !== null) return;
      if (this.extendingJump || extendingLiveFocus) {
        if (bars.length > 0) {
          this.host.viewport().silently(() => {
            this.host.setBars(bars, true);
            this.host.indicators().reset(h);
          });
        }
        return;
      }
      const pendingKeep = this.pendingKeep;
      const latest = bars[bars.length - 1];
      if (latest) {
        this.pendingKeep = null;
        this.host.viewport().silently(() => {
          this.host.setBars(bars, true);
          this.host.indicators().reset(h);
        });
        if (pendingKeep !== null) {
          this.host.setReady(null);
          this.host.onStatus({ kind: "loading" });
          void this.settleKeep(pendingKeep, this.jumpToken);
          return;
        }
        const inJumpMode = this.host.feed().activeDate !== null;
        const end = inJumpMode && this.jumpInterval !== null ? lastBarBefore(bars, this.jumpInterval) : null;
        if (inJumpMode && this.jumpInterval !== null && end === null && h.nextBefore !== null) {
          this.startJumpExtend(this.jumpInterval);
          return;
        }
        if (end === null) this.host.viewport().silently(() => this.host.viewport().showLatest());
        this.publishReady({
          kind: "ready",
          latest,
          prev: bars[bars.length - 2] ?? null,
          isCurrent: !inJumpMode && h.current !== null && latest.t === h.current.t,
          olderError: null,
          olderLoading: false,
          historyEnd: null,
        });
        if (end) this.host.viewport().showEndingAt(bars[end.index]!.t);
        if (inJumpMode) this.renderBadge();
        this.host.compare().coverFrom(this.host.legendScheduler().leftT());
        this.host.legendScheduler().renderLegend();
        this.updateHistoryEnd();
      } else if (added > 0 && h.nextBefore !== null) {
        this.host.feed().needOlder();
      } else if (pendingKeep !== null) {
        this.fallbackPendingKeep(pendingKeep, "empty");
      } else {
        this.host.onStatus({ kind: "error", error: new ApiRequestError("internal", "받은 봉이 없습니다") });
      }
      return;
    }
    if (!more) this.hideOlderLoading();
    if (added === 0) return this.updateHistoryEnd();
    if (bars.length === prevLen) return this.updateHistoryEnd();
    this.host.viewport().keep(() => {
      this.host.setBars(bars, true);
      this.host.indicators().prepend(h);
    });
    const hoverTime = this.host.financialHoverTime();
    if (hoverTime !== null) this.host.setHoverIndex(barIndexAt(this.host.bars(), hoverTime));
    this.host.compare().coverFrom(this.host.legendScheduler().leftT());
    this.host.legendScheduler().renderLegend();
    this.updateHistoryEnd();
    this.host.notifyViewport();
  }

  ensureOlderCover(): void {
    if (this.host.disposed() || this.host.el.clientWidth === 0) return;
    if (this.enteringJump !== null || this.extendingJump || this.settlingKeep !== null || this.host.liveFocus?.().isExtending()) return;
    if (this.dayCutoffState.kind === "pendingLoad" || this.dayCutoffState.kind === "entering") return;
    const tickReplay = this.host.tickReplay();
    if (tickReplay.isActive() && !tickReplay.canLoadPrior()) return;
    const nextBefore = this.host.history()?.nextBefore;
    this.host.feed().fillOlder(olderCover({
      scale: this.host.chart().timeScale(),
      bars: this.host.bars(),
      hasOlder: nextBefore !== null && nextBefore !== undefined,
    }));
  }

  hideOlderLoading(): void {
    this.olderFill.cancelLoading();
    this.patchReady({ olderLoading: false });
  }

  private patchReady(patch: Partial<Pick<ReadyStatus, "olderError" | "olderLoading" | "historyEnd" | "refreshError">>): void {
    const ready = this.host.ready();
    if (!ready) return;
    const next = { ...ready, ...patch };
    this.host.setReady(next);
    this.host.onStatus(next);
    this.renderBadge();
  }

  updateHistoryEnd(): void {
    const ready = this.host.ready();
    const view = this.host.view();
    if (!ready || !view) return;
    const r = this.host.chart().timeScale().getVisibleLogicalRange();
    const tickReplay = this.host.tickReplay();
    const canHitEnd = !tickReplay.isActive() || tickReplay.canLoadPrior();
    const reached = this.host.viewport().soughtPast && canHitEnd && this.host.history()?.nextBefore === null && r !== null && r.from < 0.5;
    const end: HistoryEnd | null = !reached ? null : isIntraday(view.period) ? "intraday" : "longer";
    if (end !== ready.historyEnd) this.patchReady({ historyEnd: end });
  }

  onFailed(error: ApiRequestError, clearRaw = true): void {
    this.preserveMicroOnReset = false;
    const wasExitingJump = this.exitingJump !== null;
    const leavingJump = this.clearReturningToLive() || wasExitingJump;
    if (this.host.tickReplay().onFailed(error)) return;
    if (this.pendingKeep !== null && this.host.feed().activeDate !== null) {
      this.fallbackPendingKeep(this.pendingKeep, "failed");
      return;
    }
    if (this.host.savedMode().replaceFailed()) return;
    if (clearRaw && !leavingJump && this.keepsShownBars(error)) {
      this.keepShownBars(error);
      return;
    }
    this.dayCutoffState = LIVE_DAY_CUTOFF;
    this.pendingKeep = null;
    this.jumpInterval = null;
    this.host.viewport().release();
    this.host.setReady(null);
    if (clearRaw) this.host.setRawHistory(null);
    this.host.setHistory(null);
    this.host.setBars([]);
    this.host.indicators().clear();
    this.renderBadge();
    this.host.legendScheduler().renderLegend();
    this.host.onStatus({ kind: "error", error });
  }

  private keepsShownBars(error: ApiRequestError): boolean {
    return this.pendingKeep === null && this.host.feed().activeDate === null && this.host.history() !== null && this.host.bars().length > 0 && error.code !== "unknown_symbol";
  }

  private keepShownBars(error: ApiRequestError): void {
    const bars = this.host.bars();
    const latest = bars[bars.length - 1]!;
    const next: ReadyStatus = {
      kind: "ready",
      latest,
      prev: bars[bars.length - 2] ?? null,
      isCurrent: false,
      olderError: null,
      olderLoading: false,
      historyEnd: this.host.ready()?.historyEnd ?? null,
      refreshError: error,
    };
    this.host.setReady(next);
    this.host.onStatus(next);
    this.renderBadge();
  }
}
