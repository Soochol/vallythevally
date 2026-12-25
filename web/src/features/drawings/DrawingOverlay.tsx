import { Popover } from "../../ui/Popover";
import { PopoverFrame, PopSwitchRow } from "../overlay/PopoverFrame";
import { ErrorState } from "../overlay/State";
import { Kbd } from "../ui/Kbd";
import { Icon, DRAWING_ICONS, CheckIcon, CopyIcon, MoreIcon, CloseIcon, GripIcon } from "../../ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import { type PointerEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { bookReplayAvailable, useBookReplayAccess, useBookReplayDays } from "../../api/bookReplay";
import { useSymbolInfo } from "../../api/queries";
import { drawingColor } from "../../chart/drawings/DrawingLayer";
import { ColorPicker } from "../color/ColorPicker";
import { surfaceFor } from "../../chart/drawings/DrawingSurface";
import { drawingSync, useDrawingVersion } from "../../chart/drawings/sync";
import { layoutReceipt } from "../../persist/layoutReceipt";
import { toolOf } from "../../chart/drawings/tools";
import type { DrawingTemplate } from "../../chart/drawings/prefs";
import type { DrawingBody, Extend } from "../../chart/drawings/types";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { isIndexCode, isMinutePeriod } from "../../lib/symbol";
import { cellDrawing, useDrawingSession } from "../../stores/drawingSession";
import { useLayoutStore } from "../../stores/layout";
import { useVisitorRealtimeClosed } from "../../stores/visitorGate";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { Menu } from "../menu/Menu";
import { replayBlockedGroupSymbol } from "../tick-replay/scope";
import { WatchGroupPickerMenu } from "../watch/WatchGroupPickerMenu";
import { DashInput, WidthInput } from "./StyleFields";
import { drawingMenu, framedEmptyAreaMenu, type FramedMenu, type TickReplayMenuContext } from "./menus";
import { DrawingDetails, DrawingTextEditor } from "./DrawingDetails";
import { FavoritesQuickBar } from "./FavoritesQuickBar";
import { keepDrawingEditor } from "../../chart/drawings/liveEditor";
import { ObjectTree } from "./ObjectTree";
import { applyTemplateStyle, buildTemplateFromDrawing, BUILTIN_TEMPLATES, isSemanticToken, matchesTemplate, upsertTemplate } from "./templates";
import { useDrawingTargets } from "./useDrawingTargets";
import type { WindowId } from "../../layout/kinds";

export function DrawingOverlay({ cellId }: { cellId: WindowId }) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const cell = useDrawingSession((s) => cellDrawing(s, cellId)); const sync = drawingSync(useQueryClient(), layoutReceipt); useDrawingVersion(sync);
  const hideAll = useUiStore((s) => s.prefs.drawing.hideAll);
  const root = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const [watchPickerOpen, setWatchPickerOpen] = useState(false);
  const surface = surfaceFor(cellId);
  useDrawingTargets(surface);
  const view = surface?.host.view() ?? null;
  const symbolInfo = useSymbolInfo(view?.symbol ?? null).data;
  useEffect(() => {
    if (cell.popup === null) setWatchPickerOpen(false);
  }, [cell.popup]);
  const visibleSelected = surface
    ? surface.selected().filter((d) => !cell.hiddenIds.includes(d.id) && surface.resolveDrawing(d).kind === "shown")
    : [];
  const editorHidden = cell.editor !== null && (
    !desktop ||
    !surface ||
    hideAll ||
    (cell.editor.kind === "settings"
      ? cell.selected.length === 0 || visibleSelected.length === 0
      : cell.hiddenIds.includes(cell.editor.original.id)
        || !surface.sync.drawings(cell.editor.original.symbol).some((d) => d.id === cell.editor!.original.id)
        || surface.resolveDrawing(cell.editor.draft).kind !== "shown")
  );
  useEffect(() => {
    if (editorHidden) keepDrawingEditor(cellId, false);
  }, [cellId, editorHidden, cell.editor]);
  const isMinuteStock = view !== null && isMinutePeriod(view.period) && !isIndexCode(view.symbol);
  const access = useBookReplayAccess(!useVisitorRealtimeClosed());
  const available = bookReplayAvailable(access);
  const daysQuery = useBookReplayDays(view?.symbol ?? "", desktop && available && isMinuteStock);
  const blockedGroupCode = useLayoutStore((s) => replayBlockedGroupSymbol(s.layout, cellId, s.groupSymbols, s.lockedWindows));
  const blockedGroupInfo = useSymbolInfo(desktop && available && isMinuteStock ? blockedGroupCode : null);
  const tickReplayMenu = useMemo<TickReplayMenuContext | null>(() => {
    if (!available || !isMinuteStock) return null;
    return {
      days: new Set(daysQuery.data?.days ?? []),
      pending: daysQuery.isPending,
      blockedGroupName: blockedGroupCode === null ? null : (blockedGroupInfo.data?.name ?? blockedGroupCode),
    };
  }, [available, isMinuteStock, daysQuery.data?.days, daysQuery.isPending, blockedGroupCode, blockedGroupInfo.data?.name]);
  const menu: FramedMenu | null = desktop && surface && cell.popup && !(watchPickerOpen && view)
    ? cell.popup.id === null
      ? framedEmptyAreaMenu(surface, cell.popup.fromChart ? { x: cell.popup.x, y: cell.popup.y } : null, tickReplayMenu, () => setWatchPickerOpen(true))
      : { frame: null, items: drawingMenu(surface, more, () => setMore((open) => !open)) }
    : null;
  const menuItems = menu?.items ?? null;
  const menuEmpty = menuItems !== null && menuItems.length === 0;
  useEffect(() => {
    if (menuEmpty) useDrawingSession.getState().patchCell(cellId, { popup: null });
  }, [menuEmpty, cellId]);
  if (!desktop || !surface) return null;
  const error = sync.loadError(view?.symbol ?? "");
  return <div data-chart-control ref={root} className="drawing-overlay" onPointerDown={(e) => e.stopPropagation()}>
    {error && <div className="draw-load-error"><ErrorState message={error} retry={() => sync.refresh()} /></div>}
    <KeepDrawingHud cellId={cellId} />
    <FavoritesQuickBar cellId={cellId} />
    <ObjectTree cellId={cellId} />
    {cell.selected.length > 0 && cell.editor?.kind !== "text" && <FloatingBar cellId={cellId} />}
    {cell.popup && (watchPickerOpen && view ? (
      <WatchGroupPickerMenu
        key="chart-watch-picker"
        code={view.symbol}
        name={symbolInfo?.name ?? view.symbol}
        label={`${symbolInfo?.name ?? view.symbol} 관심종목에 넣기`}
        root={root}
        style={{ left: cell.popup.x, top: cell.popup.y }}
        onBack={() => setWatchPickerOpen(false)}
        onClose={(restore) => {
          setWatchPickerOpen(false);
          setMore(false);
          useDrawingSession.getState().patchCell(cellId, { popup: null });
          if (restore) surface.focus();
        }}
      />
    ) : menuItems !== null && menuItems.length > 0 && (
      <Menu
        label="드로잉 메뉴"
        root={root}
        items={menuItems}
        frame={menu?.frame ?? undefined}
        className="fixed max-h-[min(600px,85vh)] overflow-y-auto text-s"
        style={{ left: cell.popup.x, top: cell.popup.y, minWidth: 220 }}
        onClose={(restore) => {
          setWatchPickerOpen(false);
          setMore(false);
          useDrawingSession.getState().patchCell(cellId, { popup: null });
          if (restore) surface.focus();
        }}
      />
    ))}
    {cell.editor?.kind === "text" && !editorHidden && <DrawingTextEditor cellId={cellId} editor={cell.editor} />}
  </div>;
}

const HUD_EDGE_MARGIN = 8;
const INTERACTIVE_HUD_CONTROL = "button:not([data-drag-handle]), input, select, textarea, a";

function clampHudCoord(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function KeepDrawingHud({ cellId }: { cellId: WindowId }) {
  const activeCell = useSelectionStore((s) => s.activeCell);
  const activeTool = useDrawingSession((s) => s.tool);
  const pinnedTool = useDrawingSession((s) => s.pinnedTool);
  const savedPos = useDrawingSession((s) => cellDrawing(s, cellId).keepHudAt);
  const keepDrawing = useUiStore((s) => s.prefs.drawing.keepDrawing);
  const barRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const savedPosRef = useRef(savedPos);
  savedPosRef.current = savedPos;
  const dragRef = useRef<{
    readonly pointerId: number;
    readonly originX: number;
    readonly originY: number;
    readonly startX: number;
    readonly startY: number;
    readonly maxX: number;
    readonly maxY: number;
  } | null>(null);
  const spec = activeTool === null ? undefined : toolOf(activeTool);
  const shown = cellId === activeCell && activeTool !== null && (keepDrawing || pinnedTool === activeTool) && spec !== undefined;

  useLayoutEffect(() => {
    if (!shown) return;
    const bar = barRef.current;
    const host = bar?.offsetParent instanceof HTMLElement ? bar.offsetParent : bar?.parentElement;
    if (!bar || !(host instanceof HTMLElement)) return;
    const clampToHost = () => {
      const prev = savedPosRef.current;
      if (prev === null) return;
      const barRect = bar.getBoundingClientRect();
      if (host.clientWidth <= 0 || host.clientHeight <= 0 || barRect.width <= 0 || barRect.height <= 0) return;
      const maxX = Math.max(HUD_EDGE_MARGIN, host.clientWidth - barRect.width - HUD_EDGE_MARGIN);
      const maxY = Math.max(HUD_EDGE_MARGIN, host.clientHeight - barRect.height - HUD_EDGE_MARGIN);
      const nextX = clampHudCoord(prev.x, HUD_EDGE_MARGIN, maxX);
      const nextY = clampHudCoord(prev.y, HUD_EDGE_MARGIN, maxY);
      if (nextX !== prev.x || nextY !== prev.y) {
        useDrawingSession.getState().patchCell(cellId, { keepHudAt: { x: nextX, y: nextY } });
      }
    };
    clampToHost();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(clampToHost);
    observer.observe(host);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [shown, cellId, spec?.label]);

  if (!shown || !spec) return null;

  const onHudPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest(INTERACTIVE_HUD_CONTROL) !== null) return;
    const bar = barRef.current;
    const host = bar?.offsetParent instanceof HTMLElement ? bar.offsetParent : bar?.parentElement;
    if (!bar || !(host instanceof HTMLElement)) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const barRect = bar.getBoundingClientRect();
    const hostRect = host.getBoundingClientRect();
    dragRef.current = {
      pointerId: event.pointerId,
      originX: event.clientX,
      originY: event.clientY,
      startX: barRect.left - hostRect.left - host.clientLeft,
      startY: barRect.top - hostRect.top - host.clientTop,
      maxX: Math.max(HUD_EDGE_MARGIN, host.clientWidth - barRect.width - HUD_EDGE_MARGIN),
      maxY: Math.max(HUD_EDGE_MARGIN, host.clientHeight - barRect.height - HUD_EDGE_MARGIN),
    };
    setDragging(true);
  };

  const onHudPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    useDrawingSession.getState().patchCell(cellId, {
      keepHudAt: {
        x: clampHudCoord(drag.startX + event.clientX - drag.originX, HUD_EDGE_MARGIN, drag.maxX),
        y: clampHudCoord(drag.startY + event.clientY - drag.originY, HUD_EDGE_MARGIN, drag.maxY),
      },
    });
  };

  const onHudPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const posStyle = savedPos === null
    ? undefined
    : { left: `${savedPos.x}px`, top: `${savedPos.y}px`, transform: "none" };

  return (
    <div
      ref={barRef}
      className="ui-mode-bar draw-keep-hud"
      role="status"
      aria-live="polite"
      aria-label="연속 그리기 상태"
      data-testid="keep-drawing-hud"
      data-draggable="true"
      data-dragging={dragging ? "true" : "false"}
      style={posStyle}
      onPointerDown={onHudPointerDown}
      onPointerMove={onHudPointerMove}
      onPointerUp={onHudPointerEnd}
      onPointerCancel={onHudPointerEnd}
      onLostPointerCapture={onHudPointerEnd}
    >
      <button
        type="button"
        className="ui-mode-bar-grip"
        data-drag-handle=""
        data-testid="keep-drawing-drag-handle"
        aria-label="연속 그리기 상태 바 옮기기"
      >
        <GripIcon size={14} />
      </button>
      <span className="ui-mode-bar-status">
        <span className="ui-mode-bar-dot" aria-hidden="true" />
        <span className="ui-mode-bar-title">연속 그리기</span>{" "}
        <span className="ui-mode-bar-sub">· {spec.label}</span>
      </span>
      <span className="ui-mode-bar-sep" aria-hidden="true" />
      <span className="ui-mode-bar-exit-wrap">
        <Kbd className="ui-mode-bar-kbd" aria-hidden="true">Esc</Kbd>
        <button
          type="button"
          className="ui-mode-bar-close"
          data-testid="keep-drawing-exit"
          aria-label="연속 그리기 종료"
          title="연속 그리기 종료 (Esc)"
          onClick={() => {
            useDrawingSession.getState().setTool(cellId, null);
            if (keepDrawing) useUiStore.getState().setDrawingPrefs({ keepDrawing: false });
            surfaceFor(cellId)?.focus();
          }}
        >
          <CloseIcon size={13} />
        </button>
      </span>
    </div>
  );
}

function toggleExtendSide(current: Extend, side: "left" | "right"): Extend {
  const hasLeft = current === "left" || current === "both";
  const hasRight = current === "right" || current === "both";
  const nextLeft = side === "left" ? !hasLeft : hasLeft;
  const nextRight = side === "right" ? !hasRight : hasRight;
  if (nextLeft && nextRight) return "both";
  if (nextLeft) return "left";
  if (nextRight) return "right";
  return "none";
}

function FloatingBar({ cellId }: { cellId: WindowId }) {
  const surface = surfaceFor(cellId)!; const cell = useDrawingSession((s) => cellDrawing(s, cellId));
  useDrawingTargets(surface);
  const selected = surface.selected(); const root = useRef<HTMLDivElement>(null);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const hideAll = useUiStore((s) => s.prefs.drawing.hideAll);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const drag = useRef<{ x: number; y: number; baseX: number; baseY: number } | null>(null);
  const size = useRef({ w: 420, h: 38 });
  const framesWithoutBounds = useRef(0);
  const lastSpot = useRef<{ x: number; y: number } | null>(null);
  const styleSnapshot = useRef<ReadonlyMap<string, DrawingBody["style"]> | null>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let raf = 0;
    let disposed = false;
    let settled = false;
    let observedToolbar: HTMLElement | null = null;
    const schedule = () => {
      if (disposed || raf !== 0) return;
      raf = requestAnimationFrame(sync);
    };
    const resizeObserver = new ResizeObserver(schedule);
    resizeObserver.observe(surface.host.el);
    const sync = () => {
      raf = 0;
      if (disposed) return;
      if (!root.current) {
        if (observedToolbar) {
          resizeObserver.unobserve(observedToolbar);
          observedToolbar = null;
        }
        setPosition(null); setShown(false); settled = false; framesWithoutBounds.current = 0; lastSpot.current = null;
        return;
      }
      const bounds = surface.selectionBounds();
      const pane = surface.selectionPaneBounds();
      if (pane.height <= 0) return;
      root.current.style.setProperty("--floating-max", `${Math.max(0, pane.width - 16)}px`);
      const toolbar = root.current.querySelector<HTMLElement>(".drawing-floating");
      if (toolbar) {
        if (toolbar !== observedToolbar) {
          if (observedToolbar) resizeObserver.unobserve(observedToolbar);
          resizeObserver.observe(toolbar);
          observedToolbar = toolbar;
        }
        size.current = { w: toolbar.offsetWidth, h: toolbar.offsetHeight };
      }
      const { w, h } = size.current;
      const saved = cellDrawing(useDrawingSession.getState(), cellId).toolbarAt;
      if (bounds || saved) framesWithoutBounds.current = 0;
      else if (framesWithoutBounds.current++ < 2) { schedule(); return; }
      const left = Math.max(8, Math.min(saved?.x ?? (bounds ? (bounds.x1 + bounds.x2 - w) / 2 : 20), Math.max(8, pane.width - w - 8)));
      const top = pane.top === 0 ? 48 : pane.top + 8;
      const above = bounds ? bounds.y1 - h - 14 : top + 12;
      const below = (bounds?.y2 ?? top + 12) + 14;
      const lowest = Math.max(top, pane.top + pane.height - h - 8);
      const hostLowest = Math.max(8, surface.host.el.clientHeight - h - 8);
      const y = saved ? Math.max(8, Math.min(saved.y, hostLowest))
        : Math.max(top, Math.min(Math.max(top, above < top ? below : above), lowest));
      const last = lastSpot.current; lastSpot.current = { x: left, y };
      const stable = last !== null && Math.abs(last.x - left) < 0.5 && Math.abs(last.y - y) < 0.5;
      setPosition((old) => old && Math.abs(old.x - left) < 0.5 && Math.abs(old.y - y) < 0.5 ? old : { x: left, y });
      if (stable) { settled = true; setShown(true); }
      else if (!settled) schedule();
    };
    const unsubscribeFrame = surface.onFrame(schedule);
    const unsubscribeTargets = surface.onTargets(schedule);
    const unsubscribeSession = useDrawingSession.subscribe(schedule);
    sync();
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      resizeObserver.disconnect();
      unsubscribeFrame();
      unsubscribeTargets();
      unsubscribeSession();
    };
  }, [surface, cellId]);
  const visibleSelected = selected.filter((d) => !cell.hiddenIds.includes(d.id) && surface.resolveDrawing(d).kind === "shown");
  if (!visibleSelected.length || hideAll) return null;
  const first = visibleSelected[0]!; const tool = toolOf(first.tool); if (!tool) return null;
  const common = (field: keyof typeof tool.bar) => visibleSelected.every((d) => toolOf(d.tool)?.bar[field] !== undefined);
  const change = (update: (d: DrawingBody) => DrawingBody) => {
    surface.updateSelected(update);
  };
  const captureStyles = () => {
    styleSnapshot.current = new Map(visibleSelected.map((d) => [d.id, d.style]));
  };
  const clearStyleSnapshot = () => {
    styleSnapshot.current = null;
  };
  const revertStyles = () => {
    const saved = styleSnapshot.current;
    styleSnapshot.current = null;
    if (!saved) return;
    change((d) => {
      const prev = saved.get(d.id);
      return prev === undefined ? d : { ...d, style: prev };
    });
  };
  const extendVal = common("extend") && tool.bar.extend ? tool.bar.extend.get(first.style) : null;
  const statsVal = common("statsAlways") && tool.bar.statsAlways ? tool.bar.statsAlways.get(first.style) : null;
  const fillVal = common("fill") && tool.bar.fill ? tool.bar.fill.get(first.style) : null;
  const lineOpacityVal = common("lineOpacity") && tool.bar.lineOpacity ? tool.bar.lineOpacity.get(first.style) : undefined;
  return <div ref={root} style={{ position: "absolute", left: position?.x, top: position?.y, visibility: shown ? undefined : "hidden" }}>{position && <Popover anchor={root} follow solid focus={false} dismiss={false} blockChartKeys={false} restoreFocus={false} onClose={() => {}} role="toolbar" aria-label="드로잉 스타일" className="drawing-floating" onPointerDown={(e) => { if (e.target instanceof HTMLButtonElement) e.preventDefault(); }}>
    <button type="button" className="draw-grip" aria-label="스타일 막대 옮기기" onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, baseX: position?.x ?? 0, baseY: position?.y ?? 0 }; }}
      onPointerMove={(e) => { const d = drag.current; if (d) useDrawingSession.getState().patchCell(cellId, { toolbarAt: { x: d.baseX + e.clientX - d.x, y: d.baseY + e.clientY - d.y } }); }} onPointerUp={() => { drag.current = null; }}><Icon path={DRAWING_ICONS.grip} /></button>
    {visibleSelected.length > 1 && <span className="draw-bar-count" aria-live="polite">{visibleSelected.length}개 선택</span>}
    {(common("lineColor") || common("width") || common("dash")) && <TemplatePicker first={first} change={change} />}
    {common("lineColor") && tool.bar.lineColor && <ColorPicker compact label="선 색" value={tool.bar.lineColor.get(first.style)} width={tool.bar.width?.get(first.style)}
      opacity={lineOpacityVal === undefined ? undefined : { value: lineOpacityVal, min: 0.1, max: 1, onChange: (v) => change((d) => ({ ...d, style: toolOf(d.tool)?.bar.lineOpacity?.set(d.style, v) ?? d.style })) }}
      onOpen={captureStyles}
      onConfirm={clearStyleSnapshot}
      onRevert={revertStyles}
      onChange={(color) => change((d) => ({ ...d, style: toolOf(d.tool)?.bar.lineColor?.set(d.style, color) ?? d.style }))} />}
    {fillVal && tool.bar.fill && <ColorPicker compact label="채움 색" value={fillVal.color}
      toggle={{ label: "채움 켜기", checked: fillVal.on, onChange: (on) => change((d) => { const lens = toolOf(d.tool)?.bar.fill; return lens ? { ...d, style: lens.set(d.style, { ...lens.get(d.style), on }) } : d; }) }}
      opacity={{ value: fillVal.opacity, min: 0, max: 0.85, onChange: (opacity) => change((d) => { const lens = toolOf(d.tool)?.bar.fill; return lens ? { ...d, style: lens.set(d.style, { ...lens.get(d.style), on: opacity > 0, opacity }) } : d; }) }}
      onOpen={captureStyles}
      onConfirm={clearStyleSnapshot}
      onRevert={revertStyles}
      onChange={(color) => change((d) => { const lens = toolOf(d.tool)?.bar.fill; return lens ? { ...d, style: lens.set(d.style, { ...lens.get(d.style), on: true, color }) } : d; })} />}
    {common("textColor") && tool.bar.textColor && <ColorPicker compact label="글자 색" value={tool.bar.textColor.get(first.style)}
      onOpen={captureStyles}
      onConfirm={clearStyleSnapshot}
      onRevert={revertStyles}
      onChange={(color) => change((d) => ({ ...d, style: toolOf(d.tool)?.bar.textColor?.set(d.style, color) ?? d.style }))} />}
    {common("width") && tool.bar.width && <WidthInput label="선 굵기" value={tool.bar.width.get(first.style)} onChange={(v) => change((d) => ({ ...d, style: toolOf(d.tool)?.bar.width?.set(d.style, v) ?? d.style }))} />}
    {common("dash") && tool.bar.dash && <DashInput label="선 모양" value={tool.bar.dash.get(first.style)} onChange={(v) => change((d) => ({ ...d, style: toolOf(d.tool)?.bar.dash?.set(d.style, v) ?? d.style }))} />}
    {extendVal !== null && <>
      <span className="draw-bar-sep" />
      <button type="button" className="icon-btn" aria-label="왼쪽 연장" title="왼쪽 연장 1클릭" aria-pressed={extendVal === "left" || extendVal === "both"} onClick={() => change((d) => { const lens = toolOf(d.tool)?.bar.extend; return lens ? { ...d, style: lens.set(d.style, toggleExtendSide(lens.get(d.style), "left")) } : d; })}><Icon path={DRAWING_ICONS.extendLeft} /></button>
      <button type="button" className="icon-btn" aria-label="오른쪽 연장" title="오른쪽 연장 1클릭" aria-pressed={extendVal === "right" || extendVal === "both"} onClick={() => change((d) => { const lens = toolOf(d.tool)?.bar.extend; return lens ? { ...d, style: lens.set(d.style, toggleExtendSide(lens.get(d.style), "right")) } : d; })}><Icon path={DRAWING_ICONS.extendRight} /></button>
    </>}
    {statsVal !== null && <button type="button" className="icon-btn draw-bar-chip" aria-label="통계 늘 보이기" title="가격차·등락률·봉수 통계 늘 보이기" aria-pressed={statsVal} onClick={() => change((d) => { const lens = toolOf(d.tool)?.bar.statsAlways; return lens ? { ...d, style: lens.set(d.style, !statsVal) } : d; })}>Δ%</button>}
    {visibleSelected.length === 1 && tool.bar.levels && <QuickFibButton first={first} change={change} />}
    {visibleSelected.length === 1 && tool.bar.riskBudget && <QuickRiskButton first={first} change={change} />}
    <span className="draw-bar-sep" />
    {visibleSelected.length === 1 && <ZOrderButton onReorder={(dir) => surface.reorder(first.id, dir)} />}
    {visibleSelected.length === 1 && <button ref={detailsButton} className="icon-btn" aria-label="드로잉 세부 설정" title="좌표·글자·보이기 설정" aria-haspopup="dialog" aria-expanded={cell.editor?.kind === "settings"} onClick={() => { if (cell.editor) keepDrawingEditor(cellId); else surface.openEditor(first.id); }}><Icon path={DRAWING_ICONS.settings} /></button>}
    <button className="icon-btn" aria-label="드로잉 복제" title="복제" onClick={() => surface.clone()}><CopyIcon /></button>
    <button className="icon-btn" aria-label={visibleSelected.every((d) => d.locked) ? "잠금 풀기" : "잠금"} title="잠금" onClick={() => surface.updateSelected((d) => ({ ...d, locked: !visibleSelected.every((item) => item.locked) }))}><Icon path={visibleSelected.every((d) => d.locked) ? DRAWING_ICONS.lockAll : DRAWING_ICONS.unlocked} /></button>
    <button className="icon-btn" aria-label="드로잉 지우기" title="지우기 (Delete)" onClick={() => surface.remove(true)}><Icon path={DRAWING_ICONS.trash} /></button>
    <button className="icon-btn" aria-label="드로잉 더 보기" title="더 보기" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); useDrawingSession.getState().patchCell(cellId, { popup: { id: first.id, x: r.left, y: r.bottom + 5 } }); }}><MoreIcon /></button>
    <span className="sr-only">{cell.selected.length}개 선택됨</span>
  </Popover>}
    {cell.editor?.kind === "settings" && <DrawingDetails cellId={cellId} editor={cell.editor} anchor={detailsButton} />}
  </div>;
}

function TemplatePicker({ first, change }: { first: DrawingBody; change(update: (d: DrawingBody) => DrawingBody): void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const anchor = useRef<HTMLButtonElement>(null);
  const saved = useUiStore((s) => s.prefs.drawing.styleTemplates);
  const all = [...saved, ...BUILTIN_TEMPLATES];
  const trimmed = name.trim();
  const willOverwrite = trimmed.length > 0 && saved.some((s) => s.name.trim() === trimmed);

  const applyTemplate = (tpl: DrawingTemplate) => {
    change((d) => ({ ...d, style: applyTemplateStyle(d, tpl) }));
    setOpen(false);
  };

  const saveCurrent = () => {
    const label = trimmed || `내 프리셋 ${saved.length + 1}`;
    const tpl = buildTemplateFromDrawing(first, label);
    if (!tpl) return;
    useUiStore.getState().setDrawingPrefs({ styleTemplates: upsertTemplate(saved, tpl) });
    setName("");
  };

  return <>
    <button ref={anchor} type="button" className="icon-btn" aria-label="스타일 템플릿" title="스타일 템플릿 저장·적용" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
      <Icon path={DRAWING_ICONS.presets} />
    </button>
    {open && <Popover data-chart-control anchor={anchor} solid placement="bottom" role="dialog" aria-label="스타일 템플릿" className="draw-quick-pop" onClose={() => setOpen(false)}>
      <PopoverFrame head={{ title: "스타일 템플릿", onClose: () => setOpen(false) }}>
        <div className="draw-tpl-list">
          {all.map((tpl) => {
            const isUser = saved.some((s) => s.id === tpl.id);
            const matched = matchesTemplate(first, tpl);
            return <div key={tpl.id} className="draw-tpl-row">
              <button type="button" className="draw-tpl-apply" data-active={matched || undefined} aria-pressed={matched} onClick={() => applyTemplate(tpl)}>
                <span className="draw-tpl-sample" style={{ borderTopColor: drawingColor(tpl.color), borderTopWidth: tpl.width, borderTopStyle: tpl.dash }} />
                <span className="draw-tpl-name">{tpl.name}</span>
                {isSemanticToken(tpl.color) && <span className="draw-tpl-token">테마</span>}
                {matched && <span className="draw-tpl-check" aria-hidden="true"><CheckIcon size={12} /></span>}
              </button>
              {isUser && <button type="button" className="icon-btn" aria-label={`${tpl.name} 삭제`} onClick={() => useUiStore.getState().setDrawingPrefs({ styleTemplates: saved.filter((s) => s.id !== tpl.id) })}><CloseIcon size={12} /></button>}
            </div>;
          })}
        </div>
        <div className="draw-tpl-save">
          <input type="text" className="draw-input" aria-label="새 템플릿 이름" placeholder="현재 스타일 저장 이름…" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); saveCurrent(); } }} />
          <button type="button" className="btn-primary" onClick={saveCurrent}>{willOverwrite ? "덮어쓰기" : "저장"}</button>
        </div>
      </PopoverFrame>
    </Popover>}
  </>;
}

function QuickFibButton({ first, change }: { first: DrawingBody; change(update: (d: DrawingBody) => DrawingBody): void }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const bar = toolOf(first.tool)?.bar;
  if (!bar?.levels) return null;
  const levels = bar.levels.get(first.style);
  const labels = bar.fibLabels?.get(first.style);
  const reverse = bar.fibReverse?.get(first.style) ?? false;
  return <>
    <button ref={anchor} type="button" className="icon-btn draw-bar-chip" aria-label="피보나치 수준 빠른 설정" title="레벨 체크·가격 표시·반전" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)}>수준</button>
    {open && <Popover data-chart-control anchor={anchor} solid placement="bottom" role="dialog" aria-label="피보나치 수준" className="draw-quick-pop" onClose={() => setOpen(false)}>
      <PopoverFrame head={{ title: "피보나치 수준", onClose: () => setOpen(false) }}>
        <div className="draw-fib-grid">
          {levels.map((lv, idx) => (
            <label key={`${lv.value}-${idx}`} className="draw-fib-chip" data-on={lv.on || undefined}>
              <input type="checkbox" checked={lv.on} onChange={(e) => change((d) => {
                const lens = toolOf(d.tool)?.bar.levels;
                if (!lens) return d;
                const cur = lens.get(d.style);
                return { ...d, style: lens.set(d.style, cur.map((item, j) => (j === idx ? { ...item, on: e.target.checked } : item))) };
              })} />
              <i style={{ background: drawingColor(lv.color) }} />
              <span>{lv.value}</span>
            </label>
          ))}
        </div>
        {labels && bar.fibLabels && <div className="draw-quick-toggles">
          <PopSwitchRow label="가격 표시" checked={labels.price} onChange={(price) => change((d) => { const l = toolOf(d.tool)?.bar.fibLabels; return l ? { ...d, style: l.set(d.style, { ...l.get(d.style), price }) } : d; })} />
          <PopSwitchRow label="비율 표시" checked={labels.ratio} onChange={(ratio) => change((d) => { const l = toolOf(d.tool)?.bar.fibLabels; return l ? { ...d, style: l.set(d.style, { ...l.get(d.style), ratio }) } : d; })} />
          {bar.fibReverse && <PopSwitchRow label="뒤집기" checked={reverse} onChange={(checked) => change((d) => { const l = toolOf(d.tool)?.bar.fibReverse; return l ? { ...d, style: l.set(d.style, checked) } : d; })} />}
        </div>}
      </PopoverFrame>
    </Popover>}
  </>;
}

function QuickRiskButton({ first, change }: { first: DrawingBody; change(update: (d: DrawingBody) => DrawingBody): void }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const bar = toolOf(first.tool)?.bar;
  if (!bar?.riskBudget) return null;
  const budget = bar.riskBudget.get(first.style);
  const [entry, target, stop] = first.points;
  const riskPerShare = entry && stop ? Math.abs(entry.price - stop.price) : 0;
  const rewardPerShare = entry && target ? Math.abs(target.price - entry.price) : 0;
  const qty = budget > 0 && riskPerShare > 0 ? Math.floor(budget / riskPerShare) : 0;
  return <>
    <button ref={anchor} type="button" className="icon-btn" aria-label="리스크 수량 계산" title="허용 손실액 기반 추천 수량 계산" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
      <Icon path={DRAWING_ICONS.calculator} />
    </button>
    {open && <Popover data-chart-control anchor={anchor} solid placement="bottom" role="dialog" aria-label="리스크 수량 계산" className="draw-quick-pop" onClose={() => setOpen(false)}>
      <PopoverFrame head={{ title: "리스크·수량 계산기", onClose: () => setOpen(false) }}>
        <label className="draw-risk-input">
          <span>허용 손실액 (원)</span>
          <input type="number" className="draw-input" min={0} step={100000} value={budget || ""} placeholder="예: 500000" onChange={(e) => {
            const val = Number.isFinite(e.target.valueAsNumber) ? Math.max(0, e.target.valueAsNumber) : 0;
            change((d) => { const lens = toolOf(d.tool)?.bar.riskBudget; return lens ? { ...d, style: lens.set(d.style, val) } : d; });
          }} />
        </label>
        <div className="draw-risk-summary">
          <div><span>추천 수량</span><strong>{qty.toLocaleString("ko-KR")}주</strong></div>
          <div><span>총 투입 금액</span><strong>{entry ? Math.round(qty * entry.price).toLocaleString("ko-KR") : 0}원</strong></div>
          <div><span>목표 도달 시 수익</span><strong>+{Math.round(qty * rewardPerShare).toLocaleString("ko-KR")}원</strong></div>
        </div>
      </PopoverFrame>
    </Popover>}
  </>;
}

function ZOrderButton({ onReorder }: { onReorder(dir: "front" | "forward" | "backward" | "back"): void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  return <div ref={root} className="inline-flex">
    <button type="button" className="icon-btn" aria-label="드로잉 순서" title="순서 (앞/뒤 배치)" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
      <Icon path={DRAWING_ICONS.layers} />
    </button>
    {open && <Menu label="드로잉 순서" root={root} placement="bottom" onClose={() => setOpen(false)} items={[
      { kind: "action", label: "맨 앞으로", onSelect: () => onReorder("front") },
      { kind: "action", label: "앞으로", onSelect: () => onReorder("forward") },
      { kind: "action", label: "뒤로", onSelect: () => onReorder("backward") },
      { kind: "action", label: "맨 뒤로", onSelect: () => onReorder("back") },
    ]} />}
  </div>;
}
