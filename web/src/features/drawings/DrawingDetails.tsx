import { type PointerEvent, type RefObject, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Popover } from "../../ui/Popover";
import { belowTopbar } from "../../ui/position";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { panelDomId, tabDomId, Tabs } from "../ui/Tabs";
import { CheckIcon, CloseIcon, DRAWING_ICONS, Icon } from "../../ui/icons";
import type { Period } from "../../api/generated/Period";
import { drawingColor } from "../../chart/drawings/DrawingLayer";
import { surfaceFor } from "../../chart/drawings/DrawingSurface";
import { defaultObjectStyle, reusableStyle } from "../../chart/drawings/objects";
import { toolOf } from "../../chart/drawings/tools";
import { CALENDAR_PERIODS, MINUTE_PERIODS, PERIODS, PERIOD_LABEL } from "../../lib/symbol";
import { formatPercent, MINUS } from "../../lib/format";
import type { DrawingEditor } from "../../stores/drawingSession";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { applyEditorPatch, applyEditorPoint, keepDrawingEditor, revertDrawingEditor, switchEditorKind } from "../../chart/drawings/liveEditor";
import { INPUT, StyleFields } from "./StyleFields";
import { applyTemplateStyle, buildTemplateFromDrawing, BUILTIN_TEMPLATES, isSemanticToken, matchesTemplate, upsertTemplate } from "./templates";
import { calendarTime, parseCalendarTime, parseSeconds } from "./timeInput";
import { useDrawingTargets } from "./useDrawingTargets";
import type { WindowId } from "../../layout/kinds";

type DetailsTab = "style" | "text" | "coordinates" | "visibility";
const SCREEN_EDGE = 8;
const TEXT_EDITOR_WIDTH = 320;

function clampPosition(x: number, y: number, width: number, height: number) {
  const minY = belowTopbar();
  const maxX = Math.max(SCREEN_EDGE, window.innerWidth - width - SCREEN_EDGE);
  const maxY = Math.max(minY, window.innerHeight - height - SCREEN_EDGE);
  return {
    x: Math.round(Math.max(SCREEN_EDGE, Math.min(maxX, x))),
    y: Math.round(Math.max(minY, Math.min(maxY, y))),
  };
}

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
      step={1}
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

function DetailsTemplateMenu({ cellId, editor }: { cellId: WindowId; editor: DrawingEditor }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const anchor = useRef<HTMLButtonElement>(null);
  const saved = useUiStore((s) => s.prefs.drawing.styleTemplates);
  const tool = toolOf(editor.draft.tool);
  const hasBarStyle = Boolean(tool && (tool.bar.lineColor || tool.bar.width || tool.bar.dash || tool.bar.fill));
  const all = [...saved, ...BUILTIN_TEMPLATES];
  const trimmed = name.trim();
  const willOverwrite = trimmed.length > 0 && saved.some((s) => s.name.trim() === trimmed);

  const resetDefault = () => {
    applyEditorPatch(cellId, { style: defaultObjectStyle(editor.draft) });
    setOpen(false);
  };

  const saveAsToolDefault = () => {
    const ui = useUiStore.getState();
    ui.setDrawingPrefs({ lastStyle: { ...ui.prefs.drawing.lastStyle, [editor.draft.tool]: reusableStyle(editor.draft.style) } });
    useSelectionStore.getState().showToast("현재 스타일을 기본값으로 저장했습니다");
    setOpen(false);
  };

  const savePreset = () => {
    const label = trimmed || `내 프리셋 ${saved.length + 1}`;
    const tpl = buildTemplateFromDrawing(editor.draft, label);
    if (!tpl) return;
    useUiStore.getState().setDrawingPrefs({ styleTemplates: upsertTemplate(saved, tpl) });
    setName("");
  };

  return (
    <>
      <button ref={anchor} type="button" className="btn draw-tpl-trigger" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span>템플릿</span>
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <Popover data-chart-control anchor={anchor} solid placement="top" role="dialog" aria-label="스타일 템플릿" className="draw-quick-pop" onClose={() => setOpen(false)}>
          <PopoverFrame head={{ title: "템플릿", onClose: () => setOpen(false) }}>
            <div className="draw-tpl-actions">
              <button type="button" className="draw-tpl-apply" onClick={resetDefault}>기본 스타일로</button>
              <button type="button" className="draw-tpl-apply" onClick={saveAsToolDefault}>현재 스타일을 기본값으로 저장</button>
            </div>
            {hasBarStyle && (
              <>
                <div className="draw-tpl-list">
                  {all.map((tpl) => {
                    const isUser = saved.some((s) => s.id === tpl.id);
                    const matched = matchesTemplate(editor.draft, tpl);
                    return (
                      <div key={tpl.id} className="draw-tpl-row">
                        <button type="button" className="draw-tpl-apply" data-active={matched || undefined} aria-pressed={matched} onClick={() => { applyEditorPatch(cellId, { style: applyTemplateStyle(editor.draft, tpl) }); setOpen(false); }}>
                          <span className="draw-tpl-sample" style={{ borderTopColor: drawingColor(tpl.color), borderTopWidth: tpl.width, borderTopStyle: tpl.dash }} />
                          <span className="draw-tpl-name">{tpl.name}</span>
                          {isSemanticToken(tpl.color) && <span className="draw-tpl-token">테마</span>}
                          {matched && <span className="draw-tpl-check" aria-hidden="true"><CheckIcon size={12} /></span>}
                        </button>
                        {isUser && (
                          <button type="button" className="icon-btn" aria-label={`${tpl.name} 삭제`} onClick={() => useUiStore.getState().setDrawingPrefs({ styleTemplates: saved.filter((s) => s.id !== tpl.id) })}>
                            <CloseIcon size={12} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div className="draw-tpl-save">
                  <input type="text" className="draw-input" aria-label="새 템플릿 이름" placeholder="프리셋 이름…" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); savePreset(); } }} />
                  <button type="button" className="btn-primary" onClick={savePreset}>{willOverwrite ? "덮어쓰기" : "저장"}</button>
                </div>
              </>
            )}
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}

export function DrawingDetails({ cellId, editor, anchor }: { cellId: WindowId; editor: DrawingEditor; anchor: RefObject<HTMLElement | null> }) {
  const tool = toolOf(editor.draft.tool);
  const ids = useId();
  const [tab, setTab] = useState<DetailsTab>("style");
  const panelRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ sx: number; sy: number; bx: number; by: number } | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const hasTool = tool !== null;

  const centerModal = useCallback(() => {
    const el = panelRef.current;
    const width = el?.offsetWidth || 468;
    const height = el?.offsetHeight || 480;
    const minY = belowTopbar();
    const x = (window.innerWidth - width) / 2;
    const y = Math.max(minY, (window.innerHeight - height) / 2);
    setPos(clampPosition(x, y, width, height));
  }, []);

  useLayoutEffect(() => {
    if (!hasTool) return;
    centerModal();
  }, [centerModal, hasTool]);

  useEffect(() => {
    if (!hasTool) return;
    const clampCurrent = () => {
      const el = panelRef.current;
      if (!el) return;
      setPos((prev) => {
        if (!prev) return prev;
        const next = clampPosition(prev.x, prev.y, el.offsetWidth || 468, el.offsetHeight || 480);
        return next.x === prev.x && next.y === prev.y ? prev : next;
      });
    };
    window.addEventListener("resize", clampCurrent);
    const el = panelRef.current;
    const observer = el ? new ResizeObserver(clampCurrent) : null;
    if (el && observer) observer.observe(el);
    return () => {
      window.removeEventListener("resize", clampCurrent);
      observer?.disconnect();
    };
  }, [hasTool]);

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

  const startDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target instanceof Element && e.target.closest("button"))) return;
    const el = panelRef.current;
    if (!el) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = el.getBoundingClientRect();
    dragRef.current = { sx: e.clientX, sy: e.clientY, bx: rect.left, by: rect.top };
    setDragging(true);
  };

  const moveDrag = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const el = panelRef.current;
    const width = el?.offsetWidth || 468;
    const height = el?.offsetHeight || 480;
    setPos(clampPosition(d.bx + (e.clientX - d.sx), d.by + (e.clientY - d.sy), width, height));
  };

  const endDrag = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
  };

  const fields = (kind: "inputs" | "style" | "text") => (
    <StyleFields
      fields={tool.settings[kind] ?? []}
      style={editor.draft.style}
      text={editor.draft.text}
      change={(style) => applyEditorPatch(cellId, { style })}
      setText={(text) => applyEditorPatch(cellId, { text })}
    />
  );

  const tabs: { id: DetailsTab; label: string }[] = [
    { id: "style", label: "스타일" },
    ...(tool.settings.text ? [{ id: "text" as const, label: "글자" }] : []),
    { id: "coordinates", label: "좌표" },
    { id: "visibility", label: "보이기" },
  ];

  const panel = (id: DetailsTab, children: React.ReactNode) => (
    <div role="tabpanel" id={panelDomId(ids, id)} aria-labelledby={tabDomId(ids, id)} hidden={tab !== id} className="draw-panel">{children}</div>
  );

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

  return (
    <Popover
      panelRef={panelRef}
      data-chart-control
      anchor={anchor}
      anchorRect={() => undefined}
      solid
      onClose={(reason) => (reason === "escape" ? revertDrawingEditor(cellId) : keepDrawingEditor(cellId))}
      className="draw-details"
      data-dragging={dragging ? "true" : undefined}
      style={pos ? { left: pos.x, top: pos.y } : undefined}
      role="dialog"
      aria-label={`${tool.label} 세부 설정`}
    >
      <PopoverFrame>
      <div
        className="draw-dialog-head"
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <span className="draw-dialog-grip" aria-hidden="true"><Icon path={DRAWING_ICONS.grip} size={14} /></span>
        <span className="draw-dialog-icon" aria-hidden="true"><Icon path={tool.icon} size={15} /></span>
        <div className="draw-dialog-title">
          <strong>{tool.label}</strong>
          <span className="draw-dialog-sub">실시간 반영 · 드래그 이동</span>
        </div>
        <div className="draw-dialog-actions">
          <button type="button" className="icon-btn" aria-label="중앙으로 이동" title="중앙으로 이동" onClick={centerModal}>⌖</button>
          <button type="button" className="icon-btn" aria-label="세부 설정 닫기" onClick={() => keepDrawingEditor(cellId)}><CloseIcon /></button>
        </div>
      </div>
      <Tabs label="세부 설정 묶음" idPrefix={ids} items={tabs} value={tab} onChange={(id) => setTab(id as DetailsTab)} className="draw-tabs" />
      <div className="draw-details-body">
        {panel("style", <>{tool.settings.inputs && fields("inputs")}{fields("style")}</>)}
        {tool.settings.text && panel("text", fields("text"))}
        {panel("coordinates", <>
          {activeTarget && mergedTargets.length >= 2 && (
            <label className="draw-coord-panel">
              <span>기준 지표</span>
              <select
                aria-label="기준 지표"
                className={INPUT}
                value={activeTarget.key}
                onChange={(e) => switchReferenceTarget(e.target.value)}
              >
                {mergedTargets.map((target) => (
                  <option key={target.key} value={target.key}>{target.label}</option>
                ))}
              </select>
            </label>
          )}
          {priceDiff !== null && (
            <div className="draw-coord-summary">
              <span>구간 요약</span>
              <strong className={priceDiff > 0 ? "text-up" : priceDiff < 0 ? "text-down" : "text-text-2"}>
                {priceDiff > 0 ? "+" : priceDiff < 0 ? MINUS : ""}{ctx ? ctx.formatPrice(Math.abs(priceDiff)) : Math.abs(priceDiff).toLocaleString("ko-KR")}
                {pricePct !== null ? ` (${formatPercent(pricePct)})` : ""}
              </strong>
              {barsSpan !== null && <span className="draw-coord-bars">{barsSpan.count}봉</span>}
            </div>
          )}
          {editor.committed.points.map((p, i) => {
            const role = tool.pointRoles?.[i];
            const value = role?.uses === "price" ? null : calendarTime(p.t);
            const name = !isPriceUnits && role?.label === "가격" ? "값" : (role?.label ?? `점 ${i + 1}`);
            const fieldName = (field: string) => (name === field ? field : `${name} ${field}`);
            return (
              <fieldset className="draw-coordinate" key={`${editor.original.id}-${i}`}>
                <legend>{name}</legend>
                <div className="draw-coordinate-grid">
                  {role?.uses !== "time" && (
                    <label>
                      <span>{valueLabel}</span>
                      <CoordinatePriceInput label={fieldName(valueLabel)} value={p.price} onCommit={(price) => applyEditorPoint(cellId, i, { price })} />
                    </label>
                  )}
                  {role?.uses !== "price" && (value === null
                    ? (
                      <label>
                        <span>시각 (Unix 초)</span>
                        <CoordinateSecondsInput label={fieldName("시각 (Unix 초)")} value={p.t} onCommit={(t) => applyEditorPoint(cellId, i, { t })} />
                      </label>
                    )
                    : (
                      <label>
                        <span>시각 (KST)</span>
                        <CoordinateCalendarInput label={fieldName("시각")} value={value} onCommit={(t) => applyEditorPoint(cellId, i, { t })} />
                      </label>
                    ))}
                </div>
              </fieldset>
            );
          })}
        </>)}
        {panel("visibility", <>
          <div className="draw-visibility-top">
            <label className="draw-visibility-all">
              <input type="checkbox" checked={editor.draft.periods === null} onChange={(e) => applyEditorPatch(cellId, { periods: e.target.checked ? null : [...PERIODS] })} />
              모든 봉 주기
            </label>
            <div className="draw-quick-chips">
              <button type="button" className="ui-chip draw-chip-btn" data-size="xs" onClick={() => applyEditorPatch(cellId, { periods: [...MINUTE_PERIODS] })}>분봉만</button>
              <button type="button" className="ui-chip draw-chip-btn" data-size="xs" onClick={() => applyEditorPatch(cellId, { periods: [...CALENDAR_PERIODS] })}>일·주·월 이상</button>
              <button type="button" className="ui-chip draw-chip-btn" data-size="xs" onClick={() => applyEditorPatch(cellId, { periods: [currentPeriod] })}>현재 주기({PERIOD_LABEL[currentPeriod]})만</button>
            </div>
          </div>
          <div className="draw-period-group">
            <span className="draw-period-title">분봉</span>
            <div className="draw-periods">
              {MINUTE_PERIODS.map((p: Period) => (
                <label key={p} data-checked={isPeriodChecked(p) || undefined}>
                  <input type="checkbox" checked={isPeriodChecked(p)} onChange={(e) => togglePeriod(p, e.target.checked)} />
                  {PERIOD_LABEL[p]}
                </label>
              ))}
            </div>
          </div>
          <div className="draw-period-group">
            <span className="draw-period-title">일 · 주 · 월 · 분기 · 년</span>
            <div className="draw-periods">
              {CALENDAR_PERIODS.map((p: Period) => (
                <label key={p} data-checked={isPeriodChecked(p) || undefined}>
                  <input type="checkbox" checked={isPeriodChecked(p)} onChange={(e) => togglePeriod(p, e.target.checked)} />
                  {PERIOD_LABEL[p]}
                </label>
              ))}
            </div>
          </div>
        </>)}
      </div>
      <div className="draw-settings-foot">
        <DetailsTemplateMenu cellId={cellId} editor={editor} />
        <span className="draw-settings-hint">변경 즉시 저장 · Esc 되돌리기</span>
      </div>
      </PopoverFrame>
    </Popover>
  );
}

export function DrawingTextEditor({ cellId, editor }: { cellId: WindowId; editor: DrawingEditor }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const surface = surfaceFor(cellId);
  useDrawingTargets(surface);
  const p = editor.draft.points.at(-1);
  const ctx = surface?.toolContextFor(editor.draft) ?? null;
  const pane = surface?.paneBoundsFor(editor.draft) ?? { top: 0, height: 400, width: 500 };
  const at = p && ctx ? ctx.toScreen(p) : null;
  const minTop = pane.top + 8;
  const maxTop = Math.max(minTop, pane.top + pane.height - 160);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  return (
    <>
      <div
        data-chart-control
        ref={anchor}
        style={{
          position: "absolute",
          left: Math.max(8, Math.min(at?.x ?? 80, Math.max(8, pane.width - TEXT_EDITOR_WIDTH))),
          top: Math.max(minTop, Math.min(at ? pane.top + at.y : pane.top + 80, maxTop)),
        }}
      />
      <Popover
        data-chart-control
        anchorRect={() => anchor.current?.getBoundingClientRect()}
        onClose={(reason) => (reason === "escape" ? revertDrawingEditor(cellId) : keepDrawingEditor(cellId))}
        className="draw-text-editor"
      >
        <PopoverFrame>
          <textarea
            ref={ref}
            className={INPUT}
            aria-label="드로잉 글자"
            rows={3}
            value={editor.draft.text ?? ""}
            onChange={(e) => applyEditorPatch(cellId, { text: e.target.value })}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                keepDrawingEditor(cellId);
              }
              if (e.key === "Escape") {
                e.preventDefault();
                revertDrawingEditor(cellId);
              }
            }}
          />
          <div>
            <span>Enter 닫기 · Shift+Enter 줄바꿈 · Esc 되돌리기</span>
            <button type="button" className="btn btn-sm" onClick={() => switchEditorKind(cellId, "settings")}>세부 설정</button>
          </div>
        </PopoverFrame>
      </Popover>
    </>
  );
}
