import { type ReactNode, type RefObject, useState } from "react";
import type { Period } from "../../api/generated/Period";
import { surfaceFor } from "../../chart/drawings/DrawingSurface";
import { applyEditorPatch, applyEditorPoint, keepDrawingEditor, revertDrawingEditor } from "../../chart/drawings/liveEditor";
import { defaultObjectStyle } from "../../chart/drawings/objects";
import { toolOf } from "../../chart/drawings/tools";
import type { WindowId } from "../../layout/kinds";
import { formatPercent, MINUS } from "../../lib/format";
import { CALENDAR_PERIODS, MINUTE_PERIODS, PERIODS, PERIOD_LABEL } from "../../lib/symbol";
import type { DrawingEditor } from "../../stores/drawingSession";
import { ChevronIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { belowTopbar } from "../../ui/position";
import { PopoverFrame, PopRow } from "../overlay/PopoverFrame";
import { INPUT } from "./fieldClass";
import { besideStyleBar } from "./styleBarSpot";
import { StyleFields } from "./StyleFields";
import { SaveTemplate } from "./TemplateList";
import { calendarTime, parseCalendarTime, parseSeconds } from "./timeInput";
import { useDrawingTargets } from "./useDrawingTargets";

function CoordinatePriceInput({ label, value, onCommit }: { label: string; value: number; onCommit(price: number): void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      aria-label={label}
      className={`${INPUT} draw-mono`}
      type="number"
      step="any"
      value={draft ?? value}
      onChange={(e) => {
        setDraft(e.target.value);
        if (Number.isFinite(e.target.valueAsNumber)) onCommit(e.target.valueAsNumber);
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

function CoordinateCalendarInput({ label, value, onCommit }: { label: string; value: string; onCommit(t: number): void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      aria-label={label}
      className={INPUT}
      type="datetime-local"
      step={value.endsWith(":00") ? 60 : 1}
      value={draft ?? value}
      onChange={(e) => {
        const next = e.target.value;
        setDraft(next);
        const t = parseCalendarTime(next);
        if (t !== null) onCommit(t);
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

function CoordinateSecondsInput({ label, value, onCommit }: { label: string; value: number; onCommit(t: number): void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      aria-label={label}
      className={`${INPUT} draw-mono`}
      type="text"
      inputMode="numeric"
      value={draft ?? String(value)}
      onChange={(e) => {
        const next = e.target.value;
        if (next === "" || next === "-") {
          setDraft(next);
          return;
        }
        const t = parseSeconds(next);
        if (t !== null) {
          setDraft(next);
          onCommit(t);
        }
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

function Fold({ label, summary, children }: { label: string; summary?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="draw-fold">
      <button type="button" className="draw-fold-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>{label}</span>
        {summary !== undefined && <span className="draw-fold-summary">{summary}</span>}
        <ChevronIcon />
      </button>
      <div className="draw-fold-body" hidden={!open}>{children}</div>
    </div>
  );
}

export function periodsSummary(periods: readonly Period[] | null): string {
  if (periods === null) return "모두";
  const same = (group: readonly Period[]) => periods.length === group.length && group.every((period) => periods.includes(period));
  if (same(MINUTE_PERIODS)) return "분봉만";
  if (same(CALENDAR_PERIODS)) return "일봉 이상만";
  const [only] = periods;
  return periods.length === 1 && only !== undefined ? `${PERIOD_LABEL[only]}만` : `${periods.length}개 주기`;
}

export function DrawingDetails({ cellId, editor, anchor }: { cellId: WindowId; editor: DrawingEditor; anchor: RefObject<HTMLElement | null> }) {
  const tool = toolOf(editor.draft.tool);
  const surface = surfaceFor(cellId);
  const targets = useDrawingTargets(surface);
  if (!tool) return null;

  const currentPeriod = surface?.host.view()?.period ?? "D";
  const resolution = surface?.resolveDrawing(editor.draft) ?? null;
  const ctx = surface?.toolContextFor(editor.draft) ?? null;
  const isPriceUnits = (ctx?.units ?? (editor.draft.panel ? "value" : "price")) === "price";
  const valueLabel = isPriceUnits ? "가격" : "값";
  const mergedTargets =
    resolution?.kind === "shown" && resolution.target.paneIndex > 0
      ? targets.filter(
          (target) =>
            target.paneIndex === resolution.target.paneIndex &&
            target.state === "shown" &&
            target.indicator !== null &&
            target.scale !== null,
        )
      : [];
  const activeTarget = resolution?.kind === "shown" ? resolution.target : null;
  const switchReferenceTarget = (nextKey: string) => {
    if (!activeTarget) return;
    const next = mergedTargets.find((target) => target.key === nextKey);
    if (!next || next.key === activeTarget.key || next.indicator === null || next.scale === null) return;
    const points = [];
    for (const point of editor.committed.points) {
      const y = activeTarget.series.priceToCoordinate(point.price);
      if (y === null) return;
      const converted = next.series.coordinateToPrice(y);
      if (converted === null || !Number.isFinite(converted)) return;
      points.push({ ...point, price: converted });
    }
    applyEditorPatch(cellId, {
      panel: { indicator: next.indicator, scale: next.scale, indicatorId: next.key },
      points,
    });
  };

  const p0 = editor.committed.points[0];
  const pLast = editor.committed.points.length >= 2 ? editor.committed.points[1] : undefined;
  const priceDiff = p0 && pLast ? pLast.price - p0.price : null;
  const pricePct = isPriceUnits && p0 && priceDiff !== null && p0.price > 0 ? (priceDiff / p0.price) * 100 : null;
  const barsSpan = p0 && pLast && ctx ? ctx.barsBetween(p0.t, pLast.t) : null;

  const isPeriodChecked = (p: Period) => editor.draft.periods === null || editor.draft.periods.includes(p);
  const togglePeriod = (p: Period, checked: boolean) => {
    const current = editor.draft.periods ?? [...PERIODS];
    const next = checked ? [...new Set([...current, p])] : current.filter((v) => v !== p);
    if (next.length === PERIODS.length) applyEditorPatch(cellId, { periods: null });
    else if (next.length > 0) applyEditorPatch(cellId, { periods: next });
  };

  const textFields = tool.settings.text ?? [];
  const writtenText = textFields.filter((field) => field.kind === "text");
  const textLook = textFields.filter((field) => field.kind !== "text");
  const fields = (list: typeof textFields) => (
    <StyleFields
      fields={list}
      style={editor.draft.style}
      text={editor.draft.text}
      levelPrices={ctx ? { prices: tool.levelPrices?.(editor.committed) ?? null, format: ctx.formatPrice } : undefined}
      change={(style) => applyEditorPatch(cellId, { style })}
      setText={(text) => applyEditorPatch(cellId, { text })}
    />
  );
  const savesTemplate = Boolean(tool.bar.lineColor || tool.bar.width || tool.bar.dash);
  const periodCells = (label: string, periods: readonly Period[]) => (
    <div className="draw-periods" role="group" aria-label={label}>
      {periods.map((p) => (
        <label key={p} data-checked={isPeriodChecked(p) || undefined}>
          <input type="checkbox" checked={isPeriodChecked(p)} onChange={(e) => togglePeriod(p, e.target.checked)} />
          {PERIOD_LABEL[p]}
        </label>
      ))}
    </div>
  );

  return (
    <Popover
      data-chart-control
      anchor={anchor}
      {...besideStyleBar(anchor)}
      minTop={belowTopbar}
      solid
      settings
      onClose={(reason) => (reason === "escape" ? revertDrawingEditor(cellId) : keepDrawingEditor(cellId))}
      className="draw-details"
      role="dialog"
      aria-label={`${tool.label} 설정`}
    >
      <PopoverFrame
        head={{ title: tool.label, onClose: () => keepDrawingEditor(cellId), closeLabel: "설정 닫기" }}
        footer={<>
          <button type="button" className="win-text-btn" onClick={() => applyEditorPatch(cellId, { style: defaultObjectStyle(editor.draft) })}>기본 스타일로</button>
          {savesTemplate && <SaveTemplate drawing={editor.draft} />}
        </>}
      >
        {fields([...(tool.settings.inputs ?? []), ...(tool.settings.style ?? [])])}
        {writtenText.length > 0 && fields(writtenText)}
        {textLook.length > 0 && <Fold label="글자 모양">{fields(textLook)}</Fold>}
        {(editor.committed.points.length > 0 || mergedTargets.length >= 2) && <Fold label="좌표" summary={priceDiff === null ? undefined : (
          <span className={priceDiff > 0 ? "text-up" : priceDiff < 0 ? "text-down" : undefined}>
            {priceDiff > 0 ? "+" : priceDiff < 0 ? MINUS : ""}{ctx ? ctx.formatPrice(Math.abs(priceDiff)) : Math.abs(priceDiff).toLocaleString("ko-KR")}
            {pricePct !== null ? ` (${formatPercent(pricePct)})` : ""}{barsSpan !== null ? ` · ${barsSpan.count}봉` : ""}
          </span>
        )}>
          {activeTarget && mergedTargets.length >= 2 && (
            <PopRow label="기준 지표">
              <select aria-label="기준 지표" className={INPUT} value={activeTarget.key} onChange={(e) => switchReferenceTarget(e.target.value)}>
                {mergedTargets.map((target) => <option key={target.key} value={target.key}>{target.label}</option>)}
              </select>
            </PopRow>
          )}
          {editor.committed.points.map((p, i) => {
            const role = tool.pointRoles?.[i];
            const value = role?.uses === "price" ? null : calendarTime(p.t);
            const name = !isPriceUnits && role?.label === "가격" ? "값" : (role?.label ?? `점 ${i + 1}`);
            const fieldName = (field: string) => (name === field ? field : `${name} ${field}`);
            return (
              <div className="draw-coordinate" role="group" aria-label={name} key={`${editor.original.id}-${i}`}>
                <span>{name}</span>
                {role?.uses !== "time" && <CoordinatePriceInput label={fieldName(valueLabel)} value={p.price} onCommit={(price) => applyEditorPoint(cellId, i, { price })} />}
                {role?.uses !== "price" && (value === null
                  ? <CoordinateSecondsInput label={fieldName("시각 (Unix 초)")} value={p.t} onCommit={(t) => applyEditorPoint(cellId, i, { t })} />
                  : <CoordinateCalendarInput label={fieldName("시각")} value={value} onCommit={(t) => applyEditorPoint(cellId, i, { t })} />)}
              </div>
            );
          })}
        </Fold>}
        <Fold label="보이는 봉 주기" summary={periodsSummary(editor.draft.periods)}>
          <div className="draw-links">
            <button type="button" className="win-text-btn" aria-pressed={editor.draft.periods === null} onClick={() => applyEditorPatch(cellId, { periods: null })}>모두</button>
            <button type="button" className="win-text-btn" onClick={() => applyEditorPatch(cellId, { periods: [...MINUTE_PERIODS] })}>분봉만</button>
            <button type="button" className="win-text-btn" onClick={() => applyEditorPatch(cellId, { periods: [...CALENDAR_PERIODS] })}>일봉 이상만</button>
            <button type="button" className="win-text-btn" onClick={() => applyEditorPatch(cellId, { periods: [currentPeriod] })}>{PERIOD_LABEL[currentPeriod]}만</button>
          </div>
          {periodCells("분봉", MINUTE_PERIODS)}
          {periodCells("일봉 이상", CALENDAR_PERIODS)}
        </Fold>
      </PopoverFrame>
    </Popover>
  );
}
