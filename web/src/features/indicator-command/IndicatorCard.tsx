import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isCustom, paramGrid, type CustomParam } from "../../chart/indicators/custom";
import { indicatorCssColor, KINDS, nameParts, QUICK_MA_PERIODS, shownColor, specName, type IndicatorSpec, type SpecOf } from "../../chart/indicators/kinds";
import { sliderRange, specNumber } from "../../chart/indicators/scrubValue";
import { sameJsonValue, type IndicatorConfig } from "../../chart/settings";
import { isUndoKey, undoChartSettings } from "../../chart/settingsHistory";
import { readChartBackgroundHex } from "../../chart/theme";
import type { WindowId } from "../../layout/kinds";
import { isTypingTarget } from "../../lib/typingTarget";
import { appliedThemeKey, DEFAULT_THEME_KEY, subscribeTheme } from "../../persist/theme";
import { removeEntry } from "../../stores/customIndicators";
import { chartWindows, useCell, useLayoutStore } from "../../stores/layout";
import { useSelectionStore, type LegendTarget } from "../../stores/selection";
import { GlyphIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { OVERLAY_GAP } from "../../ui/position";
import { isDrawable } from "../indicator-dialog/customConfig";
import { EditorErrors, IndicatorEditorActions, PanelPlace, useIndicatorEditor } from "../indicator-dialog/IndicatorEditor";
import type { Draft } from "../indicator-dialog/indicatorForm";
import { IndicatorSettingsForm, type NumberFieldRow } from "../indicator-dialog/IndicatorSettingsForm";
import { removeIndicatorWithUndo } from "../indicator-inspector/removalUndo";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { TextButton } from "../ui/WindowRows";
import { CodeButton } from "./CodeButton";
import { resetCustomIndicator } from "./customActions";
import { CustomSettings, useCustomEntry, useParamField } from "./CustomSettings";
import { pulseGhost } from "./ghost";
import { addDefaultIndicator, resetToDefaults, toggleMaPeriod } from "./maActions";
import { NumberRow } from "./NumberRow";
import { cellSelector, CHART_POP_TRIGGERS, legendAnchor } from "./open";
import { paramProblem } from "./paramProblem";
import "./indicatorCard.css";

const CARD_FLOOR = 240;

type MaConfig = IndicatorConfig & { readonly spec: SpecOf<"ma"> };

const isMa = (config: IndicatorConfig): config is MaConfig => config.spec.kind === "ma";

const cardTitle = (spec: IndicatorSpec): string =>
  spec.kind === "ma" ? (spec.method === "ema" ? "이동평균 지수" : "이동평균") : nameParts(spec).head;

const isTrigger = (target: Node): boolean => target instanceof Element && target.closest(CHART_POP_TRIGGERS) !== null;

const rectOf = (element: HTMLElement | null): DOMRect | undefined => {
  const rect = element?.getBoundingClientRect();
  return rect && rect.width > 0 ? rect : undefined;
};

function undoKeys(event: KeyboardEvent): void {
  const command = isUndoKey(event.nativeEvent);
  const slider = event.target instanceof HTMLInputElement && event.target.type === "range";
  if (!command || (isTypingTarget(event.target) && !slider)) return;
  event.preventDefault();
  event.stopPropagation();
  undoChartSettings({ kind: "open" }, command === "redo");
}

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

interface CardProps {
  cellId: WindowId;
  target: LegendTarget;
  onClose(): void;
}

export function IndicatorCard(props: CardProps) {
  if (!useLegendAnchorFound(props.cellId, props.target)) return null;
  return <AnchoredCard {...props} />;
}

function AnchoredCard({ cellId, target, onClose }: CardProps) {
  const opener = useRef(legendAnchor(cellId, target));
  const panel = useRef<HTMLDivElement>(null);
  const indicators = useCell(cellId).chartSettings.indicators;
  const config = target.kind === "group"
    ? indicators.filter(isMa).find((item) => item.spec.method === target.method) ?? indicators.find(isMa)
    : indicators.find((item) => item.id === target.indicatorId);
  const anchorRect = () => {
    const rect = rectOf(legendAnchor(cellId, target)) ?? rectOf(document.querySelector<HTMLElement>(`${cellSelector(cellId)} [data-indicator-fold]`));
    if (rect) panel.current?.style.setProperty("--card-room", `${Math.max(CARD_FLOOR, Math.max(innerHeight - rect.bottom, rect.top) - 2 * OVERLAY_GAP)}px`);
    return rect;
  };
  const dismiss = () => {
    legendAnchor(cellId, target)?.focus({ preventScroll: true });
    onClose();
  };
  const field = target.kind === "value" ? target.field : null;

  return (
    <Popover
      panelRef={panel}
      anchor={opener}
      anchorRect={anchorRect}
      isInside={isTrigger}
      solid
      follow
      blockChartKeys={target.kind === "value"}
      restoreFocus={false}
      onClose={(reason) => (reason === "escape" ? dismiss() : onClose())}
      role="dialog"
      aria-label={config ? cardTitle(config.spec) : ""}
      data-chart-control=""
      data-legend-pop={target.kind}
      className="chart-pop legend-pop ind-card"
      onKeyDown={undoKeys}
    >
      {config && (isMa(config)
        ? <MaCard cellId={cellId} target={target} initialId={config.id} field={field} onClose={dismiss} />
        : isCustom(config.spec)
          ? <CustomCard key={config.id} cellId={cellId} config={config} field={field} onClose={dismiss} />
          : <KindCard key={config.id} cellId={cellId} initial={config} field={field} onClose={dismiss} />)}
    </Popover>
  );
}

function KindCard({ cellId, initial, field, onClose }: { cellId: WindowId; initial: IndicatorConfig; field: string | null; onClose(): void }) {
  const { kind } = initial.spec;
  const addAnother = () => {
    const created = addDefaultIndicator(cellId, kind);
    if (created) useSelectionStore.getState().openChartPop({ kind: "legend", cellId, target: { kind: "name", indicatorId: created } });
  };
  return (
    <EditorCard cellId={cellId} initial={initial} field={field} regionLabel={(started) => `${specName(started.spec)} 설정`} onClose={onClose}>
      {KINDS[kind].fields.length > 0 && (
        <button type="button" className="ind-card-act" title="같은 지표를 하나 더 넣습니다" onClick={addAnother}>＋ 하나 더</button>
      )}
    </EditorCard>
  );
}

function MaCard({ cellId, target, initialId, field, onClose }: { cellId: WindowId; target: LegendTarget; initialId: string; field: string | null; onClose(): void }) {
  const lines = useCell(cellId).chartSettings.indicators.filter(isMa);
  const [selectedId, setSelectedId] = useState(initialId);
  const [picked, setPicked] = useState(false);
  const selected = lines.find((line) => line.id === selectedId) ?? lines[0];
  if (!selected) return null;

  const select = (id: string) => {
    setPicked(true);
    setSelectedId(id);
  };
  const removeLine = (line: IndicatorConfig) => {
    const rest = lines.filter((item) => item.id !== line.id);
    const next = rest.find((item) => item.spec.method === selected.spec.method) ?? rest[0];
    const orphaned = target.kind === "group" ? !rest.some((item) => item.spec.method === target.method) : target.indicatorId === line.id;
    if (next && orphaned) useSelectionStore.getState().openChartPop({ kind: "legend", cellId, target: { kind: "group", method: next.spec.method } });
    removeIndicatorWithUndo(cellId, line);
    if (!next) onClose();
  };

  return (
    <EditorCard
      key={selected.id}
      cellId={cellId}
      initial={selected}
      field={selected.id === initialId ? field : null}
      regionLabel={() => "이동평균 설정"}
      chooser={<MaChooser cellId={cellId} lines={lines} selectedId={selected.id} focusSelected={picked} onSelect={select} />}
      onClose={onClose}
    >
      <button type="button" className="ind-card-act" onClick={() => removeLine(selected)}>이 선 지우기</button>
    </EditorCard>
  );
}

function MaChooser({ cellId, lines, selectedId, focusSelected, onSelect }: {
  cellId: WindowId;
  lines: readonly MaConfig[];
  selectedId: string;
  focusSelected: boolean;
  onSelect(id: string): void;
}) {
  const themeKey = useSyncExternalStore(subscribeTheme, () => appliedThemeKey(), () => DEFAULT_THEME_KEY);
  const chartBg = themeKey ? readChartBackgroundHex() : "";
  const add = (period: number) => {
    toggleMaPeriod(cellId, period);
    const made = chartWindows(useLayoutStore.getState().layout)
      .find((cell) => cell.id === cellId)?.chartSettings.indicators.filter(isMa)
      .find((line) => line.spec.period === period && !lines.some((known) => known.id === line.id));
    if (made) onSelect(made.id);
  };
  const addLine = () => {
    const made = addDefaultIndicator(cellId, "ma");
    if (made) onSelect(made);
  };
  return (
    <div role="group" aria-label="이동평균 기간" className="ind-card-lines">
      {lines.map((line) => (
        <TextButton
          key={line.id}
          className="ia-ma-chip"
          pressed={line.id === selectedId}
          autoFocus={focusSelected && line.id === selectedId}
          aria-label={`이동평균 ${line.spec.method === "ema" ? "지수 " : ""}${line.spec.period}`}
          data-hidden={line.visible ? undefined : ""}
          onClick={() => onSelect(line.id)}
        >
          <span aria-hidden="true" className="ia-ma-dot" style={{ background: indicatorCssColor(shownColor(line.spec, line.style.colors), chartBg) }} />
          {line.spec.method === "ema" ? "지수 " : ""}{line.spec.period}
        </TextButton>
      ))}
      {QUICK_MA_PERIODS.filter((period) => !lines.some((line) => line.spec.period === period)).map((period) => (
        <TextButton key={`add:${period}`} className="ia-ma-chip" data-add="" aria-label={`이동평균 ${period} 추가`} onClick={() => add(period)}>
          {period}
        </TextButton>
      ))}
      <button type="button" className="ia-more" onClick={addLine}>＋ 선 추가</button>
    </div>
  );
}

function EditorCard({ cellId, initial, field, regionLabel, chooser, children, onClose }: {
  cellId: WindowId;
  initial: IndicatorConfig;
  field: string | null;
  regionLabel(started: IndicatorConfig): string;
  chooser?: ReactNode;
  children?: ReactNode;
  onClose(): void;
}) {
  const started = useRef(initial);
  const editor = useIndicatorEditor(cellId, started.current);
  const { draft, check, live } = editor;
  const { kind } = started.current.spec;
  const change = (next: Draft) => {
    if (!sameJsonValue(next.form, draft.form)) pulseGhost(cellId, live);
    editor.change(next);
  };
  const numberRow = (row: NumberFieldRow) => {
    const value = specNumber(live.spec, row.field.key);
    return (
      <NumberRow
        cellId={cellId}
        indicatorId={live.id}
        fieldKey={row.field.key}
        label={row.field.label}
        unit={"unit" in row.field ? row.field.unit : undefined}
        value={value}
        text={row.text}
        errors={row.errors}
        disabled={!row.enabled}
        focused={row.field.key === field}
        range={row.field.type === "optionalInt" ? undefined : sliderRange(row.field, value ?? 1)}
        toggle={row.toggle || undefined}
        presets={row.presets || undefined}
        inputMode={row.field.type === "float" ? "decimal" : "numeric"}
        onText={row.setText}
      />
    );
  };

  return (
    <PopoverFrame
      className="ip-frame"
      head={{
        title: cardTitle(live.spec),
        aside: <IndicatorEditorActions cellId={cellId} live={live} removable={kind !== "ma"} onRemoved={onClose} />,
        onClose,
        closeLabel: "설정 닫기",
      }}
      footer={(
        <>
          <button type="button" className="ind-card-act" onClick={() => { pulseGhost(cellId, live); resetToDefaults(cellId, live.id); }}>처음 값으로</button>
          {editor.modified && <button type="button" className="ind-card-act" title="카드를 열었을 때 값으로 돌립니다" onClick={editor.backToStart}>바꾸기 전으로</button>}
          {children}
          <CodeButton chart={cellId} config={live} className="ind-card-act ind-card-code"><GlyphIcon name="code" />코드</CodeButton>
        </>
      )}
    >
      {chooser}
      <section role="region" aria-label={regionLabel(started.current)} data-indicator-detail={kind} data-ma-line={kind === "ma" ? live.id : undefined}>
        <IndicatorSettingsForm draft={draft} errors={check.errors} onChange={change} onPeek={editor.peek} lineSample={false} startBase={editor.startBase} candle={editor.candle} renderNumber={numberRow} />
        <EditorErrors editor={editor} />
        {live.panel !== "price" && <PanelPlace cellId={cellId} config={live} onClose={onClose} rearrange />}
      </section>
    </PopoverFrame>
  );
}

function CustomNumberRow({ cellId, config, param, focused }: { cellId: WindowId; config: IndicatorConfig; param: CustomParam; focused: boolean }) {
  const field = useParamField(cellId, config, param);
  const { low, high } = param.spec;
  const change = (text: string) => {
    if (paramProblem(param.spec, text) === null && Number(text) !== param.value) pulseGhost(cellId, config);
    field.change(text);
  };
  return (
    <NumberRow
      cellId={cellId}
      indicatorId={config.id}
      fieldKey={param.key}
      label={param.label}
      value={param.value}
      text={field.text}
      errors={field.problem === null ? [] : [field.problem]}
      focused={focused}
      range={{ min: low, max: high, step: paramGrid(param.spec) ?? "any" }}
      inputMode="decimal"
      onText={change}
      onBlur={field.blur}
    />
  );
}

function CustomCard({ cellId, config, field, onClose }: { cellId: WindowId; config: IndicatorConfig; field: string | null; onClose(): void }) {
  const entry = useCustomEntry(isCustom(config.spec) ? config.spec.indicatorId : null);
  const title = cardTitle(config.spec);
  return (
    <PopoverFrame
      className="ip-frame"
      head={{
        title,
        aside: <IndicatorEditorActions cellId={cellId} live={config} removable={false} onRemoved={onClose} />,
        onClose,
        closeLabel: "설정 닫기",
      }}
      footer={(
        <>
          {entry && <button type="button" className="ind-card-act" disabled={!isDrawable(entry)} onClick={() => { if (!isDrawable(entry)) return; pulseGhost(cellId, config); resetCustomIndicator(cellId, config, entry); }}>처음 값으로</button>}
          <button type="button" className="ind-card-act" title="이 차트에서 뺍니다" onClick={() => { removeIndicatorWithUndo(cellId, config); onClose(); }}>끄기</button>
          {entry && <button type="button" className="ind-card-act" title="내 지표를 지웁니다" onClick={() => { onClose(); removeEntry(entry.id); }}>지우기</button>}
          <CodeButton chart={cellId} config={config} className="ind-card-act ind-card-code"><GlyphIcon name="code" />코드</CodeButton>
        </>
      )}
    >
      <section role="region" aria-label={`${title} 설정`} data-indicator-detail="custom">
        <CustomSettings cellId={cellId} configId={config.id} field={field} renderParam={(param) => <CustomNumberRow cellId={cellId} config={config} param={param} focused={param.key === field} />} />
        {config.panel !== "price" && <PanelPlace cellId={cellId} config={config} onClose={onClose} rearrange />}
      </section>
    </PopoverFrame>
  );
}
