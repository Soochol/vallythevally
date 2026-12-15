import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { IndexIntradayView } from "../../api/generated/IndexIntradayView";
import type { IndexSeries } from "../../api/generated/IndexSeries";
import { INDICATOR_COLORS, indicatorCssColor, type IndicatorToken } from "../../chart/indicators/kinds";
import { readChartBackgroundHex } from "../../chart/theme";
import type { WindowId } from "../../layout/kinds";
import { appliedThemeKey, DEFAULT_THEME_KEY, subscribeTheme } from "../../persist/theme";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useColorMore } from "../color/colorMore";
import { ColorTable, type ThemeSwatch } from "../color/ColorTable";
import { Row } from "../../ui/DialogParts";
import { SlidersIcon } from "../../ui/icons";
import { MarketStatusLine } from "../market-window/MarketStatusBar";
import { Popover } from "../../ui/Popover";
import { belowTopbar } from "../../ui/position";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import "./indexIntraday.css";
import { useIntradaySeries } from "./intradayData";
import { IntradayPlot, type PlotSeriesEntry } from "./IntradayPlot";
import {
  activeIndexSeries,
  INDEX_LINE_WIDTHS,
  INDEX_SERIES_META,
  resolveSeriesStyle,
  SHOWN_INDEX_SERIES,
  type IndexLineWidth,
  type IndexSeriesColor,
} from "../../layout/windows/indexSeries";

const INDEX_THEME_SWATCHES: readonly ThemeSwatch<IndicatorToken>[] = INDICATOR_COLORS.map((token, i) => ({
  name: `테마 ${i + 1}`,
  value: token,
  css: indicatorCssColor(token),
}));

export function IndexIntradayWindow({ id }: { id: WindowId }) {
  const windowState = useLayoutStore((s) => {
    const win = s.layout.windows.find((w) => w.id === id);
    return win?.kind === "index_intraday" ? win : undefined;
  });
  const setWindowIndexIntraday = useLayoutStore((s) => s.setWindowIndexIntraday);
  const themeKey = useSyncExternalStore(subscribeTheme, () => appliedThemeKey(), () => DEFAULT_THEME_KEY);
  const chartBg = useMemo(() => (themeKey ? readChartBackgroundHex() : ""), [themeKey]);

  const selectedSeries = useMemo(
    () => activeIndexSeries(windowState?.series).filter((id) => INDEX_SERIES_META[id].available),
    [windowState?.series],
  );
  const view = windowState?.view;

  const feed = useIntradaySeries(selectedSeries);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [styleOpenId, setStyleOpenId] = useState<IndexSeries | null>(null);
  const settingsRef = useRef<HTMLButtonElement>(null);
  const colorMore = useColorMore();

  const toggleSeries = useCallback(
    (seriesId: IndexSeries, nextOn: boolean) => {
      const current = activeIndexSeries(windowState?.series);
      const next = nextOn
        ? current.includes(seriesId)
          ? [...current]
          : [...current, seriesId]
        : current.filter((item) => item !== seriesId);
      setWindowIndexIntraday(id, { series: next });
    },
    [id, setWindowIndexIntraday, windowState?.series],
  );

  const patchView = useCallback(
    (patch: Partial<IndexIntradayView>) => {
      const next: IndexIntradayView = { ...(windowState?.view ?? {}), ...patch };
      setWindowIndexIntraday(id, { view: next });
    },
    [id, setWindowIndexIntraday, windowState?.view],
  );

  const updateSeriesStyle = useCallback(
    (seriesId: IndexSeries, patch: { color?: IndexSeriesColor; width?: IndexLineWidth }) => {
      const currentStyles = windowState?.view?.styles ?? {};
      const currentEntry = currentStyles[seriesId] ?? {};
      const nextEntry = { ...currentEntry, ...patch };
      patchView({ styles: { ...currentStyles, [seriesId]: nextEntry } });
    },
    [patchView, windowState?.view?.styles],
  );

  const resetAllStyles = useCallback(() => {
    patchView({ styles: undefined });
  }, [patchView]);

  const sendToLinkedChart = useCallback(
    (seriesId: IndexSeries) => {
      const meta = INDEX_SERIES_META[seriesId];
      if (!meta.symbol) return;
      const activeCell = useSelectionStore.getState().activeCell;
      const { notice } = useLayoutStore.getState().sendSymbol(id, activeCell, { code: meta.symbol, name: meta.name });
      if (notice) useSelectionStore.getState().showToast(notice);
    },
    [id],
  );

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

  const hasCustomizedStyles = Boolean(view?.styles && Object.keys(view.styles).length > 0);

  return (
    <div className="idx-win" data-index-intraday-window={id}>
      <div className="idx-body">
        {selectedSeries.length === 0 ? (
          <EmptyState title="보일 지수를 골라 주세요" action="설정 열기" onAction={() => setSettingsOpen(true)} />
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
        <button
          ref={settingsRef}
          type="button"
          className="icon-btn idx-settings-btn"
          aria-label="지수 당일 설정"
          aria-haspopup="dialog"
          aria-expanded={settingsOpen}
          title="지수 당일 설정"
          onClick={() => setSettingsOpen((open) => !open)}
        >
          <SlidersIcon size={14} />
        </button>
      </div>

      {settingsOpen && (
        <Popover
          anchor={settingsRef}
          solid
          placement="bottom"
          minTop={belowTopbar}
          role="dialog"
          aria-label="지수 당일 설정"
          className="idx-settings-pop"
          onClose={() => setSettingsOpen(false)}
        >
          {SHOWN_INDEX_SERIES.map((seriesId) => {
            const { name } = INDEX_SERIES_META[seriesId];
            const enabled = selectedSeries.includes(seriesId);
            const style = resolveSeriesStyle(seriesId, view);
            const cssColor = indicatorCssColor(style.color, chartBg);
            const styleOpen = styleOpenId === seriesId;
            return (
              <div key={seriesId} className="ma-line" data-series-setting={seriesId} data-hidden={!enabled ? "true" : undefined}>
                <div className="ma-line-top">
                  <label className="idx-series-check">
                    <input type="checkbox" checked={enabled} onChange={(event) => toggleSeries(seriesId, event.target.checked)} />
                    <span>{name}</span>
                  </label>
                  <button
                    type="button"
                    className="ma-dot"
                    aria-label={`${name} 색·굵기`}
                    aria-expanded={styleOpen}
                    title={`${name} 색·굵기`}
                    style={{ background: cssColor }}
                    onClick={() => setStyleOpenId((prev) => (prev === seriesId ? null : seriesId))}
                  />
                </div>
                {styleOpen && (
                  <div className="ma-line-style" data-series-style-panel={seriesId}>
                    <Row label="선 굵기">
                      <div role="group" aria-label={`${name} 선 굵기`} className="idx-width-group">
                        {INDEX_LINE_WIDTHS.map((width) => (
                          <button
                            key={width}
                            type="button"
                            aria-label={`${width}px`}
                            aria-pressed={style.width === width}
                            className="idx-width-btn"
                            onClick={() => updateSeriesStyle(seriesId, { width })}
                          >
                            <i className="idx-width-bar" style={{ height: width, background: cssColor }} />
                          </button>
                        ))}
                      </div>
                    </Row>
                    <ColorTable
                      label="선 색"
                      value={style.color}
                      theme={INDEX_THEME_SWATCHES}
                      width={style.width}
                      more={colorMore}
                      adaptContrast
                      onChange={(color) => updateSeriesStyle(seriesId, { color })}
                    />
                  </div>
                )}
              </div>
            );
          })}
          {hasCustomizedStyles && (
            <div className="idx-settings-foot">
              <button type="button" className="btn btn-sm" onClick={resetAllStyles}>
                선 기본값으로
              </button>
            </div>
          )}
        </Popover>
      )}
    </div>
  );
}
