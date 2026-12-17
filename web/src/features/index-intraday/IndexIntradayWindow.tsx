import { useMemo, useSyncExternalStore } from "react";
import type { IndexSeries } from "../../api/generated/IndexSeries";
import { readChartBackgroundHex } from "../../chart/theme";
import type { WindowId } from "../../layout/kinds";
import { appliedThemeKey, DEFAULT_THEME_KEY, subscribeTheme } from "../../persist/theme";
import { useIndexSettingsPanel } from "../../stores/indexSettingsPanel";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { MarketStatusLine } from "../market-window/MarketStatusBar";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import "./indexIntraday.css";
import { useIntradaySeries } from "./intradayData";
import { IntradayPlot, type PlotSeriesEntry } from "./IntradayPlot";
import { activeIndexSeries, INDEX_SERIES_META, resolveSeriesStyle } from "../../layout/windows/indexSeries";

export function IndexIntradayWindow({ id }: { id: WindowId }) {
  const windowState = useLayoutStore((s) => {
    const win = s.layout.windows.find((w) => w.id === id);
    return win?.kind === "index_intraday" ? win : undefined;
  });
  const themeKey = useSyncExternalStore(subscribeTheme, () => appliedThemeKey(), () => DEFAULT_THEME_KEY);
  const chartBg = useMemo(() => (themeKey ? readChartBackgroundHex() : ""), [themeKey]);

  const selectedSeries = useMemo(
    () => activeIndexSeries(windowState?.series).filter((seriesId) => INDEX_SERIES_META[seriesId].available),
    [windowState?.series],
  );
  const view = windowState?.view;

  const feed = useIntradaySeries(selectedSeries);

  const sendToLinkedChart = (seriesId: IndexSeries) => {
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
      out.push({ id: seriesId, data: runtime.data, color: style.color, width: style.width });
    }
    return out;
  }, [selectedSeries, feed.series, view]);

  return (
    <div className="idx-win" data-index-intraday-window={id}>
      <div className="idx-body">
        {selectedSeries.length === 0 ? (
          <EmptyState title="보일 지수를 골라 주세요" action="설정 열기" onAction={() => useIndexSettingsPanel.getState().open(id)} />
        ) : feed.allFailed ? (
          <ErrorState
            message="지수 자료를 받지 못했습니다"
            detail={feed.firstError ?? undefined}
            retry={feed.retryAll}
          />
        ) : feed.anyLoaded ? (
          <>
            <IntradayPlot
              entries={plotEntries}
              chartBg={chartBg}
              priorDayLabel={feed.priorDayLabel}
              onSendSymbol={sendToLinkedChart}
              onRetrySeries={feed.retrySeries}
            />
            {!feed.liveConnected && (
              <MarketStatusLine testId="idx-feed-down" tone="warn" text="실시간 연결이 끊겼습니다" />
            )}
          </>
        ) : feed.initialLoading ? (
          <Skeleton shape="chart" label="지수 자료 불러오는 중" />
        ) : null}
      </div>
    </div>
  );
}
