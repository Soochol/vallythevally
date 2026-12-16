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
import { formatBarTime, formatTickMark, fromChartTime, isIntraday } from "../lib/time";
import { AXIS_WIDTH, axisPriceFormat, NARROW_AXIS_WIDTH, type AxisGeometry } from "./axisFormat";
import type { AxisLabelCache } from "./axisLabelCache";
import type { CellView } from "./chartTypes";
import type { IndicatorLayer } from "./indicators/layer";
import type { PanelLegendExtent } from "./indicators/legendRows";
import type { ChartViewport } from "./chartViewport";
import { RIGHT_OFFSET } from "./initialRange";
import type { LastPriceHost } from "./lastPriceTag";
import type { MainSeries } from "./series";
import { shownScale } from "./settings";
import type { ThemeTokens } from "./theme";

const PRICE_TOP_MARGIN = 0.08;
const PRICE_TOP_MARGIN_MAX = 0.25;
const PRICE_BOTTOM_MARGIN = 0.08;
const OHLC_CANDLE_GAP = 4;
const PANEL_LEGEND_GAP = 4;
const PANEL_TOP_MARGIN_MAX = 0.5;

export function priceTopMargin(ohlcBottom: number | null, paneHeight: number): number {
  if (ohlcBottom === null || !(paneHeight > 0)) return PRICE_TOP_MARGIN;
  const wanted = (ohlcBottom + OHLC_CANDLE_GAP) / paneHeight;
  return Math.min(Math.max(wanted, 0), PRICE_TOP_MARGIN_MAX);
}

export function panelTopMargin({ bottom, paneHeight }: PanelLegendExtent): number {
  return Math.min((bottom + PANEL_LEGEND_GAP) / paneHeight, PANEL_TOP_MARGIN_MAX);
}

export interface AxisSizerHost {
  readonly chart: () => IChartApi;
  readonly main: () => MainSeries;
  readonly axisLabels: () => AxisLabelCache;
  readonly indicators: () => IndicatorLayer;
  readonly savedModeActive: () => boolean;
  readonly view: () => CellView | null;
  readonly tokens: () => ThemeTokens;
  readonly period: () => Period;
  readonly viewport: () => ChartViewport;
  readonly markPaneLayoutDirty: () => void;
  readonly scheduleFrame: () => void;
}

export class AxisSizer {
  private readonly narrowMedia: MediaQueryList;
  narrow: boolean;
  private leftAxisVisible = false;
  private topMargin = PRICE_TOP_MARGIN;

  private readonly onNarrowChange = (): void => {
    this.narrow = this.narrowMedia.matches;
    this.host.markPaneLayoutDirty();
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
      width: () => this.axisWidth(),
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

  private axisWidth(): number {
    return this.narrow ? NARROW_AXIS_WIDTH : AXIS_WIDTH;
  }

  leftAxisWidth(): number {
    if (!this.leftAxisVisible) return 0;
    try {
      return this.host.chart().priceScale("left").width();
    } catch {
      this.host.markPaneLayoutDirty();
      this.host.scheduleFrame();
      return this.axisWidth();
    }
  }

  applyAxisWidth(): void {
    const chart = this.host.chart();
    const fixedWidth = this.axisWidth();
    if (chart.options().rightPriceScale.fixedWidth === fixedWidth) return;
    this.host.markPaneLayoutDirty();
    this.host.viewport().keep(() => {
      chart.priceScale("right").applyOptions({ fixedWidth });
      this.syncLeftPriceScale();
    });
  }

  syncTopMargin(ohlcBottom: number | null, paneHeight: number): void {
    const next = priceTopMargin(ohlcBottom, paneHeight);
    if (next === this.topMargin) return;
    this.topMargin = next;
    this.host.chart().priceScale("right").applyOptions({ scaleMargins: { top: next, bottom: PRICE_BOTTOM_MARGIN } });
  }

  syncPanelTopMargins(extents: ReadonlyMap<string, PanelLegendExtent>): void {
    const topMargins = new Map<string, number>();
    if (!this.narrow) {
      for (const [panelId, extent] of extents) {
        if (extent.paneHeight > 0) topMargins.set(panelId, panelTopMargin(extent));
      }
    }
    this.host.indicators().setPanelTopMargins(topMargins);
  }

  syncLeftPriceScale(): void {
    const visible = this.host.indicators().usesLeftAxis();
    const changed = visible !== this.leftAxisVisible;
    this.leftAxisVisible = visible;
    const options = {
      visible,
      fixedWidth: this.axisWidth(),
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
      leftPriceScale: { visible: this.leftAxisVisible, fixedWidth: this.axisWidth(), alignLabels: true, entireTextOnly: true, borderColor: t.line },
      rightPriceScale: { fixedWidth: this.axisWidth(), alignLabels: true, entireTextOnly: true, borderColor: t.line, scaleMargins: { top: this.topMargin, bottom: PRICE_BOTTOM_MARGIN } },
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

  plotLeftOffset(): number {
    try {
      return this.host.chart().priceScale("left").width();
    } catch {
      return this.leftAxisWidth();
    }
  }
}
