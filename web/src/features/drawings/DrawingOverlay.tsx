import { Popover } from "../../ui/Popover";
import { ErrorState } from "../overlay/State";
import { Kbd } from "../ui/Kbd";
import { Icon, DRAWING_ICONS, MoreIcon, CloseIcon, GripIcon, SlidersIcon } from "../../ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import { type PointerEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { bookReplayAvailable, useBookReplayAccess, useBookReplayDays } from "../../api/bookReplay";
import { useSymbolInfo } from "../../api/queries";
import { ColorPicker } from "../color/ColorPicker";
import { surfaceFor } from "../../chart/drawings/DrawingSurface";
import { drawingSync, useDrawingVersion } from "../../chart/drawings/sync";
import { layoutReceipt } from "../../persist/layoutReceipt";
import { toolOf } from "../../chart/drawings/tools";
import type { DrawingBody } from "../../chart/drawings/types";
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
import { drawingMenu, framedEmptyAreaMenu, type FramedMenu, type TickReplayMenuContext } from "./menus";
import { LevelsButton, RiskButton, TextSizeButtons } from "./barButtons";
import { LineButton, type LineLook } from "./LineButton";
import { clampTo, styleBarSpot } from "./styleBarSpot";
import { TemplateList } from "./TemplateList";
import type { Lens, Tool } from "../../chart/drawings/toolSpec";
import { DrawingDetails } from "./DrawingDetails";
import { DrawingTextEditor } from "./DrawingTextEditor";
import { keepDrawingEditor } from "../../chart/drawings/liveEditor";
import { ObjectTree } from "./ObjectTree";
import { useDrawingTargets } from "./useDrawingTargets";
import type { WindowId } from "../../layout/kinds";

export function DrawingOverlay({ cellId }: { cellId: WindowId }) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const cell = useDrawingSession((s) => cellDrawing(s, cellId)); const sync = drawingSync(useQueryClient(), layoutReceipt); useDrawingVersion(sync);
  const hideAll = useUiStore((s) => s.prefs.drawing.hideAll);
  const root = useRef<HTMLDivElement>(null);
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
      : { frame: null, items: drawingMenu(surface) }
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
        <span className="ui-mode-bar-title">{spec.label} 계속 그리기</span>
      </span>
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

function FloatingBar({ cellId }: { cellId: WindowId }) {
  const surface = surfaceFor(cellId)!; const cell = useDrawingSession((s) => cellDrawing(s, cellId));
  useDrawingTargets(surface);
  const selected = surface.selected(); const root = useRef<HTMLDivElement>(null);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const hideAll = useUiStore((s) => s.prefs.drawing.hideAll);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const drag = useRef<{ x: number; y: number; baseX: number; baseY: number } | null>(null);
  const size = useRef({ w: 200, h: 36 });
  const framesWithoutBounds = useRef(0);
  const lastSpot = useRef<{ x: number; y: number } | null>(null);
  const styleSnapshot = useRef<(() => void) | null>(null);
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
        const holdsOpenPopover = toolbar.querySelector("[aria-expanded=true]") !== null;
        if (settled && holdsOpenPopover) return;
      }
      const { w, h } = size.current;
      const saved = cellDrawing(useDrawingSession.getState(), cellId).toolbarAt;
      if (bounds || saved) framesWithoutBounds.current = 0;
      else if (framesWithoutBounds.current++ < 2) { schedule(); return; }
      const hostHeight = surface.host.el.clientHeight;
      const { x: left, y } = saved
        ? { x: clampTo(saved.x, 8, pane.width - w - 8), y: clampTo(saved.y, 8, hostHeight - h - 8) }
        : styleBarSpot(bounds, { width: w, height: h }, pane);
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
  const styleRestorer = () => {
    const saved = new Map(visibleSelected.map((d) => [d.id, d.style]));
    return () => change((d) => {
      const prev = saved.get(d.id);
      return prev === undefined ? d : { ...d, style: prev };
    });
  };
  const captureStyles = () => {
    styleSnapshot.current = styleRestorer();
  };
  const clearStyleSnapshot = () => {
    styleSnapshot.current = null;
  };
  const revertStyles = () => {
    const restore = styleSnapshot.current;
    styleSnapshot.current = null;
    restore?.();
  };
  const applyLens = <V,>(pick: (bar: Tool["bar"]) => Lens<unknown, V> | undefined, next: (value: V) => V) => change((d) => {
    const bar = toolOf(d.tool)?.bar;
    const lens = bar && pick(bar);
    return lens ? { ...d, style: lens.set(d.style, next(lens.get(d.style))) } : d;
  });
  const look: LineLook = {
    color: common("lineColor") ? tool.bar.lineColor?.get(first.style) : undefined,
    width: common("width") ? tool.bar.width?.get(first.style) : undefined,
    dash: common("dash") ? tool.bar.dash?.get(first.style) : undefined,
    opacity: common("lineOpacity") ? tool.bar.lineOpacity?.get(first.style) : undefined,
  };
  const drawsLine = look.color !== undefined || look.width !== undefined || look.dash !== undefined;
  const changeLook = ({ color, width, dash, opacity }: LineLook) => {
    if (color !== undefined) applyLens((bar) => bar.lineColor, () => color);
    if (width !== undefined) applyLens((bar) => bar.width, () => width);
    if (dash !== undefined) applyLens((bar) => bar.dash, () => dash);
    if (opacity !== undefined) applyLens((bar) => bar.lineOpacity, () => opacity);
  };
  const single = visibleSelected.length === 1;
  const allLocked = visibleSelected.every((d) => d.locked);
  const fillVal = common("fill") && !tool.bar.riskBudget ? tool.bar.fill?.get(first.style) : undefined;
  const textColor = !drawsLine && tool.text?.editOnPlace && common("textColor") ? tool.bar.textColor?.get(first.style) : undefined;
  const label = tool.settings.text?.find((field) => field.kind === "textStyle")?.lens;
  return <div ref={root} style={{ position: "absolute", left: position?.x, top: position?.y, visibility: shown ? undefined : "hidden" }}>{position && <Popover anchor={root} follow solid focus={false} dismiss={false} blockChartKeys={false} restoreFocus={false} onClose={() => {}} role="toolbar" aria-label="드로잉 스타일" className="drawing-floating" onPointerDown={(e) => { if (e.target instanceof HTMLButtonElement) e.preventDefault(); }}>
    <button type="button" className="draw-grip" aria-label="스타일 막대 옮기기" onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, baseX: position?.x ?? 0, baseY: position?.y ?? 0 }; }}
      onPointerMove={(e) => { const d = drag.current; if (d) useDrawingSession.getState().patchCell(cellId, { toolbarAt: { x: d.baseX + e.clientX - d.x, y: d.baseY + e.clientY - d.y } }); }} onPointerUp={() => { drag.current = null; }}><Icon path={DRAWING_ICONS.grip} /></button>
    {visibleSelected.length > 1 && <span className="draw-bar-count" aria-live="polite">{visibleSelected.length}개</span>}
    {drawsLine && <LineButton label="선" look={look} capture={styleRestorer} onChange={changeLook} extra={single && <TemplateList drawing={first} change={change} />} />}
    {fillVal && textColor === undefined && <ColorPicker compact label="채움 색" value={fillVal.color}
      toggle={{ label: "채움 켜기", checked: fillVal.on, onChange: (on) => applyLens((bar) => bar.fill, (fill) => ({ ...fill, on })) }}
      opacity={{ value: fillVal.opacity, min: 0, max: 0.85, onChange: (opacity) => applyLens((bar) => bar.fill, (fill) => ({ ...fill, on: opacity > 0, opacity })) }}
      onOpen={captureStyles}
      onConfirm={clearStyleSnapshot}
      onRevert={revertStyles}
      onChange={(color) => applyLens((bar) => bar.fill, (fill) => ({ ...fill, on: true, color }))} />}
    {textColor !== undefined && <ColorPicker compact label="글자 색" value={textColor}
      onOpen={captureStyles}
      onConfirm={clearStyleSnapshot}
      onRevert={revertStyles}
      onChange={(color) => applyLens((bar) => bar.textColor, () => color)} />}
    {single && textColor !== undefined && label && <TextSizeButtons value={label.get(first.style)} onChange={(next) => change((d) => ({ ...d, style: label.set(d.style, next) }))} />}
    {single && tool.bar.levels && <LevelsButton drawing={first} formatPrice={surface.toolContextFor(first).formatPrice} change={change} />}
    {single && tool.bar.riskBudget && <RiskButton drawing={first} change={change} />}
    {single && <button ref={detailsButton} type="button" className="icon-btn" aria-label="드로잉 설정" title="설정" aria-haspopup="dialog" aria-expanded={cell.editor?.kind === "settings"} onClick={() => { if (cell.editor) keepDrawingEditor(cellId); else surface.openEditor(first.id); }}><SlidersIcon size={16} /></button>}
    <button type="button" className="icon-btn" aria-label={allLocked ? "잠금 풀기" : "잠금"} title={allLocked ? "잠금 풀기" : "잠금"} onClick={() => surface.updateSelected((d) => ({ ...d, locked: !allLocked }))}><Icon path={allLocked ? DRAWING_ICONS.lockAll : DRAWING_ICONS.unlocked} /></button>
    <button type="button" className="icon-btn" aria-label="드로잉 지우기" title="지우기 (Delete)" onClick={() => surface.remove(true)}><Icon path={DRAWING_ICONS.trash} /></button>
    <button type="button" className="icon-btn" aria-label="드로잉 더 보기" title="더 보기" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); useDrawingSession.getState().patchCell(cellId, { popup: { id: first.id, x: r.left, y: r.bottom + 5 } }); }}><MoreIcon /></button>
    <span className="sr-only">{cell.selected.length}개 선택됨</span>
  </Popover>}
    {cell.editor?.kind === "settings" && <DrawingDetails cellId={cellId} editor={cell.editor} anchor={detailsButton} />}
  </div>;
}
