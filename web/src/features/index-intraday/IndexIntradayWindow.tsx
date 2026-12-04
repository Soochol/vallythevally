import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { IndexArrangement } from "../../api/generated/IndexArrangement";
import type { IndexIntradayView } from "../../api/generated/IndexIntradayView";
import type { IndexScale } from "../../api/generated/IndexScale";
import type { IndexSeries } from "../../api/generated/IndexSeries";
import type { IndexSpan } from "../../api/generated/IndexSpan";
import { INDICATOR_COLORS, indicatorCssColor, type IndicatorToken } from "../../chart/indicators/kinds";
import { readChartBackgroundHex } from "../../chart/theme";
import type { WindowId } from "../../layout/kinds";
import { appliedThemeKey, DEFAULT_THEME_KEY, subscribeTheme } from "../../persist/theme";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useColorMore } from "../color/colorMore";
import { ColorTable, type ThemeSwatch } from "../color/ColorTable";
import { Row } from "../dialog/DialogParts";
import { GearIcon, LockIcon } from "../icons";
import { MarketStatusLine } from "../market-window/MarketStatusBar";
import { Popover } from "../overlay/Popover";
import { belowTopbar } from "../overlay/position";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { Badge } from "../ui/Badge";
import { Chip } from "../ui/Chip";
import { LiveStatus } from "../ui/LiveStatus";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import "./indexIntraday.css";
import { useIntradaySeries } from "./intradayData";
import { IntradayPlot, type PlotSeriesEntry } from "./IntradayPlot";
import { formatIndexPrice, formatMinuteClock, formatSignedChange, formatSignedPct, pointAtOrBefore } from "./percent";
import {
  activeIndexSeries,
  DEFAULT_INDEX_ARRANGEMENT,
  DEFAULT_INDEX_SCALE,
  DEFAULT_INDEX_SPAN,
  INDEX_LINE_WIDTHS,
  INDEX_SERIES_META,
  INDEX_SERIES_ORDER,
  resolveSeriesStyle,
  type IndexLineWidth,
  type IndexSeriesColor,
} from "./series";

const SPAN_OPTIONS = [
  { value: "regular", label: "정규" },
  { value: "extended", label: "확장" },
] as const satisfies readonly SegmentedOption<IndexSpan>[];

const SCALE_OPTIONS = [
  { value: "symmetric", label: "대칭" },
  { value: "tight", label: "타이트" },
] as const satisfies readonly SegmentedOption<IndexScale>[];

const ARRANGEMENT_OPTIONS = [
  { value: "overlay", label: "겹쳐 보기" },
  { value: "grid", label: "2×2" },
] as const satisfies readonly SegmentedOption<IndexArrangement>[];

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
  const chartBg = themeKey ? readChartBackgroundHex() : "";

  const selectedSeries = useMemo(() => activeIndexSeries(windowState?.series), [windowState?.series]);
  const view = windowState?.view;
  const span: IndexSpan = view?.span ?? DEFAULT_INDEX_SPAN;
  const scale: IndexScale = view?.scale ?? DEFAULT_INDEX_SCALE;
  const arrangement: IndexArrangement = view?.arrangement ?? DEFAULT_INDEX_ARRANGEMENT;

  const feed = useIntradaySeries(selectedSeries);
  const [hoverMinute, setHoverMinute] = useState<number | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [styleOpenId, setStyleOpenId] = useState<IndexSeries | null>(null);
  const gearRef = useRef<HTMLButtonElement>(null);
  const colorMore = useColorMore();

  const toggleSeries = useCallback(
    (seriesId: IndexSeries, nextOn: boolean) => {
      if (!INDEX_SERIES_META[seriesId].available) return;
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

  const resetSeriesStyle = useCallback(
    (seriesId: IndexSeries) => {
      const currentStyles = windowState?.view?.styles;
      if (!currentStyles || !(seriesId in currentStyles)) return;
      const nextStyles = { ...currentStyles };
      delete nextStyles[seriesId];
      patchView({ styles: nextStyles });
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
      if (!runtime?.data) continue;
      const style = resolveSeriesStyle(seriesId, view);
      out.push({ id: seriesId, data: runtime.data, color: style.color, width: style.width });
    }
    return out;
  }, [selectedSeries, feed.series, view]);

  const hasCustomizedStyles = Boolean(view?.styles && Object.keys(view.styles).length > 0);
  const showHud = hoverMinute !== null && plotEntries.length > 0;

  return (
    <div className="idx-win" data-index-intraday-window={id}>
      <div className="idx-head">
        {showHud ? (
          <div className="idx-hud" data-testid="idx-hud">
            <span className="idx-hud-time">{formatMinuteClock(hoverMinute)}</span>
            {plotEntries.map((entry) => {
              const meta = INDEX_SERIES_META[entry.id];
              const pt = pointAtOrBefore(entry.data.points, hoverMinute);
              if (!pt) return null;
              const cssColor = indicatorCssColor(entry.color, chartBg);
              const pctText = formatSignedPct(pt.pct);
              const sign = pt.pct > 0 ? "up" : pt.pct < 0 ? "down" : "flat";
              return (
                <span key={entry.id} className="idx-hud-item" data-series-hud={entry.id} data-value={pctText}>
                  <i
                    className="idx-swatch"
                    style={{
                      borderTopColor: cssColor,
                      borderTopWidth: entry.width,
                      borderTopStyle: meta.dashed ? "dashed" : "solid",
                    }}
                  />
                  <span>{meta.shortName}</span>
                  <span className="idx-hud-pct" data-sign={sign}>
                    {pctText}
                  </span>
                  <span className="idx-hud-price">
                    {formatIndexPrice(pt.close)} ({formatSignedChange(pt.change)})
                  </span>
                </span>
              );
            })}
          </div>
        ) : (
          <div className="idx-chips" role="group" aria-label="지수 시리즈">
            {INDEX_SERIES_ORDER.map((seriesId) => {
              const meta = INDEX_SERIES_META[seriesId];
              const enabled = meta.available && selectedSeries.includes(seriesId);
              const runtime = feed.series[seriesId];
              const style = resolveSeriesStyle(seriesId, view);
              const cssColor = indicatorCssColor(style.color, chartBg);
              const pct = runtime?.data?.lastPct;
              const pctText = pct !== undefined ? formatSignedPct(pct) : null;
              const sign = pct === undefined ? "flat" : pct > 0 ? "up" : pct < 0 ? "down" : "flat";
              const failed = enabled && runtime?.error !== null && runtime?.data === null;
              const tooltip = !meta.available
                ? meta.lockedReason
                : failed
                  ? `${meta.name} 받기 실패 · 다시 시도`
                  : `${meta.name}${pctText ? ` ${pctText}` : ""}`;
              return (
                <Chip
                  key={seriesId}
                  size="xs"
                  className="idx-chip"
                  pressed={enabled}
                  disabled={!meta.available}
                  data-series-chip={seriesId}
                  data-locked={!meta.available ? "true" : undefined}
                  data-value={pctText ?? undefined}
                  aria-label={tooltip}
                  title={tooltip}
                  onPressedChange={(next) => {
                    if (failed) {
                      feed.retrySeries(seriesId);
                    } else {
                      toggleSeries(seriesId, next);
                    }
                  }}
                  onDoubleClick={() => sendToLinkedChart(seriesId)}
                >
                  <i
                    className="idx-swatch"
                    style={{
                      borderTopColor: cssColor,
                      borderTopWidth: style.width,
                      borderTopStyle: meta.dashed ? "dashed" : "solid",
                    }}
                  />
                  <span className="idx-chip-name">{meta.shortName}</span>
                  {!meta.available && <LockIcon size={10} />}
                  {failed && (
                    <span className="idx-chip-err" aria-hidden="true">
                      !
                    </span>
                  )}
                  {enabled && pctText !== null && (
                    <span className="idx-chip-pct" data-sign={sign}>
                      {pctText}
                    </span>
                  )}
                </Chip>
              );
            })}
          </div>
        )}

        {feed.priorDayLabel !== null && (
          <Badge tone="warning" size="xs" className="idx-prior-badge">
            직전 거래일 {feed.priorDayLabel}
          </Badge>
        )}

        <div className="idx-head-right">
          <LiveStatus
            fetchedAt={null}
            live={feed.liveConnected && !feed.paused && feed.anyLoaded}
            loading={feed.initialLoading}
            failure={feed.allFailed ? feed.firstError : null}
            stopped={feed.paused}
            onToggle={feed.togglePaused}
          />
          <button
            ref={gearRef}
            type="button"
            className="icon-btn idx-gear-btn"
            aria-label="지수 당일 설정"
            aria-haspopup="dialog"
            aria-expanded={settingsOpen}
            title="지수 당일 설정"
            onClick={() => setSettingsOpen((open) => !open)}
          >
            <GearIcon size={14} />
          </button>
        </div>
      </div>

      <div className="idx-body">
        {selectedSeries.length === 0 ? (
          <EmptyState title="보일 지수를 골라 주세요" action="설정 열기" onAction={() => setSettingsOpen(true)} />
        ) : feed.allFailed ? (
          <ErrorState
            message="지수 자료를 받지 못했습니다"
            detail={feed.firstError ?? undefined}
            retry={feed.retryAll}
          />
        ) : plotEntries.length > 0 ? (
          <>
            <IntradayPlot
              entries={plotEntries}
              span={span}
              scale={scale}
              arrangement={arrangement}
              chartBg={chartBg}
              hoverMinute={hoverMinute}
              onHoverMinute={setHoverMinute}
              onSendSymbol={sendToLinkedChart}
            />
            {!feed.liveConnected && !feed.paused && (
              <MarketStatusLine testId="idx-feed-down" tone="warn" text="실시간 연결이 끊겼습니다" />
            )}
          </>
        ) : feed.initialLoading ? (
          <Skeleton shape="chart" label="지수 자료 불러오는 중" />
        ) : null}
      </div>

      {settingsOpen && (
        <Popover
          anchor={gearRef}
          solid
          placement="bottom"
          minTop={belowTopbar}
          role="dialog"
          aria-label="지수 당일 설정"
          className="idx-settings-pop"
          onClose={() => setSettingsOpen(false)}
        >
          <section className="idx-settings-section" aria-label="시리즈 및 선 스타일">
            <span className="idx-settings-title">시리즈 · 선 색 및 굵기</span>
            {INDEX_SERIES_ORDER.map((seriesId) => {
              const meta = INDEX_SERIES_META[seriesId];
              const enabled = meta.available && selectedSeries.includes(seriesId);
              const style = resolveSeriesStyle(seriesId, view);
              const cssColor = indicatorCssColor(style.color, chartBg);
              const styleOpen = styleOpenId === seriesId;
              const customized = style.color !== meta.defaultColor || style.width !== meta.defaultWidth;
              return (
                <div
                  key={seriesId}
                  className="ma-line"
                  data-series-setting={seriesId}
                  data-hidden={!enabled ? "true" : undefined}
                >
                  <div className="ma-line-top">
                    <button
                      type="button"
                      className="ma-dot"
                      aria-label={`${meta.name} 색·굵기`}
                      aria-expanded={styleOpen}
                      disabled={!meta.available}
                      title={!meta.available ? meta.lockedReason : `${meta.name} 색·굵기`}
                      style={{ background: cssColor }}
                      onClick={() => setStyleOpenId((prev) => (prev === seriesId ? null : seriesId))}
                    />
                    <label
                      className="idx-series-check"
                      data-disabled={!meta.available ? "true" : undefined}
                      title={!meta.available ? meta.lockedReason : undefined}
                    >
                      <input
                        type="checkbox"
                        checked={enabled}
                        disabled={!meta.available}
                        onChange={(event) => toggleSeries(seriesId, event.target.checked)}
                      />
                      <span>{meta.name}</span>
                    </label>
                    <span className="idx-line-preview">
                      <i
                        className="idx-swatch"
                        style={{
                          borderTopColor: cssColor,
                          borderTopWidth: style.width,
                          borderTopStyle: meta.dashed ? "dashed" : "solid",
                        }}
                      />
                      {style.width}px
                    </span>
                  </div>
                  {!meta.available && meta.lockedReason && (
                    <span className="idx-series-lock-note">{meta.lockedReason}</span>
                  )}
                  {styleOpen && meta.available && (
                    <div className="ma-line-style" data-series-style-panel={seriesId}>
                      <Row label="선 굵기">
                        <div role="group" aria-label={`${meta.name} 선 굵기`} className="idx-width-group">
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
                      {customized && (
                        <div className="idx-style-actions">
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => resetSeriesStyle(seriesId)}
                          >
                            기본값 복원
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            <p className="idx-settings-note">색 칸을 누르면 그 선의 굵기와 색이 펼쳐집니다. 값은 바로 반영됩니다.</p>
          </section>

          <section className="idx-settings-section" aria-label="축과 보기">
            <Row label="시간축">
              <Segmented
                label="시간축"
                mode="pressed"
                size="xs"
                variant="boxed"
                options={SPAN_OPTIONS}
                value={span}
                onChange={(nextSpan) => patchView({ span: nextSpan })}
              />
            </Row>
            <Row label="Y축">
              <Segmented
                label="Y축"
                mode="pressed"
                size="xs"
                variant="boxed"
                options={SCALE_OPTIONS}
                value={scale}
                onChange={(nextScale) => patchView({ scale: nextScale })}
              />
            </Row>
            <Row label="보기">
              <Segmented
                label="보기"
                mode="pressed"
                size="xs"
                variant="boxed"
                options={ARRANGEMENT_OPTIONS}
                value={arrangement}
                onChange={(nextArrangement) => patchView({ arrangement: nextArrangement })}
              />
            </Row>
          </section>

          {hasCustomizedStyles && (
            <div className="idx-settings-foot">
              <button type="button" className="btn btn-sm" onClick={resetAllStyles}>
                모든 선 스타일 초기화
              </button>
            </div>
          )}
        </Popover>
      )}
    </div>
  );
}
