import { type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { isUndoKey, undoChartSettings } from "../../chart/settingsHistory";
import type { WindowId } from "../../layout/kinds";
import { isTypingTarget } from "../../lib/typingTarget";
import { useCell } from "../../stores/layout";
import { type IndicatorWindowTab, runLatestToastUndo, useSelectionStore } from "../../stores/selection";
import { CloseIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { belowTopbar, OVERLAY_GAP } from "../../ui/position";
import { isInLayerOpenedFrom } from "../../ui/topLayer";
import { ChartSettingsSections } from "../chart-settings/ChartSettingsDialog";
import { moveChatWindowRect } from "../community/chatWindowGeometry";
import { besideWindowPoint } from "../overlay/SettingsDrop";
import { IndicatorFinder } from "./IndicatorFinder";
import { CHART_POP_TRIGGERS, cellSelector } from "./open";

const TABS: readonly { id: IndicatorWindowTab; label: string }[] = [
  { id: "indicators", label: "지표" },
  { id: "settings", label: "차트 설정" },
];

const viewport = () => ({ left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight });

function openerOf(cellId: WindowId): HTMLElement | null {
  const id = CSS.escape(cellId);
  const toggle = [...document.querySelectorAll<HTMLElement>(`[data-chart-panel-toggle="${id}"]`)].find((button) => button.closest("[popover]") === null);
  return toggle
    ?? document.querySelector<HTMLElement>(`[data-chart-panel-more="${id}"]`)
    ?? document.querySelector<HTMLElement>(cellSelector(cellId));
}

const opensAnother = (target: Node, cellId: WindowId): boolean =>
  target instanceof Element && target.closest(`${CHART_POP_TRIGGERS}, [data-indicator-command], [data-indicator-fold], [data-chart-panel-toggle]:not([data-chart-panel-toggle="${CSS.escape(cellId)}"])`) !== null;

function useWindowPlace(cellId: WindowId) {
  const panel = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ x: number; y: number } | null>(null);
  const stop = useRef<(() => void) | null>(null);

  const moveFrom = (rect: DOMRect, dx: number, dy: number) => {
    const next = moveChatWindowRect({ x: rect.left, y: rect.top, width: rect.width, height: rect.height }, dx, dy, viewport());
    setPlace({ x: next.x, y: next.y });
  };

  const moved = place !== null;
  useEffect(() => {
    if (!moved) return;
    const keepInside = () => {
      const rect = panel.current?.getBoundingClientRect();
      if (rect) moveFrom(rect, 0, 0);
    };
    window.addEventListener("resize", keepInside);
    return () => window.removeEventListener("resize", keepInside);
  }, [moved]);
  useEffect(() => () => stop.current?.(), []);
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return;
    const opener = openerOf(cellId);
    const point = opener && besideWindowPoint(opener, { width: node.offsetWidth, height: node.offsetHeight });
    setPlace(point && { x: point.left, y: point.top });
  }, [cellId]);

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    event.stopPropagation();
    const rect = panel.current?.getBoundingClientRect();
    if (!rect || event.button !== 0 || (event.target instanceof Element && event.target.closest("button, input") !== null)) return;
    event.preventDefault();
    const { clientX, clientY } = event;
    const listening = new AbortController();
    const { signal } = listening;
    stop.current?.();
    stop.current = () => listening.abort();
    window.addEventListener("pointermove", (move) => moveFrom(rect, move.clientX - clientX, move.clientY - clientY), { signal });
    window.addEventListener("pointerup", () => listening.abort(), { signal });
    window.addEventListener("pointercancel", () => listening.abort(), { signal });
  };

  const maxHeight = `calc(100dvh - ${belowTopbar() + OVERLAY_GAP}px)`;
  const style: CSSProperties = place === null ? { maxHeight } : { maxHeight, left: place.x, top: place.y, right: "auto", bottom: "auto", margin: 0 };
  return { panel, style, onPointerDown };
}

export function IndicatorWindow({ cellId }: { cellId: WindowId }) {
  const state = useSelectionStore((s) => s.indicatorWindow);
  const cell = useCell(cellId);
  const id = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const [openedFrom] = useState(() => document.activeElement);
  const tab = state?.tab ?? "indicators";
  const drag = useWindowPlace(cellId);
  const focusNonce = state?.focusNonce ?? 0;
  const tabDomId = (item: IndicatorWindowTab) => `${id}-${item}`;

  useEffect(() => {
    if (tab === "indicators") searchInput.current?.focus({ preventScroll: true });
    else document.getElementById(tabDomId(tab))?.focus({ preventScroll: true });
  }, [focusNonce]);

  if (!state) return null;

  const addedCount = cell.chartSettings.indicators.length + cell.chartSettings.compare.length;
  const close = () => {
    useSelectionStore.getState().closeIndicatorWindow();
    const back = openedFrom instanceof HTMLElement && openedFrom !== document.body && openedFrom.isConnected ? openedFrom : openerOf(cellId);
    back?.focus({ preventScroll: true });
  };

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next: IndicatorWindowTab = tab === "indicators" ? "settings" : "indicators";
    useSelectionStore.getState().showIndicatorWindow(next);
    document.getElementById(tabDomId(next))?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const command = isUndoKey(event.nativeEvent);
    if (!command) return;
    if (isTypingTarget(event.target)) {
      const emptySearch = command !== "redo" && event.target === searchInput.current && searchInput.current?.value === "";
      if (emptySearch && runLatestToastUndo()) event.preventDefault();
      return;
    }
    event.preventDefault();
    undoChartSettings({ kind: "open" }, command === "redo");
  };

  return (
    <Popover
      panelRef={drag.panel}
      solid
      blockChartKeys={false}
      focus={false}
      restoreFocus={false}
      consumeOutside
      isInside={(target) => drag.panel.current !== null && isInLayerOpenedFrom(drag.panel.current, target)}
      releasesClick={(target) => opensAnother(target, cellId)}
      onClose={close}
      role="dialog"
      aria-label="지표와 차트 설정"
      data-indicator-window={cellId}
      data-drop=""
      data-chart-control=""
      className="ind-win phone:hidden"
      style={drag.style}
      onKeyDown={onKeyDown}
    >
      <header className="ind-win-head" onPointerDown={drag.onPointerDown} onDoubleClick={(event) => event.stopPropagation()}>
        <div className="ind-win-tabs" role="tablist" aria-label="지표와 차트 설정" onKeyDown={onTabKeyDown}>
          {TABS.map((item) => (
            <button
              key={item.id}
              id={tabDomId(item.id)}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              tabIndex={tab === item.id ? 0 : -1}
              className="ind-win-tab"
              onClick={() => useSelectionStore.getState().showIndicatorWindow(item.id)}
            >
              <span className="tabular-nums">{item.id === "indicators" && addedCount > 0 ? `${item.label} ${addedCount}` : item.label}</span>
            </button>
          ))}
        </div>
        <button type="button" className="icon-btn" aria-label="닫기" title="닫기 (Esc)" onClick={close}><CloseIcon size={14} /></button>
      </header>
      {tab === "indicators"
        ? <IndicatorFinder cellId={cellId} section={state.section} inputRef={searchInput} />
        : <ChartSettingsSections cellId={cellId} />}
    </Popover>
  );
}
