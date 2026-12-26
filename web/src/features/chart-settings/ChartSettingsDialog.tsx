import type { CrosshairScope } from "../../api/generated/CrosshairScope";
import type { Period } from "../../api/generated/Period";
import { useSymbolInfo } from "../../api/queries";
import { DAY_LEVEL_META } from "../../chart/dayLevels";
import { samePriceLine } from "../../chart/priceLine";
import { clampRightOffset, resolveRightOffset, RIGHT_OFFSET_DEFAULT, RIGHT_OFFSET_MAX, RIGHT_OFFSET_MIN, RIGHT_OFFSET_PRESETS, type RightOffsetResolution } from "../../chart/rightOffset";
import { CHART_STYLE_LABEL, type ChartSettings, type ChartStyle, clampVisibleBars, DEFAULT_SHOW_OHLC_CHANGE, defaultPeriodSettings, type ExtremeBasis, PERIOD_PROFILE_LABEL, type PeriodChartSettings, periodProfileOf, type PriceScale, shownScale, VISIBLE_BARS_MAX, VISIBLE_BARS_MIN } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { PERIOD_LABEL } from "../../lib/symbol";
import { useMarketSource } from "../../stores/kiwoomLink";
import { type ChartWindowState, useCell, useLayoutStore } from "../../stores/layout";
import { useCrosshairSync, useKeepDateOnPeriodChange, useUiStore } from "../../stores/ui";
import { AXIS_LOCKED, LOG_LOCKED, pressScale } from "../indicator-dialog/compareForm";
import { Select, type SelectOption } from "../menu/Select";
import { PopGroup, PopoverFrame, PopRow, PopSwitchRow, PopToggle, PopToggles } from "../overlay/PopoverFrame";
import { marketFeatureOn } from "../status/marketFeed";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { TextButton } from "../ui/WindowRows";
import { applyPeriodSettingsToAllWithUndo } from "./applyAll";
import { type BarCountOption, BarCountPicker } from "./BarCountPicker";
import { DayLevelsSection } from "./DayLevelsSection";
import { LineStyleButton } from "./LineStyleButton";

type ExtremeChoice = "off" | ExtremeBasis;
type CrosshairChoice = "off" | CrosshairScope;

const STYLE_OPTIONS = (Object.entries(CHART_STYLE_LABEL) as [ChartStyle, string][]).map(([value, label]): SegmentedOption<ChartStyle> => ({ value, label }));
const SCALES = [
  { value: "normal", label: "일반", title: "가격 그대로" },
  { value: "log", label: "로그", title: "로그 축 (L)" },
  { value: "percent", label: "%", title: "가격축을 화면 왼쪽 끝 봉 기준 % 변화로" },
] as const satisfies readonly { value: PriceScale; label: string; title: string }[];
const EXTREME_CHOICES = [
  { value: "off", label: "끔" },
  { value: "last", label: "현재가 대비", title: "최고가·최저가가 화면 오른쪽 끝 봉 종가보다 몇 % 높고 낮은지" },
  { value: "extreme", label: "고가·저가 대비", title: "화면 오른쪽 끝 봉 종가가 최고가보다 몇 % 내렸고 최저가보다 몇 % 올랐는지" },
] as const satisfies readonly SegmentedOption<ExtremeChoice>[];
const VISIBLE_BAR_OPTIONS: readonly BarCountOption[] = [
  { value: null, label: "자동", title: "기본 봉 수 (데스크톱 130, 휴대폰 90, 분기봉·연봉은 전체)" },
  ...[60, 120, 240, 480].map((bars) => ({ value: bars, label: `${bars}봉` })),
];
const RIGHT_OFFSET_OPTIONS: readonly BarCountOption[] = RIGHT_OFFSET_PRESETS.map((bars) => ({ value: bars, label: `${bars}봉` }));
const CROSSHAIR_CHOICES = [
  { value: "off", label: "끔" },
  { value: "all", label: "모든 차트" },
  { value: "symbol", label: "같은 종목" },
  { value: "link", label: "같은 연동 그룹" },
] as const satisfies readonly SelectOption<CrosshairChoice>[];

const extremeChoiceOf = ({ showExtremes, extremeBasis }: Pick<ChartSettings, "showExtremes" | "extremeBasis">): ExtremeChoice => (showExtremes ? extremeBasis : "off");

function rightOffsetNote(resolution: RightOffsetResolution): string | undefined {
  switch (resolution.kind) {
    case "wholeHistory":
      return "전체 기간을 보는 중에는 최대 2.5봉";
    case "ichimoku":
      return `일목균형표 구름이 보이게 ${resolution.bars}봉으로 늘림`;
    case "configured":
      return undefined;
    default: {
      const _exhaustive: never = resolution;
      return _exhaustive;
    }
  }
}

function changedCount(settings: ChartSettings, defaults: PeriodChartSettings, period: Period): number {
  const { dayLevels } = settings;
  const dayLevelChanges = periodProfileOf(period) === "minute"
    ? [
        ...DAY_LEVEL_META.map(({ key }) => !samePriceLine(dayLevels.lines[key], defaults.dayLevels.lines[key])),
        dayLevels.showAxisLabels !== defaults.dayLevels.showAxisLabels,
        dayLevels.fitToScale !== defaults.dayLevels.fitToScale,
      ]
    : [];
  return [
    settings.style !== defaults.style,
    settings.candlesOnTop !== defaults.candlesOnTop,
    !samePriceLine(settings.priceLine, defaults.priceLine),
    settings.showLegend !== defaults.showLegend,
    settings.showOhlcChange !== DEFAULT_SHOW_OHLC_CHANGE,
    extremeChoiceOf(settings) !== extremeChoiceOf(defaults),
    settings.scale !== defaults.scale,
    settings.scalePriceOnly !== defaults.scalePriceOnly,
    settings.showHorzGrid !== defaults.showHorzGrid,
    settings.showVertGrid !== defaults.showVertGrid,
    settings.showDaySeparators !== defaults.showDaySeparators,
    settings.visibleBars !== defaults.visibleBars,
    settings.rightOffset !== defaults.rightOffset,
    settings.regularHoursOnly !== defaults.regularHoursOnly,
    ...dayLevelChanges,
  ].filter(Boolean).length;
}

function useDefaultPeriodSettings(period: Period): PeriodChartSettings {
  return useUiStore((s) => defaultPeriodSettings(periodProfileOf(period), s.prefs.chartPeriodTemplates));
}

export function useChartSettingsModified({ period, chartSettings }: Pick<ChartWindowState, "period" | "chartSettings">): boolean {
  return changedCount(chartSettings, useDefaultPeriodSettings(period), period) > 0;
}

export function ChartSettingsSections({ cellId, onClose, embedded = false }: { cellId: WindowId; onClose?: () => void; embedded?: boolean }) {
  const cell = useCell(cellId);
  const settings = cell.chartSettings;
  const name = useSymbolInfo(cell.symbol).data?.name ?? cell.symbol;
  const cellName = `${name} · ${PERIOD_LABEL[cell.period]}`;
  const profileLabel = PERIOD_PROFILE_LABEL[periodProfileOf(cell.period)];
  const { setChartSettings, setVisibleBars, setRightOffset, setShowLegend, setShowOhlcChange, setShowDaySeparators, setShowHorzGrid, setShowVertGrid, setRegularHoursOnly, setCandlesOnTop, setScalePriceOnly, setStyle, setScale, setPriceLine } = useLayoutStore.getState();
  const keepDateOnPeriodChange = useKeepDateOnPeriodChange();
  const regularCalendarSupported = marketFeatureOn(useMarketSource(), "regularCalendarBars");
  const crosshairSync = useCrosshairSync();
  const { setKeepDateOnPeriodChange, setCrosshairSync } = useUiStore.getState();
  const shown = shownScale(settings);
  const locked = settings.compare.length > 0;
  const defaults = useDefaultPeriodSettings(cell.period);
  const changes = changedCount(settings, defaults, cell.period);
  const minute = periodProfileOf(cell.period) === "minute";

  const pickScale = (scale: PriceScale) => {
    const next = scale === "normal" ? scale : pressScale(settings, scale);
    if (next) setScale(cellId, next);
  };
  const pickExtremes = (choice: ExtremeChoice) => {
    setChartSettings(cellId, choice === "off" ? { ...settings, showExtremes: false } : { ...settings, showExtremes: true, extremeBasis: choice });
  };
  const resetDefaults = () => {
    setChartSettings(cellId, {
      ...settings,
      style: defaults.style,
      scale: locked ? settings.scale : defaults.scale,
      visibleBars: defaults.visibleBars,
      rightOffset: defaults.rightOffset,
      showLegend: defaults.showLegend,
      showOhlcChange: DEFAULT_SHOW_OHLC_CHANGE,
      showExtremes: defaults.showExtremes,
      extremeBasis: defaults.extremeBasis,
      showHorzGrid: defaults.showHorzGrid,
      showVertGrid: defaults.showVertGrid,
      showDaySeparators: defaults.showDaySeparators,
      regularHoursOnly: defaults.regularHoursOnly,
      candlesOnTop: defaults.candlesOnTop,
      scalePriceOnly: defaults.scalePriceOnly,
      dayLevels: defaults.dayLevels,
      priceLine: defaults.priceLine,
    });
  };

  const offsetNote = rightOffsetNote(resolveRightOffset(cell.period, settings));
  const form = (
    <section aria-label="차트 설정" className="cs-form">
      <PopGroup label="봉 모양">
        <Segmented variant="plain" mode="pressed" className="pop-seg-full" label="봉 모양" options={STYLE_OPTIONS} value={settings.style} onChange={(style) => setStyle(cellId, style)} />
      </PopGroup>
      <PopGroup label="선">
        <PopSwitchRow
          label="현재가 선"
          checked={settings.priceLine.on}
          beforeSwitch={settings.priceLine.on && <LineStyleButton label="현재가 선" line={settings.priceLine} onChange={(patch) => setPriceLine(cellId, { ...settings.priceLine, ...patch })} />}
          onChange={(on) => setPriceLine(cellId, { ...settings.priceLine, on })}
        />
        {minute && <DayLevelsSection cellId={cellId} value={settings.dayLevels} />}
      </PopGroup>
      <PopGroup label="최고·최저 등락률" title="지금 보이는 봉 안에서 찾아 표시">
        <Segmented variant="plain" mode="pressed" className="pop-seg-full" label="최고·최저" options={EXTREME_CHOICES} value={extremeChoiceOf(settings)} onChange={pickExtremes} />
      </PopGroup>
      <PopGroup label="가격 축">
        <Segmented variant="plain" mode="pressed" className="pop-seg-full" label="가격 축" value={shown} onChange={pickScale}
          options={SCALES.map(({ value, label, title }): SegmentedOption<PriceScale> => ({ value, label, disabled: locked, title: locked ? (value === "log" ? LOG_LOCKED : AXIS_LOCKED) : title }))} />
        {locked && <p className="cs-note">{AXIS_LOCKED}</p>}
      </PopGroup>
      <PopGroup label="표시">
        <PopToggles>
          <PopToggle label="범례" title="현재가·지표·비교 종목 범례를 표시. 종목명·주기·봉 값(시·고·저·종·량)은 항상 보임" checked={settings.showLegend} onChange={(on) => setShowLegend(cellId, on)} />
          <PopToggle label="봉 값 옆 등락률" title="차트에 마우스를 올린 동안 시·고·저·종 옆에 직전 봉 종가 대비 %, 량 옆에 직전 봉 거래량을 100%로 본 비율 · 모든 봉 주기에 유지" checked={settings.showOhlcChange} onChange={(on) => setShowOhlcChange(cellId, on)} />
          <PopToggle label="캔들을 지표 위에" title="이동평균·볼린저·일목 등 가격 패널 지표 위에 캔들을 그림" checked={settings.candlesOnTop} onChange={(on) => setCandlesOnTop(cellId, on)} />
          <PopToggle label="가격만 축에 맞춤" title="가격 패널 지표를 제외하고 캔들 가격만으로 Y축 자동 범위를 맞춤" checked={settings.scalePriceOnly} onChange={(on) => setScalePriceOnly(cellId, on)} />
          <PopToggle label="가로 격자선" title="가격 축 눈금에 맞춘 가로선" checked={settings.showHorzGrid} onChange={(on) => setShowHorzGrid(cellId, on)} />
          <PopToggle label="세로 격자선" title="시간 축 눈금에 맞춘 세로선" checked={settings.showVertGrid} onChange={(on) => setShowVertGrid(cellId, on)} />
          <PopToggle label="날짜 구분선" title="분봉에서 날짜가 바뀌는 자리의 세로선" checked={settings.showDaySeparators} onChange={(on) => setShowDaySeparators(cellId, on)} />
          <PopToggle label="정규장만 보기" title="통합·KRX는 09:00~15:30 봉만 표시 · NXT는 전체 시간(08:00~20:00)" checked={settings.regularHoursOnly} onChange={(on) => setRegularHoursOnly(cellId, on)} />
        </PopToggles>
        {!minute && !regularCalendarSupported && <p className="cs-note">정규장만 보기는 지금 시세에서 분봉에만 적용</p>}
      </PopGroup>
      <PopGroup label="시간">
        <div className="cs-pair">
          <PopRow label="보이는 봉">
            <BarCountPicker
              label="보이는 봉"
              inputLabel="보이는 봉 수 직접 입력"
              placeholder="자동"
              min={VISIBLE_BARS_MIN}
              max={VISIBLE_BARS_MAX}
              value={settings.visibleBars}
              options={VISIBLE_BAR_OPTIONS}
              onSelect={(bars) => setVisibleBars(cellId, bars)}
              onCommitText={(text) => {
                if (text.trim() === "") return setVisibleBars(cellId, null);
                const bars = clampVisibleBars(Number(text));
                if (bars !== null) setVisibleBars(cellId, bars);
              }}
            />
          </PopRow>
          <PopRow label="오른쪽 여백" title="마지막 봉 오른쪽에 비워 두는 폭">
            <BarCountPicker
              label="오른쪽 여백"
              inputLabel="오른쪽 여백 직접 입력"
              placeholder={String(RIGHT_OFFSET_DEFAULT)}
              min={RIGHT_OFFSET_MIN}
              max={RIGHT_OFFSET_MAX}
              value={settings.rightOffset}
              options={RIGHT_OFFSET_OPTIONS}
              onSelect={(bars) => setRightOffset(cellId, bars ?? RIGHT_OFFSET_DEFAULT)}
              onCommitText={(text) => {
                if (text.trim() === "") return setRightOffset(cellId, RIGHT_OFFSET_DEFAULT);
                const bars = clampRightOffset(Number(text));
                if (bars !== null) setRightOffset(cellId, bars);
              }}
            />
          </PopRow>
        </div>
        {offsetNote !== undefined && <p className="cs-note">{offsetNote}</p>}
      </PopGroup>
      <PopGroup label="모든 차트에 함께 적용">
        <PopSwitchRow
          label="주기를 바꿔도 날짜 유지"
          title="끄면 최신 봉으로 이동 · 켜면 화면 오른쪽 끝 날짜·시각을 유지 · 과거 보기 중 분봉·일봉 전환은 항상 기준일을 유지 · 분봉은 최근 1년까지"
          checked={keepDateOnPeriodChange}
          onChange={setKeepDateOnPeriodChange}
        />
        <PopRow label="십자선 연동" title="레이아웃·주기와 무관하게 시간·날짜 기준으로 다른 차트에 십자선을 함께 표시">
          <Select
            label="십자선 연동"
            className="cs-pick"
            options={CROSSHAIR_CHOICES}
            value={crosshairSync.enabled ? crosshairSync.scope : "off"}
            onChange={(choice: CrosshairChoice) => setCrosshairSync(choice === "off" ? { ...crosshairSync, enabled: false } : { enabled: true, scope: choice })}
          />
        </PopRow>
      </PopGroup>
    </section>
  );
  const footerActions = (
    <>
      <div className="cs-reset-group">
        <TextButton className="cs-reset" disabled={changes === 0} onClick={resetDefaults}>{embedded ? "처음 값으로" : "기본값 복원"}</TextButton>
        {changes > 0 && <span className="cs-changes">{`바꾼 것 ${changes}`}</span>}
      </div>
      <button
        type="button"
        className="cs-apply-all-btn"
        title={`현재 ${profileLabel} 표시·축·시간 설정과 지표를 모든 차트의 ${profileLabel}에 적용하고 기본값으로 저장`}
        onClick={() => applyPeriodSettingsToAllWithUndo(cellId)}
      >
        {`모든 ${profileLabel}에 적용`}
      </button>
    </>
  );

  if (embedded) {
    return (
      <div className="cs-compact-layout">
        {form}
        <footer className="pop-frame-foot">{footerActions}</footer>
      </div>
    );
  }
  return (
    <PopoverFrame head={{ title: "차트 설정", aside: cellName, onClose }} footer={footerActions} className="cs-frame">
      {form}
    </PopoverFrame>
  );
}
