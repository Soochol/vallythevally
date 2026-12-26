import type { IChartApi } from "lightweight-charts";
import type { Bar } from "../api/generated/Bar";
import type { Period } from "../api/generated/Period";
import type { Quote } from "../api/generated/Quote";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { isIndexCode } from "../lib/symbol";
import type { History } from "./barFeed";
import type { AxisSizer } from "./axisSizer";
import type { CellView } from "./chartTypes";
import { type CompareEntry, CompareLayer } from "./compare";
import type { CompareLegend } from "./compareLegend";
import type { IndicatorLayer } from "./indicators/layer";
import type { IndicatorLegend, PaneBounds } from "./indicators/legendRows";
import { chartPanels } from "./indicators/shown";
import type { Legend, LegendBar } from "./legend";
import type { PanelControls } from "./panelControls";
import { chartTimeProjection } from "./timeAxis";

export function compareEntries(view: CellView): CompareEntry[] {
  return view.settings.compare.flatMap((code, i) =>
    code === view.symbol ? [] : [{ code, slot: (i + 1) as CompareEntry["slot"], name: view.compareNames?.[code] ?? code }],
  );
}

export interface LegendSchedulerHost {
  readonly el: HTMLElement;
  readonly chart: () => IChartApi;
  readonly axisSizer: () => AxisSizer;
  readonly legend: () => Legend;
  readonly indicatorLegend: () => IndicatorLegend;
  readonly compareLegend: () => CompareLegend;
  readonly panelControls: () => PanelControls;
  readonly indicators: () => IndicatorLayer;
  readonly compare: () => CompareLayer;
  readonly view: () => CellView | null;
  readonly period: () => Period;
  readonly bars: () => readonly Bar[];
  readonly history: () => History | null;
  readonly hoverIndex: () => number | null;
  readonly expectedQuote: () => Quote | null;
  readonly quotePreviousClose: () => number | null;
  readonly defaultLegendIndex?: () => number;
  readonly isFutureBar?: (t: UnixSeconds) => boolean;
  readonly financialHoverTime: () => number | null;
  readonly realtimeSeen: () => boolean;
  readonly disposed: () => boolean;
  readonly notifyHoverBar: () => void;
  readonly drawFrame: (time: number) => void;
  readonly notifyDrawingTargets: () => void;
  readonly notifyViewport: () => void;
}

interface LaidOutBars {
  readonly view: CellView;
  readonly first: Bar;
  readonly lastT: UnixSeconds;
  readonly count: number;
  readonly future: boolean;
}

export class LegendScheduler {
  private pendingPaneLayout: { panes: PaneBounds[]; axisWidth: number } | null = null;
  private indicatorRowsDirty = true;
  private lastIndicatorRowTime: UnixSeconds | null = null;
  private pendingBase: "full" | number | null = "full";
  private readonly pendingLegendSources = new Set<"indicators" | "compare">(["indicators", "compare"]);
  private legendLeftT: UnixSeconds | null = null;
  private laidOut: LaidOutBars | null = null;
  private frame: number | null = null;
  private legendFrame: number | null = null;
  private paneLayoutDirty = true;
  private lastAxisWidth = -1;
  private lastPaneHeights: number[] = [];
  private lastNotifiedPaneBounds: PaneBounds[] = [];
  private active = true;
  private dirtyWhileInactive = false;

  constructor(private readonly host: LegendSchedulerHost) {}

  isActive(): boolean {
    return this.active;
  }

  markPaneLayoutDirty(): void {
    this.paneLayoutDirty = true;
  }

  firstNotifiedPaneBounds(): PaneBounds | undefined {
    return this.lastNotifiedPaneBounds[0];
  }

  setActive(active: boolean): boolean {
    if (this.active === active) return false;
    this.active = active;
    this.host.legend().setActive(active);
    this.host.indicators().setActive(active);
    if (!active) {
      this.host.indicatorLegend().closeFold();
      if (this.frame !== null) {
        cancelAnimationFrame(this.frame);
        this.frame = null;
        this.dirtyWhileInactive = true;
      }
      if (this.legendFrame !== null) {
        cancelAnimationFrame(this.legendFrame);
        this.legendFrame = null;
        this.dirtyWhileInactive = true;
      }
      return false;
    }
    if (this.dirtyWhileInactive) {
      this.dirtyWhileInactive = false;
      this.scheduleFrame();
    }
    return true;
  }

  dispose(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.cancelLegendFrame();
  }

  scheduleFrame(): void {
    this.cancelLegendFrame();
    if (this.host.disposed()) return;
    if (!this.active) {
      this.dirtyWhileInactive = true;
      return;
    }
    if (this.frame !== null) return;
    this.frame = requestAnimationFrame((time) => {
      this.frame = null;
      this.host.drawFrame(time);
    });
  }

  scheduleLegendPaint(): void {
    if (this.host.disposed()) return;
    if (!this.active) {
      this.dirtyWhileInactive = true;
      return;
    }
    if (this.frame !== null || this.legendFrame !== null) return;
    this.legendFrame = requestAnimationFrame(() => {
      this.legendFrame = null;
      this.paintLegend();
    });
  }

  cancelLegendFrame(): void {
    if (this.legendFrame === null) return;
    cancelAnimationFrame(this.legendFrame);
    this.legendFrame = null;
  }

  paneBounds(): PaneBounds[] {
    const top = this.host.el.getBoundingClientRect().top;
    return this.host.chart().panes().map((p) => ({ top: (p.getHTMLElement()?.getBoundingClientRect().top ?? top) - top, height: p.getHeight() }));
  }

  /** Lightweight Charts는 % 축의 0%를 `floor(보이는 논리 범위 왼쪽)` 자리의 봉으로 잡는다. */
  leftT(): UnixSeconds | null {
    const chart = this.host.chart();
    const r = chart.timeScale().getVisibleLogicalRange();
    const n = this.host.bars().length;
    if (!r || n === 0) return null;
    return chartTimeProjection(chart.timeScale(), this.host.period()).toTime(Math.max(0, Math.floor(r.from)));
  }

  requestLegendSources(...sources: ("base" | "indicators" | "compare")[]): void {
    for (const source of sources) {
      if (source === "base") this.pendingBase = "full";
      else this.pendingLegendSources.add(source);
      if (source === "indicators") this.indicatorRowsDirty = true;
    }
    this.scheduleFrame();
  }

  requestTailLegendSources(from: number): void {
    if (this.pendingBase !== "full") {
      this.pendingBase = this.pendingBase === null ? from : Math.min(this.pendingBase, from);
    }
    this.pendingLegendSources.add("indicators");
    this.indicatorRowsDirty = true;
    this.pendingLegendSources.add("compare");
    this.scheduleFrame();
  }

  private legendBarAt(view: CellView, index: number): LegendBar {
    const bars = this.host.bars();
    const bar = bars[index]!;
    return {
      bar,
      prev: bars[index - 1] ?? null,
      isCurrent: this.host.history()?.current?.t === bar.t && !this.host.realtimeSeen(),
      isFuture: this.host.isFutureBar?.(bar.t) ?? false,
      isIndex: isIndexCode(view.symbol),
      period: view.period,
    };
  }

  private laidOutBars(view: CellView | null, bars: readonly Bar[]): LaidOutBars | null {
    const first = bars[0];
    const last = bars[bars.length - 1];
    if (!view || !first || !last) return null;
    return { view, first, lastT: last.t, count: bars.length, future: this.host.isFutureBar?.(last.t) ?? false };
  }

  private prependLaidOutBars(view: CellView, bars: readonly Bar[]): boolean {
    const laidOut = this.laidOut;
    if (laidOut === null || laidOut.view !== view || laidOut.future || (this.host.isFutureBar?.(laidOut.lastT) ?? false)) return false;
    const added = bars.length - laidOut.count;
    const last = bars.length - 1;
    if (added <= 0 || bars[added] !== laidOut.first || bars[last]!.t !== laidOut.lastT) return false;
    const head = bars.slice(0, added).map((_, i) => this.legendBarAt(view, i));
    return this.host.legend().prependLayoutBars(head, this.legendBarAt(view, added), this.legendBarAt(view, last));
  }

  private refreshPendingLegendSources(): boolean {
    const left = this.leftT();
    const view = this.host.view();
    const compareLeftChanged = left !== this.legendLeftT && Boolean(view && compareEntries(view).length > 0);
    if (compareLeftChanged) this.pendingLegendSources.add("compare");
    this.legendLeftT = left;
    let changed = false;
    const base = this.pendingBase;
    this.pendingBase = null;
    const bars = this.host.bars();
    const legend = this.host.legend();
    if (base === "full") {
      if (!view || !this.prependLaidOutBars(view, bars)) legend.setLayoutBars(view ? bars.map((_, i) => this.legendBarAt(view, i)) : []);
      changed = true;
    } else if (base !== null) {
      if (!view || bars.length === 0) {
        legend.setLayoutBars([]);
        changed = true;
      } else {
        const tail: LegendBar[] = [];
        for (let i = base; i < bars.length; i++) tail.push(this.legendBarAt(view, i));
        if (legend.updateLayoutTail(base, tail)) changed = true;
      }
    }
    if (base !== null) this.laidOut = this.laidOutBars(view, bars);
    const indicators = this.host.indicators();
    if (this.pendingLegendSources.has("indicators")) {
      if (this.host.indicatorLegend().setLayoutRows(indicators.rows(bars.at(-1)?.t ?? null), indicators.priceLegendValues())) changed = true;
    }
    const compare = this.host.compare();
    if (this.pendingLegendSources.has("compare")) {
      if (this.host.compareLegend().setLayoutRows(compare.rows(left, null), compare.legendValues(left)) || compareLeftChanged) changed = true;
    }
    this.pendingLegendSources.clear();
    return changed;
  }

  private paneHeightsChanged(chartPanes: ReturnType<IChartApi["panes"]>): boolean {
    if (chartPanes.length !== this.lastPaneHeights.length) return true;
    for (let i = 0; i < chartPanes.length; i++) {
      if (chartPanes[i]!.getHeight() !== this.lastPaneHeights[i]) return true;
    }
    return false;
  }

  private paneBoundsChanged(panes: readonly PaneBounds[]): boolean {
    if (panes.length !== this.lastNotifiedPaneBounds.length) return true;
    for (let i = 0; i < panes.length; i++) {
      const prev = this.lastNotifiedPaneBounds[i]!;
      const next = panes[i]!;
      if (prev.top !== next.top || prev.height !== next.height) return true;
    }
    return false;
  }

  private syncPaneLayout(): boolean {
    const chart = this.host.chart();
    const axisWidth = chart.priceScale("right").width();
    const chartPanes = chart.panes();
    if (!this.paneLayoutDirty && axisWidth === this.lastAxisWidth && !this.paneHeightsChanged(chartPanes)) return false;
    this.paneLayoutDirty = false;
    this.lastAxisWidth = axisWidth;
    this.lastPaneHeights = chartPanes.map((pane) => pane.getHeight());
    const panes = this.paneBounds();
    const view = this.host.view();
    const panels = view ? chartPanels(view.settings, this.host.period(), !isIndexCode(view.symbol)) : [];
    this.host.panelControls().render(panels, panes.map((pane) => pane.top));
    this.pendingPaneLayout = { panes, axisWidth };
    if (this.paneBoundsChanged(panes)) {
      this.lastNotifiedPaneBounds = panes;
      this.host.notifyDrawingTargets();
      this.host.notifyViewport();
    }
    return true;
  }

  renderLegend(): void {
    this.host.compare().flush(this.host.bars());
    this.host.indicators().flush();
    const sourcesChanged = this.refreshPendingLegendSources();
    const layoutUpdated = this.syncPaneLayout();
    this.paintLegend();
    const legend = this.host.legend();
    if (sourcesChanged) legend.fit("content");
    else if (layoutUpdated) legend.fit("geometry");
  }

  private paintLegend(): void {
    this.cancelLegendFrame();
    const view = this.host.view();
    const bars = this.host.bars();
    const hoverIndex = this.host.hoverIndex();
    const i = hoverIndex ?? (this.host.defaultLegendIndex ? this.host.defaultLegendIndex() : bars.length - 1);
    const bar = bars[i];
    this.host.notifyHoverBar();
    const rowTime = this.host.financialHoverTime() ?? bar?.t ?? null;
    const paneLayout = this.pendingPaneLayout;
    this.pendingPaneLayout = null;
    const indicators = this.host.indicators();
    const indicatorLegend = this.host.indicatorLegend();
    if (paneLayout) {
      this.indicatorRowsDirty = false;
      this.lastIndicatorRowTime = rowTime;
      indicatorLegend.render(indicators.rows(rowTime), paneLayout.panes, paneLayout.axisWidth);
      this.host.axisSizer().syncPanelTopMargins(indicatorLegend.openPanelExtents());
    } else if (this.indicatorRowsDirty || rowTime !== this.lastIndicatorRowTime) {
      this.indicatorRowsDirty = false;
      this.lastIndicatorRowTime = rowTime;
      indicatorLegend.render(indicators.rows(rowTime), null);
    }
    const compareLeft = view?.settings.compare.length ? this.leftT() : null;
    this.host.compareLegend().render(this.host.compare().rows(compareLeft, bar?.t ?? null));
    const legend = this.host.legend();
    if (!view || !bar) legend.show(null);
    else legend.show({
      bar,
      prev: bars[i - 1] ?? null,
      isCurrent: this.host.history()?.current?.t === bar.t && !this.host.realtimeSeen(),
      isFuture: this.host.isFutureBar?.(bar.t) ?? false,
      isIndex: isIndexCode(view.symbol),
      period: view.period,
    }, hoverIndex !== null, hoverIndex === null ? this.host.expectedQuote() : null, hoverIndex === null ? this.host.quotePreviousClose() : null);
  }
}
