import type { CrosshairScope } from "../../api/generated/CrosshairScope";
import type { Period } from "../../api/generated/Period";
import { DAY_LEVEL_META } from "../../chart/dayLevels";
import { type IndicatorColor, indicatorCssColor } from "../../chart/indicators/kinds";
import { sameSign, type SignSide, withSign } from "../../chart/indicators/signLook";
import { samePriceLine } from "../../chart/priceLine";
import { clampRightOffset, resolveRightOffset, RIGHT_OFFSET_DEFAULT, RIGHT_OFFSET_PRESETS, type RightOffsetResolution } from "../../chart/rightOffset";
import { CHART_STYLE_LABEL, type ChartSettings, type ChartStyle, clampVisibleBars, DEFAULT_SHOW_OHLC_CHANGE, defaultPeriodSettings, type ExtremeBasis, PERIOD_PROFILE_LABEL, type PeriodChartSettings, periodProfileOf, type PriceScale, shownScale } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { useMarketSource } from "../../stores/kiwoomLink";
import { useCell, useLayoutStore } from "../../stores/layout";
import { endSettingPeek, peekSetting } from "../../stores/settingsPeek";
import { useCrosshairSync, useKeepDateOnPeriodChange, useUiStore } from "../../stores/ui";
import { AXIS_LOCKED, LOG_LOCKED, pressScale } from "../indicator-dialog/compareForm";
import { PopToggle } from "../overlay/PopoverFrame";
import { DropChoice, DropDivider, DropPills, DropRow, EndPeekOnClose } from "../overlay/SettingsDrop";
import { marketFeatureOn } from "../status/marketFeed";
import type { SegmentedOption } from "../ui/Segmented";
import { TextButton } from "../ui/WindowRows";
import { applyPeriodSettingsToAllWithUndo } from "./applyAll";
import { DayLevelsSection } from "./DayLevelsSection";
import { indicatorQuickColors } from "../color/quickColors";
import { LinePill, LineStyleButton } from "./LineStyleButton";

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
const VISIBLE_BAR_OPTIONS: readonly SegmentedOption<string>[] = [
  { value: "auto", label: "자동", title: "기본 봉 수 (데스크톱 130, 휴대폰 90, 분기봉·연봉은 전체)" },
  ...[60, 120, 240, 480].map((bars) => ({ value: String(bars), label: String(bars), ariaLabel: `${bars}봉` })),
];
const RIGHT_OFFSET_OPTIONS: readonly SegmentedOption<string>[] = RIGHT_OFFSET_PRESETS.map((bars) => ({ value: String(bars), label: String(bars), ariaLabel: `${bars}봉` }));
const CROSSHAIR_CHOICES = [
  { value: "off", label: "끔" },
  { value: "all", label: "모든 차트" },
  { value: "symbol", label: "같은 종목" },
  { value: "link", label: "같은 그룹", title: "같은 연동 그룹" },
] as const satisfies readonly SegmentedOption<CrosshairChoice>[];

const CANDLE_SIDES = [
  { side: "up", label: "양봉" },
  { side: "down", label: "음봉" },
] as const satisfies readonly { side: SignSide; label: string }[];

const withCandleColor = (settings: ChartSettings, side: SignSide, color: IndicatorColor | undefined): ChartSettings => ({
  ...settings,
  candleColors: withSign(settings.candleColors, { [side]: color === side ? undefined : color }),
});

type PeekedFlag = "showLegend" | "showOhlcChange" | "candlesOnTop" | "showHorzGrid" | "showVertGrid" | "showDaySeparators" | "showBarCountdown";

const withExtremes = (settings: ChartSettings, choice: ExtremeChoice): ChartSettings =>
  choice === "off" ? { ...settings, showExtremes: false } : { ...settings, showExtremes: true, extremeBasis: choice };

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
    !sameSign(settings.candleColors, defaults.candleColors),
    settings.candlesOnTop !== defaults.candlesOnTop,
    !samePriceLine(settings.priceLine, defaults.priceLine),
    !samePriceLine(settings.averageLine, defaults.averageLine),
    settings.showOwnTrades !== defaults.showOwnTrades,
    settings.showBarCountdown !== defaults.showBarCountdown,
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

export function ChartSettingsSections({ cellId }: { cellId: WindowId }) {
  const cell = useCell(cellId);
  const settings = cell.chartSettings;
  const profileLabel = PERIOD_PROFILE_LABEL[periodProfileOf(cell.period)];
  const { setChartSettings, setVisibleBars, setRightOffset, setShowLegend, setShowOhlcChange, setShowDaySeparators, setShowHorzGrid, setShowVertGrid, setRegularHoursOnly, setCandlesOnTop, setScalePriceOnly, setStyle, setScale, setPriceLine, setAverageLine, setShowOwnTrades, setShowBarCountdown } = useLayoutStore.getState();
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
  const peek = (change: ((saved: ChartSettings) => ChartSettings) | null) => (change === null ? endSettingPeek() : peekSetting("chart", change, cellId));
  const peekFlag = (flag: PeekedFlag) => (on: boolean | null) => peek(on === null ? null : (saved) => ({ ...saved, [flag]: on }));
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
      averageLine: defaults.averageLine,
      showOwnTrades: defaults.showOwnTrades,
      showBarCountdown: defaults.showBarCountdown,
      candleColors: defaults.candleColors,
    });
  };

  const offsetNote = rightOffsetNote(resolveRightOffset(cell.period, settings));
  const visibleBars = settings.visibleBars === null ? "auto" : String(settings.visibleBars);
  const rightOffset = String(settings.rightOffset);
  const listed = (options: readonly SegmentedOption<string>[], value: string) => options.some((option) => option.value === value);

  return (
    <div className="pop-frame">
      <EndPeekOnClose />
      <section aria-label="차트 설정" className="pop-frame-body cs-form">
        <DropRow label="봉">
          <DropChoice label="봉 모양" options={STYLE_OPTIONS} value={settings.style} onPeek={(style) => peek(style && ((saved) => ({ ...saved, style })))} onChange={(style) => setStyle(cellId, style)} />
        </DropRow>
        {(settings.style === "candle" || settings.style === "bar") && (
          <DropRow label="봉 색" name="봉 색" title="색을 따로 고르지 않은 거래량·거래대금 막대도 함께 바뀜">
            <DropPills>
              {CANDLE_SIDES.map(({ side, label }) => {
                const color = settings.candleColors?.[side] ?? side;
                return (
                  <span key={side} className="drop-pill cs-candle" data-on="">
                    <span aria-hidden="true">{label}</span>
                    <LineStyleButton<IndicatorColor>
                      label={label}
                      line={{ color }}
                      css={indicatorCssColor(color)}
                      quick={indicatorQuickColors(side)}
                      onPeek={(patch) => peek(patch && ((saved) => withCandleColor(saved, side, patch.color)))}
                      onChange={(patch) => setChartSettings(cellId, withCandleColor(settings, side, patch.color))}
                    />
                  </span>
                );
              })}
            </DropPills>
          </DropRow>
        )}
        <DropRow label="가격 축" note={locked && <p className="drop-note">{AXIS_LOCKED}</p>}>
          <DropChoice
            label="가격 축"
            value={shown}
            onChange={pickScale}
            options={SCALES.map(({ value, label, title }): SegmentedOption<PriceScale> => ({ value, label, disabled: locked, title: locked ? (value === "log" ? LOG_LOCKED : AXIS_LOCKED) : title }))}
          />
        </DropRow>
        <DropRow label="최고·최저" title="지금 보이는 봉 안에서 찾아 표시">
          <DropChoice
            label="최고·최저 등락률"
            options={EXTREME_CHOICES}
            value={extremeChoiceOf(settings)}
            onPeek={(choice) => peek(choice && ((saved) => withExtremes(saved, choice)))}
            onChange={(choice) => setChartSettings(cellId, withExtremes(settings, choice))}
          />
        </DropRow>
        <DropDivider />
        <DropRow label="선" name="선">
          <DropPills>
            <LinePill
              label="현재가"
              name="현재가 선"
              switchName="현재가 선"
              line={settings.priceLine}
              onPeek={(patch) => peek(patch && ((saved) => ({ ...saved, priceLine: { ...saved.priceLine, ...patch } })))}
              onChange={(patch) => setPriceLine(cellId, { ...settings.priceLine, ...patch })}
            />
            <LinePill
              label="내 평단"
              name="내 평단 선"
              switchName="내 평단 선"
              title="주문 계좌에 들고 있는 종목의 평균단가"
              line={settings.averageLine}
              onPeek={(patch) => peek(patch && ((saved) => ({ ...saved, averageLine: { ...saved.averageLine, ...patch } })))}
              onChange={(patch) => setAverageLine(cellId, { ...settings.averageLine, ...patch })}
            />
          </DropPills>
        </DropRow>
        {minute && <DayLevelsSection cellId={cellId} value={settings.dayLevels} onPeek={peek} />}
        <DropDivider />
        <DropRow label="표시" name="표시" note={!minute && !regularCalendarSupported && <p className="drop-note">정규장만 보기는 지금 시세에서 분봉에만 적용</p>}>
          <DropPills>
          <PopToggle label="범례" title="현재가·지표·비교 종목 범례를 표시. 종목명·주기·봉 값(시·고·저·종·량·대금)은 항상 보임" checked={settings.showLegend} onPeek={peekFlag("showLegend")} onChange={(on) => setShowLegend(cellId, on)} />
          <PopToggle label="봉 값 옆 등락률" title="차트에 마우스를 올린 동안 시·고·저·종 옆에 직전 봉 종가 대비 %, 량·대금 옆에 직전 봉 값을 100%로 본 비율 · 모든 봉 주기에 유지" checked={settings.showOhlcChange} onPeek={peekFlag("showOhlcChange")} onChange={(on) => setShowOhlcChange(cellId, on)} />
          <PopToggle label="캔들을 지표 위에" title="이동평균·볼린저·일목 등 가격 패널 지표 위에 캔들을 그림" checked={settings.candlesOnTop} onPeek={peekFlag("candlesOnTop")} onChange={(on) => setCandlesOnTop(cellId, on)} />
          <PopToggle label="가격만 축에 맞춤" title="가격 패널 지표를 제외하고 캔들 가격만으로 Y축 자동 범위를 맞춤" checked={settings.scalePriceOnly} onChange={(on) => setScalePriceOnly(cellId, on)} />
          <PopToggle label="가로 격자선" title="가격 축 눈금에 맞춘 가로선" checked={settings.showHorzGrid} onPeek={peekFlag("showHorzGrid")} onChange={(on) => setShowHorzGrid(cellId, on)} />
          <PopToggle label="세로 격자선" title="시간 축 눈금에 맞춘 세로선" checked={settings.showVertGrid} onPeek={peekFlag("showVertGrid")} onChange={(on) => setShowVertGrid(cellId, on)} />
          <PopToggle label="날짜 구분선" title="분봉에서 날짜가 바뀌는 자리의 세로선" checked={settings.showDaySeparators} onPeek={peekFlag("showDaySeparators")} onChange={(on) => setShowDaySeparators(cellId, on)} />
          <PopToggle label="내 매매" title="주문 계좌로 최근 3개월 동안 사고판 봉에 세모 표시" checked={settings.showOwnTrades} onChange={(on) => setShowOwnTrades(cellId, on)} />
          <PopToggle label="봉 남은 시간" title="분봉에서 지금 봉이 끝날 때까지 남은 시간을 현재가 아래에 표시" checked={settings.showBarCountdown} onPeek={peekFlag("showBarCountdown")} onChange={(on) => setShowBarCountdown(cellId, on)} />
          <PopToggle label="정규장만 보기" title="통합·KRX는 09:00~15:30 봉만 표시 · NXT는 전체 시간(08:00~20:00)" checked={settings.regularHoursOnly} onChange={(on) => setRegularHoursOnly(cellId, on)} />
          </DropPills>
        </DropRow>
        <DropDivider />
        <DropRow label="보이는 봉">
          <DropChoice
            label="보이는 봉"
            options={VISIBLE_BAR_OPTIONS}
            value={listed(VISIBLE_BAR_OPTIONS, visibleBars) ? visibleBars : null}
            custom={{
              label: "보이는 봉 수 직접 입력",
              shown: listed(VISIBLE_BAR_OPTIONS, visibleBars) ? null : `${visibleBars}봉`,
              initial: settings.visibleBars === null ? "" : visibleBars,
              invalidHint: "숫자로 적어 주세요 · 비우면 자동",
              onCommit: (text) => {
                const bars = text.trim() === "" ? null : clampVisibleBars(Number(text));
                if (bars === null && text.trim() !== "") return false;
                setVisibleBars(cellId, bars);
                return true;
              },
            }}
            onChange={(bars) => setVisibleBars(cellId, bars === "auto" ? null : Number(bars))}
          />
        </DropRow>
        <DropRow label="여백" title="마지막 봉 오른쪽에 비워 두는 폭" note={offsetNote !== undefined && <p className="drop-note">{offsetNote}</p>}>
          <DropChoice
            label="오른쪽 여백"
            options={RIGHT_OFFSET_OPTIONS}
            value={listed(RIGHT_OFFSET_OPTIONS, rightOffset) ? rightOffset : null}
            custom={{
              label: "오른쪽 여백 직접 입력",
              shown: listed(RIGHT_OFFSET_OPTIONS, rightOffset) ? null : `${rightOffset}봉`,
              initial: rightOffset,
              invalidHint: `숫자로 적어 주세요 · 비우면 ${RIGHT_OFFSET_DEFAULT}봉`,
              onCommit: (text) => {
                const bars = text.trim() === "" ? RIGHT_OFFSET_DEFAULT : clampRightOffset(Number(text));
                if (bars === null) return false;
                setRightOffset(cellId, bars);
                return true;
              },
            }}
            onChange={(bars) => setRightOffset(cellId, Number(bars))}
          />
        </DropRow>
        <DropDivider />
        <DropRow label="모든 차트" name="모든 차트에 함께 적용">
          <DropPills>
            <PopToggle label="주기를 바꿔도 날짜 유지" title="끄면 최신 봉으로 이동 · 켜면 화면 오른쪽 끝 날짜·시각을 유지 · 과거 보기 중 분봉·일봉 전환은 항상 기준일을 유지 · 분봉은 최근 1년까지" checked={keepDateOnPeriodChange} onChange={setKeepDateOnPeriodChange} />
          </DropPills>
        </DropRow>
        <DropRow label="십자선" title="레이아웃·주기와 무관하게 시간·날짜 기준으로 다른 차트에 십자선을 함께 표시">
          <DropChoice<CrosshairChoice>
            label="십자선 연동"
            options={CROSSHAIR_CHOICES}
            value={crosshairSync.enabled ? crosshairSync.scope : "off"}
            onChange={(choice) => setCrosshairSync(choice === "off" ? { ...crosshairSync, enabled: false } : { enabled: true, scope: choice })}
          />
        </DropRow>
      </section>
      <footer className="pop-frame-foot">
        <div className="cs-reset-group">
          <TextButton disabled={changes === 0} onClick={resetDefaults}>처음 값으로</TextButton>
          {changes > 0 && <span className="cs-changes">{`바꾼 것 ${changes}`}</span>}
        </div>
        <TextButton title={`현재 ${profileLabel} 표시·축·시간 설정과 지표를 모든 차트의 ${profileLabel}에 적용하고 기본값으로 저장`} onClick={() => applyPeriodSettingsToAllWithUndo(cellId)}>
          {`모든 ${profileLabel}에 적용`}
        </TextButton>
      </footer>
    </div>
  );
}
