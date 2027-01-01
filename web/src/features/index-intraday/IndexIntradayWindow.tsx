import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useSymbolInfo } from "../../api/queries";
import { readChartBackgroundHex } from "../../chart/theme";
import type { WindowId } from "../../layout/kinds";
import { appliedThemeKey, DEFAULT_THEME_KEY, subscribeTheme } from "../../persist/theme";
import { useIndexSettingsPanel } from "../../stores/indexSettingsPanel";
import { useLayoutStore } from "../../stores/layout";
import { usePeeked } from "../../stores/settingsPeek";
import { useSelectionStore } from "../../stores/selection";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import "./indexIntraday.css";
import { type LineId, STOCK_LINE, useIntradaySeries } from "./intradayData";
import { IntradayPlot, type PlotSeriesEntry } from "./IntradayPlot";
import { useLinkedStock } from "./linkedStock";
import { activeIndexSeries, DEFAULT_INDEX_RANGE, INDEX_SERIES_META, resolveSeriesStyle } from "../../layout/windows/indexSeries";

export function IndexIntradayWindow({ id }: { id: WindowId }) {
  const saved = useLayoutStore((s) => {
    const win = s.layout.windows.find((w) => w.id === id);
    return win?.kind === "index_intraday" ? win : undefined;
  });
  const { series, view } = usePeeked("index", useMemo(() => ({ series: saved?.series, view: saved?.view }), [saved?.series, saved?.view]), id);
  const themeKey = useSyncExternalStore(subscribeTheme, () => appliedThemeKey(), () => DEFAULT_THEME_KEY);
  const chartBg = useMemo(() => (themeKey ? readChartBackgroundHex() : ""), [themeKey]);

  const selectedSeries = useMemo(
    () => activeIndexSeries(series).filter((seriesId) => INDEX_SERIES_META[seriesId].available),
    [series],
  );

  const linkedStock = useLinkedStock(id);
  const stock = view?.stock === true ? linkedStock : null;
  const stockName = useSymbolInfo(stock).data?.name ?? stock;
  const feed = useIntradaySeries(selectedSeries, stock, view?.range ?? DEFAULT_INDEX_RANGE);

  const sendToLinkedChart = (seriesId: LineId) => {
    if (seriesId === STOCK_LINE) return;
    const meta = INDEX_SERIES_META[seriesId];
    if (!meta.symbol) return;
    const activeCell = useSelectionStore.getState().activeCell;
    const { notice } = useLayoutStore.getState().sendSymbol(id, activeCell, { code: meta.symbol, name: meta.name });
    if (notice) useSelectionStore.getState().showToast(notice);
  };

  const plotEntries = useMemo<PlotSeriesEntry[]>(() => {
    const out: PlotSeriesEntry[] = [];
    for (const seriesId of selectedSeries) {
      const runtime = feed.series[seriesId];
      if (!runtime || (runtime.data === null && runtime.error === null)) continue;
      const style = resolveSeriesStyle(seriesId, view);
      out.push({ id: seriesId, name: INDEX_SERIES_META[seriesId].name, data: runtime.data, color: style.color, width: style.width });
    }
    const stockLine = feed.series[STOCK_LINE];
    if (stockLine && stockName !== null && (stockLine.data !== null || stockLine.error !== null)) {
      out.push({ id: STOCK_LINE, name: stockName, data: stockLine.data, color: null, width: 2 });
    }
    return out;
  }, [selectedSeries, feed.series, view, stockName]);

  const plotted = useMemo(() => ({ entries: plotEntries, days: feed.days, priorDayLabel: feed.priorDayLabel }), [plotEntries, feed.days, feed.priorDayLabel]);
  const lastPlotted = useRef<typeof plotted | null>(null);
  useEffect(() => {
    if (feed.anyLoaded) lastPlotted.current = plotted;
  }, [feed.anyLoaded, plotted]);
  const shown = feed.anyLoaded ? plotted : lastPlotted.current;

  return (
    <div className="idx-win" data-index-intraday-window={id}>
      <div className="idx-body">
        {selectedSeries.length === 0 && stock === null ? (
          <EmptyState title="보일 지수를 골라 주세요" action="설정 열기" onAction={() => useIndexSettingsPanel.getState().open(id)} />
        ) : feed.allFailed ? (
          <ErrorState
            message="지수 자료를 받지 못했습니다"
            detail={feed.firstError ?? undefined}
            retry={feed.retryAll}
          />
        ) : shown !== null ? (
          <IntradayPlot
            entries={shown.entries}
            days={shown.days}
            chartBg={chartBg}
            priorDayLabel={shown.priorDayLabel}
            onSendSymbol={sendToLinkedChart}
            onRetrySeries={feed.retrySeries}
          />
        ) : feed.initialLoading ? (
          <Skeleton shape="chart" label="지수 자료 불러오는 중" />
        ) : null}
      </div>
    </div>
  );
}
