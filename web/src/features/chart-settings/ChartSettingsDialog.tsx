import { type KeyboardEvent, type ReactNode, useId, useState } from "react";
import type { CrosshairScope } from "../../api/generated/CrosshairScope";
import type { Period } from "../../api/generated/Period";
import { sameDayLevels } from "../../chart/dayLevels";
import { samePriceLine } from "../../chart/priceLine";
import { clampRightOffset, resolveRightOffset, RIGHT_OFFSET_DEFAULT, RIGHT_OFFSET_MAX, RIGHT_OFFSET_MIN, RIGHT_OFFSET_PRESETS, type RightOffsetResolution } from "../../chart/rightOffset";
import { CHART_STYLE_LABEL, type ChartSettings, type ChartStyle, clampVisibleBars, DEFAULT_SHOW_OHLC_CHANGE, defaultPeriodSettings, type ExtremeBasis, PERIOD_PROFILE_LABEL, type PeriodChartSettings, periodProfileOf, type PriceScale, shownScale, VISIBLE_BARS_MAX, VISIBLE_BARS_MIN } from "../../chart/settings";
import { useSymbolInfo } from "../../api/queries";
import { PERIOD_LABEL } from "../../lib/symbol";
import { useMarketSource } from "../../stores/kiwoomLink";
import { type ChartWindowState, useCell, useLayoutStore } from "../../stores/layout";
import { useCrosshairSync, useKeepDateOnPeriodChange, useUiStore } from "../../stores/ui";
import { AXIS_LOCKED, LOG_LOCKED, pressScale, stepIndex } from "../indicator-dialog/compareForm";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { marketFeatureOn } from "../status/marketFeed";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import { TextButton } from "../ui/WindowRows";
import type { WindowId } from "../../layout/kinds";
import { applyPeriodSettingsToAllWithUndo } from "./applyAll";
import { DayLevelsSection } from "./DayLevelsSection";
import { PriceLineRow } from "./PriceLineRow";
import { CHART_SETTINGS_SECTIONS, type ChartSettingsSectionId } from "./menus";

const BAR_PRESETS = [null, 60, 120, 240, 480] as const;
const STYLE_OPTIONS = (Object.entries(CHART_STYLE_LABEL) as [ChartStyle, string][]).map(([value, label]): SegmentedOption<ChartStyle> => ({ value, label }));
const SCALES = [
  { value: "normal", label: "일반", title: "가격 그대로" },
  { value: "log", label: "로그", title: "로그 축 (L)" },
  { value: "percent", label: "%", title: "가격축을 화면 왼쪽 끝 봉 기준 % 변화로" },
] as const satisfies readonly { value: PriceScale; label: string; title: string }[];
const EXTREME_BASES = [
  { value: "last", label: "현재가 대비", title: "최고가·최저가가 화면 오른쪽 끝 봉 종가보다 몇 % 높고 낮은지" },
  { value: "extreme", label: "고가·저가 대비", title: "화면 오른쪽 끝 봉 종가가 최고가보다 몇 % 내렸고 최저가보다 몇 % 올랐는지" },
] as const satisfies readonly SegmentedOption<ExtremeBasis>[];
const BAR_PRESET_OPTIONS = BAR_PRESETS.map((bars): SegmentedOption<string> => ({ value: String(bars), label: bars ?? "자동", title: bars === null ? "기본 봉 수 (데스크톱 130, 휴대폰 90, 분기봉·연봉은 전체)" : undefined }));
const RIGHT_OFFSET_PRESET_OPTIONS = RIGHT_OFFSET_PRESETS.map((bars): SegmentedOption<string> => ({ value: String(bars), label: String(bars) }));
const CROSSHAIR_SCOPES = [
  { value: "all", label: "모든 차트" },
  { value: "symbol", label: "같은 종목" },
  { value: "link", label: "같은 연동 색" },
] as const satisfies readonly SegmentedOption<CrosshairScope>[];

function rightOffsetNote(resolution: RightOffsetResolution): string {
  switch (resolution.kind) {
    case "wholeHistory":
      return "전체 기간을 보는 중에는 최대 2.5봉";
    case "ichimoku":
      return `일목균형표 구름이 보이게 ${resolution.bars}봉으로 늘림`;
    case "configured":
      return "마지막 봉 오른쪽에 비워 두는 폭";
    default: {
      const _exhaustive: never = resolution;
      return _exhaustive;
    }
  }
}

function isSectionModified(sectionId: ChartSettingsSectionId, settings: ChartSettings, defaults: PeriodChartSettings, period: Period): boolean {
  if (sectionId === "bars") {
    return settings.style !== defaults.style
      || settings.candlesOnTop !== defaults.candlesOnTop
      || settings.showLegend !== defaults.showLegend
      || settings.showOhlcChange !== DEFAULT_SHOW_OHLC_CHANGE
      || settings.showExtremes !== defaults.showExtremes
      || settings.extremeBasis !== defaults.extremeBasis
      || !samePriceLine(settings.priceLine, defaults.priceLine)
      || (periodProfileOf(period) === "minute" && !sameDayLevels(settings.dayLevels, defaults.dayLevels));
  }
  if (sectionId === "axes") {
    return settings.scale !== defaults.scale
      || settings.scalePriceOnly !== defaults.scalePriceOnly
      || settings.showHorzGrid !== defaults.showHorzGrid
      || settings.showVertGrid !== defaults.showVertGrid
      || settings.showDaySeparators !== defaults.showDaySeparators;
  }
  return settings.visibleBars !== defaults.visibleBars
    || settings.rightOffset !== defaults.rightOffset
    || settings.regularHoursOnly !== defaults.regularHoursOnly;
}

function useDefaultPeriodSettings(period: Period): PeriodChartSettings {
  return useUiStore((s) => defaultPeriodSettings(periodProfileOf(period), s.prefs.chartPeriodTemplates));
}

const anySectionModified = (settings: ChartSettings, defaults: PeriodChartSettings, period: Period): boolean =>
  CHART_SETTINGS_SECTIONS.some((section) => isSectionModified(section.id, settings, defaults, period));

export function useChartSettingsModified({ period, chartSettings }: Pick<ChartWindowState, "period" | "chartSettings">): boolean {
  return anySectionModified(chartSettings, useDefaultPeriodSettings(period), period);
}

const SHORT_SECTION_LABEL: Record<ChartSettingsSectionId, string> = {
  bars: "봉·선",
  axes: "축·눈금",
  time: "시간",
};

export function ChartSettingsSections({ cellId, onClose, embedded = false }: { cellId: WindowId; onClose?: () => void; embedded?: boolean }) {
  const cell = useCell(cellId);
  const settings = cell.chartSettings;
  const name = useSymbolInfo(cell.symbol).data?.name ?? cell.symbol;
  const cellName = `${name} · ${PERIOD_LABEL[cell.period]}`;
  const profileLabel = PERIOD_PROFILE_LABEL[periodProfileOf(cell.period)];
  const { setChartSettings, setVisibleBars, setRightOffset, setShowExtremes, setShowLegend, setShowOhlcChange, setExtremeBasis, setShowDaySeparators, setShowHorzGrid, setShowVertGrid, setRegularHoursOnly, setCandlesOnTop, setScalePriceOnly, setStyle, setScale } = useLayoutStore.getState();
  const keepDateOnPeriodChange = useKeepDateOnPeriodChange();
  const regularCalendarSupported = marketFeatureOn(useMarketSource(), "regularCalendarBars");
  const crosshairSync = useCrosshairSync();
  const { setKeepDateOnPeriodChange, setCrosshairSync } = useUiStore.getState();
  const [activeSection, setActiveSection] = useState<ChartSettingsSectionId>("bars");
  const id = useId();
  const shown = shownScale(settings);
  const locked = settings.compare.length > 0;
  const defaults = useDefaultPeriodSettings(cell.period);
  const anyModified = anySectionModified(settings, defaults, cell.period);
  const currentMeta = CHART_SETTINGS_SECTIONS.find((s) => s.id === activeSection)!;

  const pickScale = (scale: PriceScale) => {
    const next = scale === "normal" ? scale : pressScale(settings, scale);
    if (next) setScale(cellId, next);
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

  const renderForm = (): ReactNode => {
    if (activeSection === "bars") {
      return (
        <div className="cs-group">
          <div className="cs-row"><span className="cs-name">봉 모양</span><Segmented variant="plain" mode="pressed" label="봉 모양" options={STYLE_OPTIONS} value={settings.style} onChange={(style) => setStyle(cellId, style)} /></div>
          <SettingSwitch label="캔들을 지표 위에" detail="가격 패널 지표보다 앞에 그림" title="이동평균·볼린저·일목 등 가격 패널 지표 위에 캔들을 그림" checked={settings.candlesOnTop} onChange={(on) => setCandlesOnTop(cellId, on)} />
          <PriceLineRow cellId={cellId} value={settings.priceLine} />
          <div className="cs-divider" />
          <SettingSwitch label="범례" detail="지표·비교 종목 값을 왼쪽 위에 표시" title="현재가·지표·비교 종목 범례를 표시. 종목명·주기·봉 값(시·고·저·종)은 항상 보임" checked={settings.showLegend} onChange={(on) => setShowLegend(cellId, on)} />
          <SettingSwitch label="봉 값 등락률" detail="시·고·저·종 옆에 직전 봉 대비 %" title="차트에 마우스를 올린 동안 시·고·저·종 옆에 직전 봉 종가 대비 % · 모든 봉 주기에 유지" checked={settings.showOhlcChange} onChange={(on) => setShowOhlcChange(cellId, on)} />
          <div className="cs-divider" />
          <SettingSwitch label="화면 내 최고·최저" detail="보이는 봉 안에서 찾아 표시" title="지금 보이는 봉 안에서 찾아 표시" checked={settings.showExtremes} onChange={(on) => setShowExtremes(cellId, on)} />
          <div className="cs-row cs-wrap">
            <span className="cs-name">최고·최저 등락률</span>
            <Segmented variant="plain" mode="pressed" label="최고·최저 등락률" options={EXTREME_BASES.map((option): SegmentedOption<ExtremeBasis> => ({ ...option, disabled: !settings.showExtremes }))} value={settings.extremeBasis} onChange={(basis) => setExtremeBasis(cellId, basis)} />
          </div>
          {periodProfileOf(cell.period) === "minute" && (
            <>
              <div className="cs-divider" />
              <DayLevelsSection cellId={cellId} value={settings.dayLevels} />
            </>
          )}
        </div>
      );
    }
    if (activeSection === "axes") {
      return (
        <div className="cs-group">
          <div className="cs-row">
            <span className="cs-name">가격 축</span>
            <Segmented variant="plain" mode="pressed" label="가격 축" value={shown} onChange={pickScale}
              options={SCALES.map(({ value, label, title }): SegmentedOption<PriceScale> => ({ value, label, disabled: locked, title: locked ? (value === "log" ? LOG_LOCKED : AXIS_LOCKED) : title }))} />
          </div>
          {locked && <p className="cs-note">{AXIS_LOCKED}</p>}
          <SettingSwitch label="가격만 축에 맞춤" detail="가격 패널 지표를 제외하고 캔들 가격만으로 Y축 자동 범위를 맞춤" checked={settings.scalePriceOnly} onChange={(on) => setScalePriceOnly(cellId, on)} />
          <div className="cs-divider" />
          <SettingSwitch label="가로 격자선" detail="가격 축 눈금에 맞춰 가로선을 표시" checked={settings.showHorzGrid} onChange={(on) => setShowHorzGrid(cellId, on)} />
          <SettingSwitch label="세로 격자선" detail="시간 축 눈금에 맞춰 세로선을 표시" checked={settings.showVertGrid} onChange={(on) => setShowVertGrid(cellId, on)} />
          <SettingSwitch label="날짜 구분선" detail="분봉에서 날짜가 바뀌는 자리에 세로선" checked={settings.showDaySeparators} onChange={(on) => setShowDaySeparators(cellId, on)} />
        </div>
      );
    }
    return (
      <div className="cs-group">
        <BarPresetControl
          label="화면에 보이는 봉"
          inputLabel="보이는 봉 수 직접 입력"
          placeholder="자동"
          min={VISIBLE_BARS_MIN}
          max={VISIBLE_BARS_MAX}
          inputValue={settings.visibleBars === null ? "" : String(settings.visibleBars)}
          presetValue={String(settings.visibleBars)}
          options={BAR_PRESET_OPTIONS}
          onCommitText={(text) => {
            if (text.trim() === "") return setVisibleBars(cellId, null);
            const bars = clampVisibleBars(Number(text));
            if (bars !== null) setVisibleBars(cellId, bars);
          }}
          onSelectPreset={(bars) => setVisibleBars(cellId, bars === "null" ? null : Number(bars))}
        />
        <div className="cs-divider" />
        <BarPresetControl
          label="오른쪽 여백"
          inputLabel="오른쪽 여백 직접 입력"
          placeholder={String(RIGHT_OFFSET_DEFAULT)}
          min={RIGHT_OFFSET_MIN}
          max={RIGHT_OFFSET_MAX}
          inputValue={String(settings.rightOffset)}
          presetValue={String(settings.rightOffset)}
          options={RIGHT_OFFSET_PRESET_OPTIONS}
          note={rightOffsetNote(resolveRightOffset(cell.period, settings))}
          noteLive
          onCommitText={(text) => {
            if (text.trim() === "") return setRightOffset(cellId, RIGHT_OFFSET_DEFAULT);
            const bars = clampRightOffset(Number(text));
            if (bars !== null) setRightOffset(cellId, bars);
          }}
          onSelectPreset={(bars) => setRightOffset(cellId, Number(bars))}
        />
        <div className="cs-divider" />
        <SettingSwitch
          label="정규장만 보기"
          detail={regularCalendarSupported ? "통합·KRX는 09:00~15:30 봉만 표시 · NXT는 전체 시간(08:00~20:00)" : "통합·KRX 분봉만 09:00~15:30 적용 · 일봉 이상은 현재 시세에서 미적용 · NXT는 전체 시간"}
          checked={settings.regularHoursOnly}
          onChange={(on) => setRegularHoursOnly(cellId, on)}
        />
        <div className="cs-divider" />
        <SettingSwitch
          label="주기를 바꿔도 보던 날짜 유지"
          scope="모든 차트"
          detail="끄면 최신 봉으로 이동 · 켜면 화면 오른쪽 끝 날짜·시각을 유지 · 과거 보기 중 분봉·일봉 전환은 항상 기준일을 유지 · 분봉은 최근 1년까지"
          checked={keepDateOnPeriodChange}
          onChange={setKeepDateOnPeriodChange}
        />
        <div className="cs-divider" />
        <SettingSwitch
          label="십자선 연동"
          scope="모든 차트"
          detail="레이아웃·주기와 무관하게 시간·날짜 기준으로 다른 차트에 십자선을 함께 표시"
          checked={crosshairSync.enabled}
          onChange={(enabled) => setCrosshairSync({ ...crosshairSync, enabled })}
        />
        <div className="cs-row cs-wrap">
          <span className="cs-name">연동 범위</span>
          <Segmented
            variant="plain"
            mode="pressed"
            label="십자선 연동 범위"
            options={CROSSHAIR_SCOPES.map((option): SegmentedOption<CrosshairScope> => ({ ...option, disabled: !crosshairSync.enabled }))}
            value={crosshairSync.scope}
            onChange={(scope) => setCrosshairSync({ ...crosshairSync, scope })}
          />
        </div>
      </div>
    );
  };

  const tabId = (sectionId: ChartSettingsSectionId) => `${id}-tab-${sectionId}`;
  const handleNavKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const currentIndex = CHART_SETTINGS_SECTIONS.findIndex((s) => s.id === activeSection);
    const next = CHART_SETTINGS_SECTIONS[stepIndex(currentIndex, event.key === "ArrowRight" ? 1 : -1, CHART_SETTINGS_SECTIONS.length)];
    if (!next) return;
    setActiveSection(next.id);
    document.getElementById(tabId(next.id))?.focus();
  };

  const tabs = (
    <nav className="ui-seg cs-dock-pills" data-variant="plain" data-size="sm" role="tablist" aria-label="차트 설정 메뉴" onKeyDown={handleNavKeyDown}>
      {CHART_SETTINGS_SECTIONS.map((s) => (
        <button
          key={s.id}
          id={tabId(s.id)}
          type="button"
          role="tab"
          aria-label={s.label}
          aria-selected={activeSection === s.id}
          data-modified={isSectionModified(s.id, settings, defaults, cell.period) ? "true" : undefined}
          className="ui-seg-item cs-dock-pill"
          title={s.label}
          onClick={() => setActiveSection(s.id)}
        >
          <span>{SHORT_SECTION_LABEL[s.id]}</span>
          <span aria-hidden="true" className="cs-mod-dot" />
        </button>
      ))}
    </nav>
  );
  const content = (
    <section role="region" aria-label={embedded ? currentMeta.label : undefined} aria-labelledby={embedded ? undefined : `${id}-${activeSection}`} className="cs-content">
      <div className="cs-pane-scroll">
        {!embedded && (
          <header className="cs-pane-head">
            <h3 id={`${id}-${activeSection}`} className="cs-pane-title">{currentMeta.label}</h3>
          </header>
        )}
        {renderForm()}
      </div>
    </section>
  );
  const footerActions = (
    <>
      <TextButton className="cs-reset" disabled={!anyModified} onClick={resetDefaults}>기본값 복원</TextButton>
      <button
        type="button"
        className="cs-apply-all-btn"
        title={`이 칸 ${profileLabel}에만 · 바로 반영. 현재 ${profileLabel} 표시·축·시간 설정과 지표를 모든 차트의 ${profileLabel}에 적용하고 기본값으로 저장`}
        onClick={() => applyPeriodSettingsToAllWithUndo(cellId)}
      >
        {`${profileLabel}에 모두 적용`}
      </button>
    </>
  );

  if (embedded) {
    return (
      <div className="cs-compact-layout">
        {tabs}
        {content}
        <footer className="pop-frame-foot">{footerActions}</footer>
      </div>
    );
  }
  return (
    <PopoverFrame head={{ title: "차트 설정", aside: cellName, onClose }} footer={footerActions} className="cs-frame">
      {tabs}
      {content}
    </PopoverFrame>
  );
}

function BarPresetControl({
  label,
  inputLabel,
  placeholder,
  min,
  max,
  inputValue,
  presetValue,
  options,
  note,
  noteLive = false,
  onCommitText,
  onSelectPreset,
}: {
  label: string;
  inputLabel: string;
  placeholder: string;
  min: number;
  max: number;
  inputValue: string;
  presetValue: string;
  options: readonly SegmentedOption<string>[];
  note?: string;
  noteLive?: boolean;
  onCommitText(text: string): void;
  onSelectPreset(value: string): void;
}) {
  const [draft, setDraft] = useState<{ readonly base: string; readonly text: string } | null>(null);
  const activeDraft = draft !== null && draft.base === inputValue ? draft.text : null;
  const commit = () => {
    if (activeDraft === null) return;
    setDraft(null);
    onCommitText(activeDraft);
  };
  return (
    <>
      <div className="cs-row">
        <span className="cs-name">{label}</span>
        <input
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          step={1}
          aria-label={inputLabel}
          placeholder={placeholder}
          className="ui-field cs-input"
          value={activeDraft ?? inputValue}
          onChange={(e) => setDraft({ base: inputValue, text: e.currentTarget.value })}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            }
          }}
        />
        <span className="cs-unit">봉</span>
      </div>
      <Segmented
        variant="plain"
        mode="pressed"
        label={label}
        options={options}
        value={presetValue}
        className="cs-presets"
        onChange={(value) => {
          setDraft(null);
          onSelectPreset(value);
        }}
      />
      {note !== undefined && <p className="cs-note" aria-live={noteLive ? "polite" : undefined}>{note}</p>}
    </>
  );
}

function SettingSwitch({ label, detail, title = detail, scope, checked, onChange }: { label: string; detail: string; title?: string; scope?: string; checked: boolean; onChange(on: boolean): void }) {
  return (
    <Switch
      checked={checked}
      title={title}
      size="sm"
      className="cs-switch"
      label={
        <span className="cs-switch-text">
          <span className={scope ? "cs-name cs-name-row" : "cs-name"}>
            <span>{label}</span>
            {scope && <span className="ui-badge cs-scope-tag" data-tone="accent">{scope}</span>}
          </span>
          <span className="cs-detail">{detail}</span>
        </span>
      }
      onChange={onChange}
    />
  );
}
