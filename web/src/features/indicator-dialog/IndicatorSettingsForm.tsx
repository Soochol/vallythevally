import { Fragment, type ReactNode, useEffect, useId, useState, useSyncExternalStore } from "react";
import type { MaMethod } from "../../api/generated/MaMethod";
import type { ScrubField } from "../../chart/indicators/scrubValue";
import { applyPrimaryColor, colorLine, editablePartsOf, hasLineWidth, indicatorCssColor, isDashedIndicatorColor, KINDS, partColor, setPartColor, shownColor } from "../../chart/indicators/kinds";
import { loadValidator } from "../../chart/indicators/validate";
import { BAR_OPACITY_MAX, BAR_OPACITY_MIN, DEFAULT_ICHIMOKU_STYLE, DEFAULT_VOLUME_OVERLAY_HEIGHT, ICHIMOKU_CLOUD_OPACITY_MAX, ICHIMOKU_CLOUD_OPACITY_MIN, VOLUME_OVERLAY_HEIGHT_MAX, VOLUME_OVERLAY_HEIGHT_MIN, VOLUME_OVERLAY_HEIGHT_STEP, type IchimokuStyle, type LineWidth } from "../../chart/settings";
import { readChartBackgroundHex } from "../../chart/theme";
import { appliedThemeKey, DEFAULT_THEME_KEY, subscribeTheme } from "../../persist/theme";
import { Errors, Row } from "../../ui/DialogParts";
import { Segmented } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import { ColorTable } from "../color/ColorTable";
import { DASHED_INDICATOR_SWATCHES, LEGACY_INDICATOR_SWATCHES, PART_INDICATOR_SWATCHES } from "../color/indicatorSwatches";
import { useColorMore } from "../color/colorMore";
import { canOverlayPrice, draftSpecShape, hasBarOpacity, hasOverlayHeight, indicatorPeriodNotice, placeErrors, type Draft, type FieldError, type Validate } from "./indicatorForm";

const METHODS = [
  ["sma", "단순"],
  ["ema", "지수"],
] as const satisfies readonly (readonly [MaMethod, string])[];
const WIDTHS = [
  [1, "1"],
  [2, "2"],
  [3, "3"],
  [4, "4"],
  [5, "5"],
] as const satisfies readonly (readonly [LineWidth, string])[];

const PERIOD_PRESETS = ["5", "20", "60", "120"] as const;

const ICHIMOKU_PERIOD_PRESETS = [
  { label: "표준 (9·26·52)", conversion: "9", base: "26", spanB: "52", displacement: "26" },
  { label: "단기 (7·22·44)", conversion: "7", base: "22", spanB: "44", displacement: "22" },
] as const;

const ICHIMOKU_TOGGLES: readonly (readonly [key: keyof Pick<IchimokuStyle, "showCloud" | "showConversion" | "showBase" | "showSpanA" | "showSpanB" | "showLagging">, label: string])[] = [
  ["showCloud", "구름대"],
  ["showConversion", "전환선"],
  ["showBase", "기준선"],
  ["showSpanA", "선행스팬 1"],
  ["showSpanB", "선행스팬 2"],
  ["showLagging", "후행스팬"],
];

const percent = (opacity: number) => Math.round(opacity * 100);

const NUMBER_INPUT =
  "ui-field w-24 disabled:text-[var(--text-off)]";

export function useValidator(): Validate | "loading" | "failed" {
  const [validate, setValidate] = useState<Validate | "loading" | "failed">("loading");
  useEffect(() => {
    let live = true;
    loadValidator().then(
      (v) => live && setValidate(() => v),
      (e: unknown) => {
        console.error("지표 검사기를 불러오지 못했습니다", e);
        if (live) setValidate("failed");
      },
    );
    return () => {
      live = false;
    };
  }, []);
  return validate;
}

export interface NumberFieldRow {
  field: ScrubField;
  inputId: string;
  text: string;
  errors: readonly string[];
  enabled: boolean;
  toggle: ReactNode;
  presets: ReactNode;
  setText(value: string): void;
}

export function IndicatorSettingsForm({ draft, errors, onChange, lineSample = true, foldColors = false, startColorsFolded = false, only, renderNumber }: {
  draft: Draft;
  errors: readonly FieldError[];
  onChange(draft: Draft): void;
  lineSample?: boolean;
  foldColors?: boolean;
  startColorsFolded?: boolean;
  only?: "values" | "line";
  renderNumber?: (row: NumberFieldRow) => ReactNode;
}) {
  const ids = useId();
  const more = useColorMore();
  const themeKey = useSyncExternalStore(subscribeTheme, () => appliedThemeKey(), () => DEFAULT_THEME_KEY);
  const kind = draft.form.kind;
  const spec = draftSpecShape(draft.form);
  const color = shownColor(spec, draft.colors);
  const partControls = editablePartsOf(spec);
  const placed = placeErrors(kind, errors);
  const setText = (key: string, value: string) => onChange({ ...draft, form: { ...draft.form, text: { ...draft.form.text, [key]: value } } });
  const setEnabled = (key: string, on: boolean) => onChange({ ...draft, form: { ...draft.form, enabled: { ...draft.form.enabled, [key]: on } } });
  const lined = colorLine(spec) !== null;
  const showWidth = hasLineWidth(spec);
  const showValues = only !== "line";
  const showLine = only !== "values" && lined;
  const showColors = only !== "values" && (showWidth || partControls.length > 0);
  const notice = showValues ? indicatorPeriodNotice(kind) : null;
  const chartBg = themeKey ? readChartBackgroundHex() : "";
  const css = indicatorCssColor(color, chartBg);
  return <div className="@container ind-form">
    {notice && <p className="ind-form-note">{notice}</p>}
    {showLine && lineSample && <svg role="img" aria-label="선 미리보기" className="h-[60px] w-full flex-none rounded-m bg-chart-bg shadow-[inset_0_0_0_1px_var(--line)]" viewBox="0 0 636 60" preserveAspectRatio="none" fill="none">
      <path d="M0 44 C 50 42, 80 18, 140 24 S 230 48, 290 38 S 390 8, 450 16 S 560 34, 636 12" stroke={css} strokeWidth={draft.width} strokeDasharray={isDashedIndicatorColor(color) ? "4 3" : undefined} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>}
    <div className={showValues && showColors ? "ind-form-grid @min-[600px]:grid-cols-[minmax(0,1fr)_320px]" : "ind-form-cols"}>
      {showValues && <section aria-labelledby={`${ids}-values`} className="ind-form-sec">
        <h4 id={`${ids}-values`} className="ind-form-heading">설정값</h4>
        {KINDS[kind].fields.length === 0 && <p className="ind-form-empty">정할 값이 없는 지표입니다.</p>}
        {kind === "ichimoku" && (
          <Row label="기간 프리셋">
            <span role="group" aria-label="일목균형표 기간 프리셋" className="flex flex-wrap items-center gap-2">
              {ICHIMOKU_PERIOD_PRESETS.map((preset) => {
                const active =
                  draft.form.text.conversion === preset.conversion
                  && draft.form.text.base === preset.base
                  && draft.form.text.spanB === preset.spanB
                  && draft.form.text.displacement === preset.displacement;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    aria-pressed={active}
                    className="ind-form-preset"
                    onClick={() => onChange({
                      ...draft,
                      form: {
                        ...draft.form,
                        text: {
                          ...draft.form.text,
                          conversion: preset.conversion,
                          base: preset.base,
                          spanB: preset.spanB,
                          displacement: preset.displacement,
                        },
                      },
                    })}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </span>
          </Row>
        )}
        {KINDS[kind].fields.map((f) => {
          if (f.type === "flag" && f.visibleWhen && !f.visibleWhen.oneOf.includes(draft.form.text[f.visibleWhen.key] ?? "")) return null;
          const errors = placed.byField[f.key] ?? [];
          const inputId = `${ids}-${f.key}`;
          const errorId = `${inputId}-error`;
          const text = draft.form.text[f.key] ?? "";
          if (f.type === "method") {
            return (
              <Row key={f.key} label={f.label}>
                <Segmented label={f.label} mode="pressed" variant="plain" options={METHODS.map(([value, label]) => ({ value, label }))} value={text as MaMethod} onChange={(v) => setText(f.key, v)} />
                <Errors id={errorId} messages={errors} />
              </Row>
            );
          }
          if (f.type === "choice") {
            return (
              <Row key={f.key} label={f.label}>
                <Segmented
                  label={f.label}
                  mode="pressed"
                  variant="plain"
                  layout={f.layout}
                  options={f.options.map(([value, label, detail]) => ({
                    value: String(value),
                    label,
                    detail,
                    ariaLabel: detail !== undefined ? `${label}(${detail})` : undefined,
                  }))}
                  value={text}
                  onChange={(v) => setText(f.key, v)}
                />
                <Errors id={errorId} messages={errors} />
              </Row>
            );
          }
          if (f.type === "flag") {
            const checked = text === "true";
            const lockLastTier =
              kind === "tickCvd"
              && checked
              && KINDS.tickCvd.fields.filter((field) => draft.form.text[field.key] === "true").length <= 1;
            const lockLastSide =
              kind === "quoteTotals"
              && checked
              && ((f.key === "showAsk" && draft.form.text.showBid !== "true") || (f.key === "showBid" && draft.form.text.showAsk !== "true"));
            return (
              <Row key={f.key} label={f.label}>
                <Switch ariaLabel={f.label} label={checked ? "켜짐" : "꺼짐"} checked={checked} disabled={lockLastTier || lockLastSide} className="ind-form-switch" onChange={(next) => setText(f.key, next ? "true" : "false")} />
                <Errors id={errorId} messages={errors} />
              </Row>
            );
          }
          if (f.type === "percent") {
            const pct = Number(text) || f.min;
            return (
              <Row key={f.key} label={f.label} labelFor={inputId}>
                <span className="ind-form-range">
                  <input id={inputId} type="range" min={f.min} max={f.max} step={f.step} value={pct} aria-valuetext={`${pct}%`} className="min-w-0 flex-1 accent-[var(--accent)]" onChange={(e) => setText(f.key, e.target.value)} />
                  <output htmlFor={inputId} className="ind-form-output">{pct}%</output>
                </span>
                <Errors id={errorId} messages={errors} />
              </Row>
            );
          }
          const on = f.type !== "optionalInt" || draft.form.enabled[f.key] === true;
          const toggle = f.type === "optionalInt" && (
            <Switch label={f.toggle} checked={on} className="ind-form-switch" onChange={(next) => setEnabled(f.key, next)} />
          );
          const presets = kind === "ma" && f.key === "period" && <span role="group" aria-label="자주 쓰는 기간" className="flex items-center gap-1">
            {PERIOD_PRESETS.map((preset) => <button key={preset} type="button" aria-pressed={text === preset} className="ind-form-preset-sm" onClick={() => setText(f.key, preset)}>{preset}</button>)}
          </span>;
          if (renderNumber) return <Fragment key={f.key}>{renderNumber({ field: f, inputId, text, errors, enabled: on, toggle, presets, setText: (value) => setText(f.key, value) })}</Fragment>;
          return (
            <Row key={f.key} label={f.label} labelFor={inputId}>
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {toggle}
                {presets}
                <span className="flex items-center gap-1">
                  <input
                    id={inputId}
                    data-field={f.key}
                    type="text"
                    inputMode={f.type === "float" ? "decimal" : "numeric"}
                    value={text}
                    disabled={!on}
                    onChange={(e) => setText(f.key, e.target.value)}
                    aria-invalid={errors.length > 0}
                    aria-describedby={errors.length > 0 ? errorId : undefined}
                    autoComplete="off"
                    className={NUMBER_INPUT}
                  />
                  {"unit" in f && f.unit && <span className="ind-form-unit">{f.unit}</span>}
                </span>
              </span>
              <Errors id={errorId} messages={errors} />
            </Row>
          );
        })}
        {canOverlayPrice(kind) && <Row label="패널">
          <Switch label="가격 패널에 겹치기" checked={draft.placement === "price"} ariaDescribedBy={`${ids}-overlay`} className="ind-form-switch" onChange={(next) => onChange({ ...draft, placement: next ? "price" : "panel" })} />
          <p id={`${ids}-overlay`} className="ind-form-note">거래량을 봉 아래쪽에 겹쳐 그립니다. 끄면 별도 패널</p>
        </Row>}
        {hasBarOpacity(draft.form) && <Row label="막대 불투명도" labelFor={`${ids}-opacity`}>
          <span className="ind-form-range">
            <input id={`${ids}-opacity`} type="range" min={BAR_OPACITY_MIN * 100} max={BAR_OPACITY_MAX * 100} step={1} value={percent(draft.barOpacity)} aria-valuetext={`${percent(draft.barOpacity)}%`} className="min-w-0 flex-1 accent-[var(--accent)]" onChange={(e) => onChange({ ...draft, barOpacity: Number(e.target.value) / 100 })} />
            <output htmlFor={`${ids}-opacity`} className="ind-form-output">{percent(draft.barOpacity)}%</output>
          </span>
        </Row>}
        {hasOverlayHeight(draft) && (() => {
          const heightPct = percent(draft.overlayHeight ?? DEFAULT_VOLUME_OVERLAY_HEIGHT);
          return (
            <Row label="겹치기 높이" labelFor={`${ids}-overlay-height`}>
              <span className="ind-form-range">
                <input
                  id={`${ids}-overlay-height`}
                  type="range"
                  min={Math.round(VOLUME_OVERLAY_HEIGHT_MIN * 100)}
                  max={Math.round(VOLUME_OVERLAY_HEIGHT_MAX * 100)}
                  step={Math.round(VOLUME_OVERLAY_HEIGHT_STEP * 100)}
                  value={heightPct}
                  aria-valuetext={`${heightPct}%`}
                  className="min-w-0 flex-1 accent-[var(--accent)]"
                  onChange={(e) => onChange({ ...draft, overlayHeight: Number(e.target.value) / 100 })}
                />
                <output htmlFor={`${ids}-overlay-height`} className="ind-form-output">{heightPct}%</output>
              </span>
            </Row>
          );
        })()}
        {kind === "ichimoku" && (() => {
          const ichi = draft.ichimoku ?? DEFAULT_ICHIMOKU_STYLE;
          const allShown = ichi.showCloud && ichi.showConversion && ichi.showBase && ichi.showSpanA && ichi.showSpanB && ichi.showLagging;
          const minimal = ichi.showCloud && !ichi.showConversion && !ichi.showBase && ichi.showSpanA && ichi.showSpanB && !ichi.showLagging;
          return <>
          <Row label="보기 프리셋">
            <span role="group" aria-label="일목균형표 보기 모드" className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={allShown}
                className="ind-form-preset"
                onClick={() => onChange({ ...draft, ichimoku: { ...ichi, showCloud: true, showConversion: true, showBase: true, showSpanA: true, showSpanB: true, showLagging: true } })}
              >
                전체 보기
              </button>
              <button
                type="button"
                aria-pressed={minimal}
                className="ind-form-preset"
                onClick={() => onChange({ ...draft, ichimoku: { ...ichi, showCloud: true, showConversion: false, showBase: false, showSpanA: true, showSpanB: true, showLagging: false } })}
              >
                구름대만 보기
              </button>
            </span>
          </Row>
          <Row label="구름대 불투명도" labelFor={`${ids}-cloud-opacity`}>
            <span className="ind-form-range">
              <input
                id={`${ids}-cloud-opacity`}
                type="range"
                min={Math.round(ICHIMOKU_CLOUD_OPACITY_MIN * 100)}
                max={Math.round(ICHIMOKU_CLOUD_OPACITY_MAX * 100)}
                step={1}
                value={percent(ichi.cloudOpacity)}
                aria-valuetext={`${percent(ichi.cloudOpacity)}%`}
                className="min-w-0 flex-1 accent-[var(--accent)]"
                onChange={(e) => onChange({ ...draft, ichimoku: { ...ichi, cloudOpacity: Number(e.target.value) / 100 } })}
              />
              <output htmlFor={`${ids}-cloud-opacity`} className="ind-form-output">{percent(ichi.cloudOpacity)}%</output>
            </span>
          </Row>
          <Row label="표시 요소">
            <div className="grid grid-cols-2 gap-2">
              {ICHIMOKU_TOGGLES.map(([key, label]) => {
                const checked = ichi[key];
                return (
                  <Switch
                    key={key}
                    ariaLabel={label}
                    label={label}
                    checked={checked}
                    className="ind-form-switch min-w-0"
                    onChange={(next) => onChange({ ...draft, ichimoku: { ...ichi, [key]: next } })}
                  />
                );
              })}
            </div>
          </Row>
        </>;
        })()}
      </section>}
      {showColors && (
        <section aria-labelledby={`${ids}-line`} className="ind-form-sec">
          <h4 id={`${ids}-line`} className="ind-form-heading">{showWidth ? "선" : "색"}</h4>
          {showWidth && (
            <Row label="선 굵기">
              <div role="group" aria-label="굵기" className="grid w-full grid-cols-5 gap-1">
                {WIDTHS.map(([width, name]) => <button key={width} type="button" aria-label={name} aria-pressed={draft.width === width} className="ind-form-width" onClick={() => onChange({ ...draft, width })}>
                  <i className="w-6 rounded-full" style={{ height: width, background: css }} />
                </button>)}
              </div>
            </Row>
          )}
          {lined && (
            <ColorTable
              label="선 색"
              value={color}
              theme={DASHED_INDICATOR_SWATCHES}
              legacyTheme={LEGACY_INDICATOR_SWATCHES}
              width={draft.width}
              more={foldColors ? more : undefined}
              startFolded={startColorsFolded}
              adaptContrast
              onChange={(next) => onChange({ ...draft, colors: applyPrimaryColor(spec, draft.colors, next) })}
            />
          )}
          {partControls.map((part) => (
            <ColorTable
              key={part.id}
              label={part.label}
              value={partColor(spec, draft.colors, part.id)}
              theme={PART_INDICATOR_SWATCHES}
              legacyTheme={LEGACY_INDICATOR_SWATCHES}
              width={draft.width}
              more={foldColors ? more : undefined}
              startFolded={startColorsFolded}
              adaptContrast
              onChange={(next) => onChange({ ...draft, colors: setPartColor(spec, draft.colors, part.id, next) })}
            />
          ))}
        </section>
      )}
    </div>
  </div>;
}
