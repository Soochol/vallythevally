import { type RefObject, useCallback, useMemo, useState, useSyncExternalStore } from "react";
import type { IndexIntradayView } from "../../api/generated/IndexIntradayView";
import type { IndexSeries } from "../../api/generated/IndexSeries";
import { INDICATOR_COLORS, indicatorCssColor, isDashedIndicatorColor, type IndicatorToken } from "../../chart/indicators/kinds";
import { readChartBackgroundHex } from "../../chart/theme";
import type { WindowId } from "../../layout/kinds";
import {
  activeIndexSeries,
  INDEX_LINE_WIDTHS,
  INDEX_SERIES_META,
  resolveSeriesStyle,
  SHOWN_INDEX_SERIES,
  type IndexLineWidth,
  type IndexSeriesColor,
} from "../../layout/windows/indexSeries";
import { appliedThemeKey, DEFAULT_THEME_KEY, subscribeTheme } from "../../persist/theme";
import { useLayoutStore } from "../../stores/layout";
import { useIndexSettingsPanel } from "../../stores/indexSettingsPanel";
import { Popover } from "../../ui/Popover";
import { belowTopbar } from "../../ui/position";
import { useColorMore } from "../color/colorMore";
import { ColorTable, type ThemeSwatch } from "../color/ColorTable";
import { PopoverFrame, PopRow, PopSwitchRow } from "../overlay/PopoverFrame";
import { Segmented } from "../ui/Segmented";
import { TextButton } from "../ui/WindowRows";
import "./indexIntraday.css";

const ALL_INDICATOR_SWATCHES: readonly ThemeSwatch<IndicatorToken>[] = INDICATOR_COLORS.map((token, i) => ({
  name: `테마 ${i + 1}`,
  value: token,
  css: indicatorCssColor(token),
  dashed: isDashedIndicatorColor(token),
}));

const LEGACY_INDICATOR_SWATCHES: readonly ThemeSwatch<IndicatorToken>[] = ALL_INDICATOR_SWATCHES.filter((swatch) => !swatch.dashed);
const DASHED_THEME_SWATCHES: readonly ThemeSwatch<IndicatorToken>[] = ALL_INDICATOR_SWATCHES.filter((swatch) => swatch.dashed);

const WIDTH_OPTIONS = INDEX_LINE_WIDTHS.map((width) => ({
  value: String(width),
  label: <i className="idx-width-bar" style={{ height: width }} />,
  ariaLabel: `${width}px`,
}));

export function IndexIntradaySettingsPopover({ windowId, anchor }: { windowId: WindowId; anchor: RefObject<HTMLButtonElement | null> }) {
  const windowState = useLayoutStore((s) => {
    const win = s.layout.windows.find((w) => w.id === windowId);
    return win?.kind === "index_intraday" ? win : undefined;
  });
  const setWindowIndexIntraday = useLayoutStore((s) => s.setWindowIndexIntraday);
  const themeKey = useSyncExternalStore(subscribeTheme, () => appliedThemeKey(), () => DEFAULT_THEME_KEY);
  const chartBg = useMemo(() => (themeKey ? readChartBackgroundHex() : ""), [themeKey]);
  const colorMore = useColorMore();
  const [styleOpenId, setStyleOpenId] = useState<IndexSeries | null>(null);
  const selectedSeries = useMemo(
    () => activeIndexSeries(windowState?.series).filter((seriesId) => INDEX_SERIES_META[seriesId].available),
    [windowState?.series],
  );
  const view = windowState?.view;

  const toggleSeries = useCallback(
    (seriesId: IndexSeries, nextOn: boolean) => {
      const current = activeIndexSeries(windowState?.series);
      const next = nextOn
        ? current.includes(seriesId)
          ? [...current]
          : [...current, seriesId]
        : current.filter((item) => item !== seriesId);
      setWindowIndexIntraday(windowId, { series: next });
    },
    [windowId, setWindowIndexIntraday, windowState?.series],
  );

  const patchView = useCallback(
    (patch: Partial<IndexIntradayView>) => {
      const next: IndexIntradayView = { ...(windowState?.view ?? {}), ...patch };
      setWindowIndexIntraday(windowId, { view: next });
    },
    [windowId, setWindowIndexIntraday, windowState?.view],
  );

  const updateSeriesStyle = useCallback(
    (seriesId: IndexSeries, patch: { color?: IndexSeriesColor; width?: IndexLineWidth }) => {
      const currentStyles = windowState?.view?.styles ?? {};
      const currentEntry = currentStyles[seriesId] ?? {};
      patchView({ styles: { ...currentStyles, [seriesId]: { ...currentEntry, ...patch } } });
    },
    [patchView, windowState?.view?.styles],
  );

  const hasCustomizedStyles = Boolean(view?.styles && Object.keys(view.styles).length > 0);
  const close = () => useIndexSettingsPanel.getState().close(windowId);

  return (
    <Popover
      anchor={anchor}
      solid
      placement="bottom"
      minTop={belowTopbar}
      releasesClick={(target) => anchor.current?.contains(target) === true}
      role="dialog"
      aria-label="지수 당일 설정"
      className="idx-settings-pop"
      onClose={close}
    >
      <PopoverFrame
        head={{ title: "지수 당일 설정", aside: "바꾸면 바로 적용" }}
        footer={hasCustomizedStyles ? <TextButton onClick={() => patchView({ styles: undefined })}>선 기본값으로</TextButton> : undefined}
      >
        {SHOWN_INDEX_SERIES.map((seriesId) => {
          const { name } = INDEX_SERIES_META[seriesId];
          const enabled = selectedSeries.includes(seriesId);
          const style = resolveSeriesStyle(seriesId, view);
          const cssColor = indicatorCssColor(style.color, chartBg);
          const styleOpen = styleOpenId === seriesId;
          return (
            <div key={seriesId} className="idx-series" data-series-setting={seriesId} data-hidden={!enabled ? "true" : undefined}>
              <div className="idx-series-top">
                <button
                  type="button"
                  className="idx-series-swatch"
                  aria-label={`${name} 색·굵기`}
                  aria-expanded={styleOpen}
                  title={`${name} 색·굵기`}
                  style={{ background: cssColor }}
                  onClick={() => setStyleOpenId((previous) => (previous === seriesId ? null : seriesId))}
                />
                <PopSwitchRow label={name} checked={enabled} onChange={(next) => toggleSeries(seriesId, next)} />
              </div>
              {styleOpen && (
                <div className="idx-series-style win-card" data-series-style-panel={seriesId}>
                  <PopRow label="굵기">
                    <Segmented
                      label={`${name} 선 굵기`}
                      variant="plain"
                      size="xs"
                      options={WIDTH_OPTIONS}
                      value={String(style.width)}
                      onChange={(next) => {
                        const width = INDEX_LINE_WIDTHS.find((candidate) => String(candidate) === next);
                        if (width !== undefined) updateSeriesStyle(seriesId, { width });
                      }}
                    />
                  </PopRow>
                  <ColorTable
                    label="선 색"
                    value={style.color}
                    theme={DASHED_THEME_SWATCHES}
                    legacyTheme={LEGACY_INDICATOR_SWATCHES}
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
      </PopoverFrame>
    </Popover>
  );
}
