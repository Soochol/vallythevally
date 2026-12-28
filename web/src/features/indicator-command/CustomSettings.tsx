import { Fragment, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { coloredByValue, customParams, isCustom, paintColor, plotStyleOf, type CustomParam, type CustomPlotStyle, type CustomView } from "../../chart/indicators/custom";
import { defaultPlotColor } from "../../chart/indicators/customResolve";
import { indicatorCssColor, type IndicatorColor } from "../../chart/indicators/kinds";
import { lineWidthStep } from "../../chart/indicators/lineLook";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useIsVisitor } from "../../stores/persist";
import { Switch } from "../ui/Switch";
import { ALERT_SCOPE_TEXT } from "../price-alerts/indicatorAlertText";
import { paramProblem } from "./paramProblem";
import type { IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { useCustomIndicators, type LibraryEntry } from "../../stores/customIndicators";
import { useCell, useLayoutStore } from "../../stores/layout";
import { Errors, Row } from "../../ui/DialogParts";
import { LineStyleButton } from "../chart-settings/LineStyleButton";
import type { LineLookPatch } from "../chart-settings/LineLookPanel";
import { indicatorQuickColors } from "../color/quickColors";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import type { ScriptPlotSpec } from "../../wasm/script/script";

const VIEWS = [
  { value: "line", label: "선" },
  { value: "bar", label: "막대" },
  { value: "area", label: "면" },
  { value: "hidden", label: "숨김" },
] as const satisfies readonly SegmentedOption<CustomView>[];

const PLACES = [
  { value: "price", label: "봉 위" },
  { value: "panel", label: "아래 패널" },
] as const satisfies readonly SegmentedOption<"price" | "panel">[];

const SHOWN = [
  { value: "shown", label: "보임" },
  { value: "hidden", label: "숨김" },
] as const satisfies readonly SegmentedOption<"shown" | "hidden">[];

function withLook({ dash: held, ...style }: CustomPlotStyle, { color, width, dash = held }: LineLookPatch<IndicatorColor>): CustomPlotStyle {
  return {
    ...style,
    ...(color === undefined ? {} : { color }),
    ...(width === undefined ? {} : { width }),
    ...(dash === undefined || dash === "solid" ? {} : { dash }),
  };
}

export const useCustomEntry = (indicatorId: string | null): LibraryEntry | undefined =>
  useCustomIndicators((s) => s.entries.find((entry) => entry.id === indicatorId));

export function useParamField(cellId: WindowId, config: IndicatorConfig, param: CustomParam) {
  const [text, setText] = useState(String(param.value));
  const problem = paramProblem(param.spec, text);

  useEffect(() => {
    setText((current) => (Number(current) === param.value ? current : String(param.value)));
  }, [param.value]);

  const change = (value: string) => {
    setText(value);
    if (paramProblem(param.spec, value) !== null || !isCustom(config.spec)) return;
    useLayoutStore.getState().updateIndicator(cellId, config.id, { spec: { ...config.spec, params: { ...config.spec.params, [param.key]: Number(value) } } });
  };
  const blur = () => setText(String(param.value));

  return { text, problem, change, blur };
}

export function CustomParamRow({ cellId, config, param, focused = false }: { cellId: WindowId; config: IndicatorConfig; param: CustomParam; focused?: boolean }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const { text, problem, change, blur } = useParamField(cellId, config, param);

  useEffect(() => {
    if (!focused) return;
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, [focused]);

  return (
    <Row label={param.label} labelFor={id}>
      <input
        ref={input}
        id={id}
        data-field={param.key}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        className="ui-field w-24"
        value={text}
        aria-invalid={problem !== null}
        aria-describedby={problem === null ? undefined : `${id}-error`}
        onChange={(event) => change(event.target.value)}
        onBlur={blur}
      />
      <Errors id={`${id}-error`} messages={problem === null ? [] : [problem]} />
    </Row>
  );
}

function CustomLine({ cellId, config, plot, slot }: { cellId: WindowId; config: IndicatorConfig; plot: ScriptPlotSpec; slot: number }) {
  const ids = useId();
  const chosen: CustomPlotStyle = plotStyleOf(config.style.plots, plot.label) ?? {};
  const view = chosen.view ?? plot.view;
  const toned = plot.colored || coloredByValue(plot, view);
  const follow = plot.colored ? "상승 색 따르기" : plot.tone === "candle" ? "봉 색 따르기" : "오름·내림 색 따르기";
  const patch = (next: CustomPlotStyle) =>
    useLayoutStore.getState().updateIndicator(cellId, config.id, { style: { ...config.style, plots: { ...config.style.plots, [plot.label]: next } } });
  const { color: _color, ...uncolored } = chosen;
  const stroked = view === "line" || view === "area";
  const color = chosen.color ?? (toned ? null : defaultPlotColor(slot));

  return (
    <section aria-labelledby={ids} className="ind-form-sec">
      <h4 id={ids} className="ind-form-heading">{plot.label}</h4>
      <Row label="그리기">
        <Segmented label={`${plot.label} 그리기`} mode="pressed" variant="plain" size="xs" options={VIEWS} value={view} onChange={(next) => patch({ ...chosen, view: next })} />
      </Row>
      {toned && (
        <Row label="색">
          <button type="button" className="ia-more" onClick={() => patch(chosen.color === undefined ? { ...chosen, color: defaultPlotColor(slot) } : uncolored)}>
            {chosen.color !== undefined ? follow : plot.colored ? "참일 때 색 고르기" : "한 가지 색 고르기"}
          </button>
        </Row>
      )}
      {view !== "hidden" && (stroked || color !== null) && (
        <Row label="선">
          <LineStyleButton<IndicatorColor>
            label={plot.label}
            line={{ color, ...(stroked ? { width: lineWidthStep(chosen.width ?? 1), dash: chosen.dash ?? "solid" } : {}) }}
            css={color === null ? "currentColor" : indicatorCssColor(color)}
            quick={indicatorQuickColors(defaultPlotColor(slot))}
            onChange={(change) => patch(withLook(chosen, change))}
          />
        </Row>
      )}
    </section>
  );
}

interface CustomShapeProps {
  readonly cellId: WindowId;
  readonly config: IndicatorConfig;
  readonly kind: "표시" | "채움" | "배경" | "봉 색" | "숫자";
  readonly label: string;
  readonly follow: string;
  readonly ownColor?: IndicatorColor;
}

function CustomShape({ cellId, config, kind, label, follow, ownColor }: CustomShapeProps) {
  const ids = useId();
  const chosen: CustomPlotStyle = plotStyleOf(config.style.plots, label) ?? {};
  const hidden = chosen.view === "hidden";
  const patch = (next: CustomPlotStyle) =>
    useLayoutStore.getState().updateIndicator(cellId, config.id, { style: { ...config.style, plots: { ...config.style.plots, [label]: next } } });
  const { color: _color, ...uncolored } = chosen;
  const { view: _view, ...visible } = chosen;
  const color = chosen.color ?? ownColor;

  return (
    <section aria-labelledby={ids} className="ind-form-sec">
      <h4 id={ids} className="ind-form-heading">{kind} {label}</h4>
      <Row label="보기">
        <Segmented label={`${label} 보기`} mode="pressed" variant="plain" size="xs" options={SHOWN} value={hidden ? "hidden" : "shown"} onChange={(next) => patch(next === "hidden" ? { ...chosen, view: "hidden" } : visible)} />
      </Row>
      {!hidden && ownColor === undefined && (
        <Row label="색">
          <button type="button" className="ia-more" onClick={() => patch(chosen.color === undefined ? { ...chosen, color: defaultPlotColor(0) } : uncolored)}>
            {chosen.color !== undefined ? follow : "한 가지 색 고르기"}
          </button>
        </Row>
      )}
      {!hidden && color !== undefined && (
        <Row label="색">
          <LineStyleButton<IndicatorColor>
            label={label}
            line={{ color }}
            css={indicatorCssColor(color)}
            quick={indicatorQuickColors(ownColor ?? defaultPlotColor(0))}
            onChange={(change) => patch(change.color === ownColor ? uncolored : withLook(chosen, change))}
          />
        </Row>
      )}
    </section>
  );
}

function CustomAlerts({ cellId, config, labels }: { cellId: WindowId; config: IndicatorConfig; labels: readonly string[] }) {
  const ids = useId();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const visitor = useIsVisitor();
  if (!desktop || visitor) return null;
  return (
    <section aria-labelledby={ids} className="ind-form-sec">
      <h4 id={ids} className="ind-form-heading">알림</h4>
      <Switch label={labels.join(", ")} ariaLabel="이 지표의 알림" checked={!config.alertsOff} onChange={(on) => useLayoutStore.getState().updateIndicator(cellId, config.id, { alertsOff: on ? undefined : true })} />
      <p className="ind-form-note">{ALERT_SCOPE_TEXT}</p>
    </section>
  );
}

export function CustomSettings({ cellId, configId, field = null, renderParam }: { cellId: WindowId; configId: string; field?: string | null; renderParam?: (param: CustomParam) => ReactNode }) {
  const config = useCell(cellId).chartSettings.indicators.find((item) => item.id === configId);
  const spec = config && isCustom(config.spec) ? config.spec : null;
  const definition = useCustomEntry(spec?.indicatorId ?? null)?.definition;
  if (!config || !spec) return null;
  if (!definition) return <p className="ind-form-note">코드에 고칠 곳이 있습니다. 코드를 열어 고치세요.</p>;
  const params = customParams({ ...spec, definition });
  return (
    <div className="ind-form">
      {params.length > 0 && (
        <section aria-label="조절값" className="ind-form-sec">
          <h4 className="ind-form-heading">조절값</h4>
          {params.map((param) => renderParam
            ? <Fragment key={param.key}>{renderParam(param)}</Fragment>
            : <CustomParamRow key={param.key} cellId={cellId} config={config} param={param} focused={param.key === field} />)}
        </section>
      )}
      {definition.plots.map((plot, slot) => <CustomLine key={plot.label} cellId={cellId} config={config} plot={plot} slot={slot} />)}
      {definition.marks.map(({ label }) => <CustomShape key={label} cellId={cellId} config={config} kind="표시" label={label} follow="글자 색 따르기" />)}
      {definition.fills.map(({ label }) => <CustomShape key={label} cellId={cellId} config={config} kind="채움" label={label} follow="오름·내림 색 따르기" />)}
      {definition.paints.map((paint) => <CustomShape key={paint.label} cellId={cellId} config={config} kind={paint.kind === "background" ? "배경" : "봉 색"} label={paint.label} follow="처음 색으로" ownColor={paintColor(definition.paints, paint)} />)}
      {definition.numbers.map(({ label }) => <CustomShape key={label} cellId={cellId} config={config} kind="숫자" label={label} follow="글자 색 따르기" />)}
      {definition.plots.length + definition.fills.length > 0 && (
        <section aria-label="그리는 자리" className="ind-form-sec">
          <Row label="그리는 자리">
            <Segmented label="그리는 자리" mode="pressed" variant="plain" size="xs" options={PLACES} value={config.panel === "price" ? "price" : "panel"} onChange={(place) => useLayoutStore.getState().setIndicatorPlacement(cellId, config.id, place)} />
          </Row>
        </section>
      )}
      {definition.alerts.length > 0 && <CustomAlerts cellId={cellId} config={config} labels={definition.alerts.map((alert) => alert.label)} />}
    </div>
  );
}
