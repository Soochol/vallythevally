import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import type { MaMethod } from "../../api/generated/MaMethod";
import { customParams, isCustom } from "../../chart/indicators/custom";
import { KINDS, specName } from "../../chart/indicators/kinds";
import { codeTargetOf } from "./codeTarget";
import { CodeButton } from "./CodeButton";
import { CustomParamRow, useCustomEntry } from "./CustomSettings";
import { scrubField, type ScrubField } from "../../chart/indicators/scrubValue";
import type { IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { chartWindows, useCell, useLayoutStore } from "../../stores/layout";
import { useSelectionStore, type LegendTarget } from "../../stores/selection";
import { Errors, Row } from "../../ui/DialogParts";
import { Popover } from "../../ui/Popover";
import { useIndicatorEditor } from "../indicator-dialog/IndicatorEditor";
import { IndicatorSettingsForm } from "../indicator-dialog/IndicatorSettingsForm";
import { removeIndicatorsWithUndo, removeIndicatorWithUndo } from "../indicator-inspector/removalUndo";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { cellSelector, CHART_POP_TRIGGERS, legendAnchor } from "./open";
import { isUndoKey, undoChartSettings } from "../../chart/settingsHistory";
import { isTypingTarget } from "../../lib/typingTarget";

const MA_METHODS = [
  { value: "sma", label: "단순" },
  { value: "ema", label: "지수" },
] as const satisfies readonly SegmentedOption<MaMethod>[];

const isTrigger = (target: Node): boolean => target instanceof Element && target.closest(CHART_POP_TRIGGERS) !== null;

function undoKeys(event: KeyboardEvent): void {
  const command = isUndoKey(event.nativeEvent);
  if (!command || isTypingTarget(event.target)) return;
  event.preventDefault();
  undoChartSettings({ kind: "open" }, command === "redo");
}

const rectOf = (element: HTMLElement | null): DOMRect | undefined => {
  const rect = element?.getBoundingClientRect();
  return rect && rect.width > 0 ? rect : undefined;
};

function useLegendAnchorFound(cellId: WindowId, target: LegendTarget): boolean {
  const [found, setFound] = useState(() => legendAnchor(cellId, target) !== null);
  useEffect(() => {
    const cell = document.querySelector(cellSelector(cellId));
    if (found || !cell) return;
    const observer = new MutationObserver(() => {
      if (legendAnchor(cellId, target)) setFound(true);
    });
    observer.observe(cell, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [found, cellId, target]);
  return found;
}

export function LegendPopover({ cellId, target, onClose }: { cellId: WindowId; target: LegendTarget; onClose(): void }) {
  if (!useLegendAnchorFound(cellId, target)) return null;
  return <AnchoredLegendPopover cellId={cellId} target={target} onClose={onClose} />;
}

function AnchoredLegendPopover({ cellId, target, onClose }: { cellId: WindowId; target: LegendTarget; onClose(): void }) {
  const opener = useRef(legendAnchor(cellId, target));
  const indicators = useCell(cellId).chartSettings.indicators;
  const config = target.kind === "group" ? null : indicators.find((item) => item.id === target.indicatorId) ?? null;
  const dismiss = () => {
    legendAnchor(cellId, target)?.focus({ preventScroll: true });
    onClose();
  };
  const title = target.kind === "group"
    ? target.method === "ema" ? "이동평균 지수" : "이동평균"
    : config ? specName(config.spec) : "";

  return (
    <Popover
      anchor={opener}
      anchorRect={() => rectOf(legendAnchor(cellId, target)) ?? rectOf(document.querySelector<HTMLElement>(`${cellSelector(cellId)} [data-indicator-fold]`))}
      isInside={isTrigger}
      solid
      follow
      restoreFocus={false}
      onClose={(reason) => (reason === "escape" ? dismiss() : onClose())}
      role="dialog"
      aria-label={target.kind === "value" && config && !isCustom(config.spec) ? `${title} ${scrubField(config.spec, target.field)?.label ?? ""}` : title}
      data-chart-control=""
      data-legend-pop={target.kind}
      className="chart-pop legend-pop"
      onKeyDown={undoKeys}
    >
      {target.kind === "value" && config && !isCustom(config.spec) && <ValueEditor key={config.id} cellId={cellId} initial={config} fieldKey={target.field} onClose={dismiss} />}
      {target.kind === "value" && config && isCustom(config.spec) && <CustomValueForm key={config.id} cellId={cellId} config={config} fieldKey={target.field} onClose={dismiss} />}
      {target.kind !== "value" && <NameActions cellId={cellId} target={target} title={title} onClose={dismiss} />}
    </Popover>
  );
}

function CustomValueForm({ cellId, config, fieldKey, onClose }: { cellId: WindowId; config: IndicatorConfig; fieldKey: string; onClose(): void }) {
  const spec = isCustom(config.spec) ? config.spec : null;
  const definition = useCustomEntry(spec?.indicatorId ?? null)?.definition;
  const param = spec && definition ? customParams({ ...spec, definition }).find((candidate) => candidate.key === fieldKey) : undefined;
  if (!param) return null;
  return (
    <PopoverFrame
      head={{ title: `${specName(config.spec)} ${param.label}`, onClose, closeLabel: "설정 닫기" }}
      className="ip-frame"
      footer={(
        <>
          <span>바로 반영 · Ctrl+Z로 되돌리기</span>
          <CodeButton target={codeTargetOf(cellId, config)} />
        </>
      )}
    >
      <CustomParamRow cellId={cellId} config={config} param={param} focused />
    </PopoverFrame>
  );
}

function ValueEditor({ cellId, initial, fieldKey, onClose }: { cellId: WindowId; initial: IndicatorConfig; fieldKey: string; onClose(): void }) {
  const started = useRef(initial);
  const editor = useIndicatorEditor(cellId, started.current);
  const field = scrubField(editor.live.spec, fieldKey);
  if (!field) return null;
  return <ValueForm cellId={cellId} editor={editor} field={field} onClose={onClose} />;
}

function ValueForm({ cellId, editor, field, onClose }: { cellId: WindowId; editor: ReturnType<typeof useIndicatorEditor>; field: ScrubField; onClose(): void }) {
  const ids = useId();
  const input = useRef<HTMLInputElement>(null);
  const { draft, change, check, live } = editor;
  const errors = check.errors.map((error) => {
    const other = error.field === field.key ? undefined : KINDS[draft.form.kind].fields.find((known) => known.key === error.field);
    return other ? `${other.label}: ${error.message}` : error.message;
  });
  const setText = (key: string, value: string) => change({ ...draft, form: { ...draft.form, text: { ...draft.form.text, [key]: value } } });

  useEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, []);

  return (
      <PopoverFrame
        head={{ title: `${KINDS[live.spec.kind].label} ${field.label}`, onClose, closeLabel: "설정 닫기" }}
        className="ip-frame"
        footer={(
          <>
            <span>바로 반영 · Ctrl+Z로 되돌리기</span>
            {live.spec.kind === "ma" && (
              <button type="button" className="ip-reset" onClick={() => { removeIndicatorWithUndo(cellId, live); onClose(); }}>
                이 선 지우기
              </button>
            )}
            <CodeButton target={codeTargetOf(cellId, live)} />
          </>
        )}
      >
        <Row label={field.label} labelFor={`${ids}-value`}>
          <span className="flex items-center gap-1">
            <input
              ref={input}
              id={`${ids}-value`}
              data-field={field.key}
              type="text"
              inputMode={field.type === "float" ? "decimal" : "numeric"}
              autoComplete="off"
              className="ui-field w-24"
              value={draft.form.text[field.key] ?? ""}
              aria-invalid={errors.length > 0}
              aria-describedby={errors.length > 0 ? `${ids}-error` : undefined}
              onChange={(event) => setText(field.key, event.target.value)}
            />
            {"unit" in field && field.unit && <span className="ind-form-unit">{field.unit}</span>}
          </span>
        </Row>
        <Errors id={`${ids}-error`} messages={errors} />
        {live.spec.kind === "ma" && (
          <Row label="계산 방식">
            <Segmented label="계산 방식" mode="pressed" size="xs" variant="plain" options={MA_METHODS} value={draft.form.text.method === "ema" ? "ema" : "sma"} onChange={(method) => setText("method", method)} />
          </Row>
        )}
        <IndicatorSettingsForm draft={draft} errors={check.errors} onChange={change} only="line" lineSample={false} foldColors startColorsFolded />
      </PopoverFrame>
  );
}

function NameActions({ cellId, target, title, onClose }: { cellId: WindowId; target: Exclude<LegendTarget, { kind: "value" }>; title: string; onClose(): void }) {
  const configsOfTarget = (): readonly IndicatorConfig[] => {
    const indicators = chartWindows(useLayoutStore.getState().layout).find((cell) => cell.id === cellId)?.chartSettings.indicators ?? [];
    return indicators.filter((item) => (target.kind === "name" ? item.id === target.indicatorId : item.spec.kind === "ma" && item.spec.method === target.method));
  };

  const turnOff = () => {
    const configs = configsOfTarget();
    removeIndicatorsWithUndo(cellId, configs, `${title} ${configs.length}개를 지웠습니다`);
    useSelectionStore.getState().closeChartPop();
  };

  const showAll = () => {
    const first = configsOfTarget()[0];
    if (!first) return;
    useSelectionStore.getState().openChartSettingsPanelDetail(cellId, { kind: first.spec.kind, indicatorId: first.id, field: null });
  };

  const first = configsOfTarget()[0];

  return (
    <PopoverFrame head={{ title, onClose, closeLabel: "설정 닫기" }}>
      <button type="button" className="ia-more" onClick={turnOff}>끄기</button>
      <button type="button" className="ia-more" onClick={showAll}>설정 모두 보기</button>
      {first && <CodeButton target={codeTargetOf(cellId, first)} />}
    </PopoverFrame>
  );
}
