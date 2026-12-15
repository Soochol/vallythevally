import {
  type ChartOptions,
  CrosshairMode,
  type DeepPartial,
  type IChartApi,
  LineStyle,
  MismatchDirection,
  type TickMarkType,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import type { Period } from "../api/generated/Period";
import { isIndexCode } from "../lib/symbol";
import { formatBarTime, formatTickMark, fromChartTime, isIntraday } from "../lib/time";
import { AXIS_WIDTH, axisPriceFormat, priceAxisWidth, snapAxisWidth, type AxisGeometry } from "./axisFormat";
import type { AxisLabelCache } from "./axisLabelCache";
import type { CellView } from "./chartTypes";
import type { IndicatorLayer } from "./indicators/layer";
import { RIGHT_OFFSET } from "./initialRange";
import type { LastPriceHost } from "./lastPriceTag";
import type { MainSeries } from "./series";
import { shownScale } from "./settings";
import type { ThemeTokens } from "./theme";

const PRICE_TOP_MARGIN = 0.08;
const PRICE_BOTTOM_MARGIN = 0.08;

export interface AxisSizerHost {
  readonly chart: () => IChartApi;
  readonly main: () => MainSeries;
  readonly axisLabels: () => AxisLabelCache;
  readonly indicators: () => IndicatorLayer;
  readonly savedModeActive: () => boolean;
  readonly view: () => CellView | null;
  readonly tokens: () => ThemeTokens;
  readonly period: () => Period;
  readonly initialRangeHeld: () => boolean;
  readonly withDataGuard: (f: () => void) => void;
  readonly refitInitialRange: () => void;
  readonly markPaneLayoutDirty: () => void;
  readonly scheduleFrame: () => void;
}

export class AxisSizer {
  private readonly narrowMedia: MediaQueryList;
  narrow: boolean;
  private rightAxisFloor = 0;
  private leftAxisFloor = 0;
  private axisFloorsDirty = false;
  private refitsOnNextBars = false;
  private leftAxisVisible = false;
  private lastAxisCeil: number | null = null;
  private lastAxisFontSize: number | null = null;

  private readonly onNarrowChange = (): void => {
    this.narrow = this.narrowMedia.matches;
    this.host.markPaneLayoutDirty();
    this.resetAxisFloors();
    this.applyAxisWidth();
    this.host.scheduleFrame();
  };

  constructor(private readonly host: AxisSizerHost) {
    this.narrowMedia = matchMedia("(max-width: 767px)");
    this.narrow = this.narrowMedia.matches;
    this.narrowMedia.addEventListener("change", this.onNarrowChange);
  }

  dispose(): void {
    this.narrowMedia.removeEventListener("change", this.onNarrowChange);
  }

  readonly lastPriceHost: LastPriceHost = {
    text: (price) => {
      const view = this.host.view();
      if (view && shownScale(view.settings) === "percent") {
        const base = this.percentBase();
        if (base !== null) return axisPriceFormat("%", 0.01).formatter((price - base) / Math.abs(base) * 100);
      }
      return this.host.main().api.priceFormatter().format(price);
    },
    textColor: () => this.host.tokens().onData,
    hidden: () => this.host.savedModeActive(),
  };

  private percentBase(): number | null {
    const range = this.host.chart().timeScale().getVisibleLogicalRange();
    const first = range ? this.host.main().api.dataByIndex(Math.floor(range.from), MismatchDirection.NearestRight) : null;
    const base = first && "close" in first ? first.close : first && "value" in first ? first.value : null;
    return typeof base === "number" ? base : null;
  }

  priceAxisGeometry(percent = false): AxisGeometry {
    return {
      fontSize: () => this.host.chart().options().layout.fontSize,
      width: () => this.rightAxisWidth(),
      formatted: () => this.host.axisLabels().record(this.host.main().api.getPane()),
      failed: (error) => this.host.axisLabels().failed(this.host.main().api.getPane(), error),
      toCoordinate: (value) => {
        if (!percent) return this.host.main().api.priceToCoordinate(value);
        const base = this.percentBase();
        return base === null ? null : this.host.main().api.priceToCoordinate(base + value / 100 * Math.abs(base));
      },
      lastCoordinates: () => this.host.axisLabels().lastCoordinates(this.host.main().api.getPane()),
    };
  }

  private readonly snapWidth = (width: number): number => snapAxisWidth(width, this.baseAxisWidth());

  private baseAxisWidth(): number {
    return this.narrow ? 52 : AXIS_WIDTH;
  }

  private rightAxisWidth(): number {
    return Math.max(this.baseAxisWidth(), this.rightAxisFloor);
  }

  private leftAxisMinWidth(): number {
    return Math.max(this.baseAxisWidth(), this.leftAxisFloor);
  }

  resetAxisFloors(): void {
    this.rightAxisFloor = 0;
    this.leftAxisFloor = 0;
    this.axisFloorsDirty = true;
    this.refitsOnNextBars = false;
    this.lastAxisCeil = null;
    this.lastAxisFontSize = null;
  }

  get awaitsBars(): boolean {
    return this.refitsOnNextBars;
  }

  refitOnNextBars(): void {
    this.refitsOnNextBars = true;
  }

  barsDrawn(indicatorsSettled: boolean): void {
    if (!this.refitsOnNextBars) return;
    this.refitsOnNextBars = false;
    if (indicatorsSettled) this.resetAxisFloors();
  }

  leftAxisWidth(): number {
    if (!this.leftAxisVisible) return 0;
    try {
      return this.host.chart().priceScale("left").width();
    } catch {
      this.host.markPaneLayoutDirty();
      this.host.scheduleFrame();
      return this.leftAxisMinWidth();
    }
  }

  applyAxisWidth(): void {
    const chart = this.host.chart();
    const rightWidth = this.rightAxisWidth();
    const rightChanged = chart.options().rightPriceScale.minimumWidth !== rightWidth;
    const leftChanged = this.leftAxisVisible && chart.options().leftPriceScale.minimumWidth !== this.leftAxisMinWidth();
    if (!rightChanged && !leftChanged) return;
    this.host.markPaneLayoutDirty();
    const keepInitial = this.host.initialRangeHeld();
    this.host.withDataGuard(() => {
      if (rightChanged) chart.priceScale("right").applyOptions({ minimumWidth: rightWidth });
      if (leftChanged) this.syncLeftPriceScale();
      if (keepInitial) this.host.refitInitialRange();
    });
  }

  syncLeftPriceScale(): void {
    const visible = this.host.indicators().usesLeftAxis();
    const changed = visible !== this.leftAxisVisible;
    this.leftAxisVisible = visible;
    if (!visible) this.leftAxisFloor = 0;
    const options = {
      visible,
      minimumWidth: this.leftAxisMinWidth(),
      alignLabels: true,
      entireTextOnly: true,
      borderColor: this.host.tokens().line,
    };
    const chart = this.host.chart();
    chart.applyOptions({ leftPriceScale: options });
    for (const pane of chart.panes()) pane.priceScale("left").applyOptions(options);
    if (changed) this.host.markPaneLayoutDirty();
  }

  rightOffset(): number {
    let offset = RIGHT_OFFSET;
    for (const config of this.host.view()?.settings.indicators ?? []) {
      if (config.panel === "price" && config.visible && config.spec.kind === "ichimoku") {
        offset = Math.max(offset, Math.min(config.spec.displacement + 4, 32));
      }
    }
    return offset;
  }

  chartOptions(includeRightOffset = true): DeepPartial<ChartOptions> {
    const t = this.host.tokens();
    const view = this.host.view();
    const period = this.host.period();
    const percentage = axisPriceFormat("%", 0.01, this.priceAxisGeometry(true));
    const crossLine = { color: t.crosshair, style: LineStyle.Dashed, width: 1 as const, labelBackgroundColor: t.raised };
    return {
      layout: {
        background: { color: t.chartBg },
        textColor: t.text2,
        fontFamily: t.fontFamily,
        fontSize: t.fontSize,
        attributionLogo: false,
        panes: { enableResize: false, separatorColor: t.paneLine, separatorHoverColor: t.raised },
      },
      grid: {
        vertLines: { visible: view?.settings.showVertGrid ?? true, color: t.grid },
        horzLines: { visible: view?.settings.showHorzGrid ?? true, color: t.gridH },
      },
      crosshair: { mode: CrosshairMode.Normal, vertLine: crossLine, horzLine: crossLine },
      leftPriceScale: { visible: this.leftAxisVisible, minimumWidth: this.leftAxisMinWidth(), snapWidth: this.snapWidth, alignLabels: true, entireTextOnly: true, borderColor: t.line },
      rightPriceScale: { minimumWidth: this.rightAxisWidth(), snapWidth: this.snapWidth, alignLabels: true, entireTextOnly: true, borderColor: t.line, scaleMargins: { top: PRICE_TOP_MARGIN, bottom: PRICE_BOTTOM_MARGIN } },
      timeScale: {
        borderColor: t.line,
        ...(includeRightOffset ? { rightOffset: this.rightOffset() } : {}),
        timeVisible: isIntraday(period),
        secondsVisible: false,
        tickMarkFormatter: (time: Time, type: TickMarkType) => formatTickMark(time as UTCTimestamp, type, period),
      },
      localization: {
        locale: "ko-KR",
        percentageFormatter: percentage.formatter,
        tickmarksPercentageFormatter: percentage.tickmarksFormatter,
        timeFormatter: (time: Time) => formatBarTime(fromChartTime(time as UTCTimestamp), period),
      },
    };
  }

  fitAxisWidth(): void {
    const base = this.baseAxisWidth();
    const resetting = this.axisFloorsDirty;
    this.axisFloorsDirty = false;
    let nextRight = Math.max(base, this.rightAxisFloor);
    const chart = this.host.chart();
    if (!resetting) {
      const actualRight = chart.priceScale("right").width();
      if (actualRight > nextRight) nextRight = this.snapWidth(actualRight);
    }

    const view = this.host.view();
    const range = view && shownScale(view.settings) !== "percent" ? this.host.main().api.priceScale().getVisibleRange() : null;
    const maxPrice = range ? Math.max(Math.abs(range.from), Math.abs(range.to)) : Number.NaN;
    if (Number.isFinite(maxPrice)) {
      const ceil = Math.ceil(maxPrice);
      const fontSize = this.host.tokens().fontSize;
      if (ceil !== this.lastAxisCeil || fontSize !== this.lastAxisFontSize) {
        this.lastAxisCeil = ceil;
        this.lastAxisFontSize = fontSize;
        const priceNeeded = priceAxisWidth(maxPrice, fontSize, view !== null && isIndexCode(view.symbol));
        if (!this.narrow || priceNeeded > AXIS_WIDTH) {
          nextRight = Math.max(nextRight, priceNeeded);
        }
      }
    } else {
      this.lastAxisCeil = null;
    }

    if (nextRight > this.rightAxisFloor) this.rightAxisFloor = nextRight;

    if (this.leftAxisVisible) {
      let nextLeft = Math.max(base, this.leftAxisFloor);
      if (!resetting) {
        const actualLeft = this.leftAxisWidth();
        if (actualLeft > nextLeft) nextLeft = this.snapWidth(actualLeft);
      }
      if (nextLeft > this.leftAxisFloor) this.leftAxisFloor = nextLeft;
    }

    this.applyAxisWidth();
    if (resetting) this.host.scheduleFrame();
  }

  plotLeftOffset(): number {
    try {
      return this.host.chart().priceScale("left").width();
    } catch {
      return this.leftAxisWidth();
    }
  }
}
