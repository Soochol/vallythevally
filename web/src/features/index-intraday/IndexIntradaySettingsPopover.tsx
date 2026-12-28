import { type RefObject, useCallback, useMemo, useSyncExternalStore } from "react";
import type { IndexIntradayView } from "../../api/generated/IndexIntradayView";
import type { IndexSeries } from "../../api/generated/IndexSeries";
import { indicatorCssColor } from "../../chart/indicators/kinds";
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
import { endSettingPeek, type IndexLook, peekSetting } from "../../stores/settingsPeek";
import { useIndexSettingsPanel } from "../../stores/indexSettingsPanel";
import { useColorMore } from "../color/colorMore";
import { ColorTable } from "../color/ColorTable";
import { DASHED_INDICATOR_SWATCHES, LEGACY_INDICATOR_SWATCHES } from "../color/indicatorSwatches";
import { PopToggle } from "../overlay/PopoverFrame";
import { DropBud, DropChoice, DropPills, DropRow, SettingsDrop } from "../overlay/SettingsDrop";
import { TextButton } from "../ui/WindowRows";
import "./indexIntraday.css";

type WidthChoice = `${IndexLineWidth}`;

const WIDTH_OPTIONS = INDEX_LINE_WIDTHS.map((width) => ({ value: `${width}` as WidthChoice, label: String(width), ariaLabel: `${width}px` }));

const withSeries = (look: IndexLook, seriesId: IndexSeries, on: boolean): IndexLook => {
  const others = activeIndexSeries(look.series).filter((item) => item !== seriesId);
  return { ...look, series: on ? [...others, seriesId] : others };
};

const withStyle = (view: IndexIntradayView | undefined, seriesId: IndexSeries, patch: { color?: IndexSeriesColor; width?: IndexLineWidth }): IndexIntradayView => {
  const styles = view?.styles ?? {};
  return { ...view, styles: { ...styles, [seriesId]: { ...styles[seriesId], ...patch } } };
};

export function IndexIntradaySettingsPopover({ windowId, anchor }: { windowId: WindowId; anchor: RefObject<HTMLButtonElement | null> }) {
  const windowState = useLayoutStore((s) => {
    const win = s.layout.windows.find((w) => w.id === windowId);
    return win?.kind === "index_intraday" ? win : undefined;
  });
  const setWindowIndexIntraday = useLayoutStore((s) => s.setWindowIndexIntraday);
  const themeKey = useSyncExternalStore(subscribeTheme, () => appliedThemeKey(), () => DEFAULT_THEME_KEY);
  const chartBg = useMemo(() => (themeKey ? readChartBackgroundHex() : ""), [themeKey]);
  const colorMore = useColorMore();
  const selectedSeries = useMemo(
    () => activeIndexSeries(windowState?.series).filter((seriesId) => INDEX_SERIES_META[seriesId].available),
    [windowState?.series],
  );
  const view = windowState?.view;

  const toggleSeries = useCallback(
    (seriesId: IndexSeries, nextOn: boolean) => {
      const { series } = withSeries({ series: windowState?.series, view: undefined }, seriesId, nextOn);
      setWindowIndexIntraday(windowId, { series });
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
      patchView(withStyle(windowState?.view, seriesId, patch));
    },
    [patchView, windowState?.view],
  );

  const hasCustomizedStyles = Boolean(view?.styles && Object.keys(view.styles).length > 0);
  const close = () => useIndexSettingsPanel.getState().close(windowId);

  const peekStyle = (seriesId: IndexSeries, patch: { color?: IndexSeriesColor; width?: IndexLineWidth } | null) => {
    if (patch === null) endSettingPeek();
    else peekSetting("index", (saved) => ({ ...saved, view: withStyle(saved.view, seriesId, patch) }), windowId);
  };

  return (
    <SettingsDrop
      anchor={anchor}
      label="지수 당일 설정"
      size="wide"
      onClose={close}
      footer={hasCustomizedStyles ? <TextButton onClick={() => patchView({ styles: undefined })}>선 기본값으로</TextButton> : undefined}
    >
      <DropRow label="지수" name="지수">
        <DropPills>
          {SHOWN_INDEX_SERIES.map((seriesId) => {
            const { name } = INDEX_SERIES_META[seriesId];
            const enabled = selectedSeries.includes(seriesId);
            const style = resolveSeriesStyle(seriesId, view);
            const lineColor = indicatorCssColor(style.color, chartBg);
            return (
              <span key={seriesId} className="drop-pill" data-series-setting={seriesId} data-on={enabled ? "" : undefined}>
                <PopToggle
                  label={name}
                  checked={enabled}
                  onPeek={(next) => (next === null ? endSettingPeek() : peekSetting("index", (saved) => withSeries(saved, seriesId, next), windowId))}
                  onChange={(next) => toggleSeries(seriesId, next)}
                />
                {enabled && (
                  <DropBud name={`${name} 색·굵기`} trigger={<i className="idx-width-bar" style={{ height: style.width, color: lineColor }} />}>
                    <ColorTable
                      label="선 색"
                      value={style.color}
                      theme={DASHED_INDICATOR_SWATCHES}
                      legacyTheme={LEGACY_INDICATOR_SWATCHES}
                      width={style.width}
                      more={colorMore}
                      adaptContrast
                      onPeek={(color) => peekStyle(seriesId, color && { color })}
                      onChange={(color) => updateSeriesStyle(seriesId, { color })}
                    />
                    <DropRow label="굵기">
                      <DropChoice<WidthChoice>
                        label={`${name} 선 굵기`}
                        options={WIDTH_OPTIONS}
                        value={`${style.width}`}
                        onPeek={(next) => peekStyle(seriesId, next && { width: Number(next) as IndexLineWidth })}
                        onChange={(next) => updateSeriesStyle(seriesId, { width: Number(next) as IndexLineWidth })}
                      />
                    </DropRow>
                  </DropBud>
                )}
              </span>
            );
          })}
        </DropPills>
      </DropRow>
    </SettingsDrop>
  );
}
