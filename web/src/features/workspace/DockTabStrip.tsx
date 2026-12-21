import { type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject, useLayoutEffect, useRef, useState } from "react";
import type { WindowId } from "../../layout/kinds";
import { useCell, useLayoutStore, useWindowName, type WindowState } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { applySymbolDrop, canDropDraggedSymbol, isSymbolDropKind, readDraggedSymbol, useSymbolDragStore } from "../../stores/symbolDrag";
import { ChevronIcon, CloseIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import type { StripLanding } from "./dockInteraction";
import { focusWithoutActivation, revealTab } from "./focus";
import { LinkDot } from "./LinkDot";
import { closeWindow } from "./manage";
import { windowTabLabel } from "./tabLabel";
import { useCloseAvailability, WindowBodyBadges, WindowNameBadges } from "./windowHead";
import type { WindowHeadHost } from "./windowKindViews";

export const tabId = (window: WindowId) => `window-tab-${window}`;

export type StripOverflow = { overflowing: boolean; hiddenBefore: boolean; hiddenAfter: boolean };
const NO_OVERFLOW: StripOverflow = { overflowing: false, hiddenBefore: false, hiddenAfter: false };

const TAB_KEYS: Record<string, (index: number, count: number) => number> = {
  ArrowLeft: (index, count) => (index + count - 1) % count,
  ArrowRight: (index, count) => (index + 1) % count,
  Home: () => 0,
  End: (_index, count) => count - 1,
};

function ChartTabLabel({ window }: { window: WindowState }) {
  const cell = useCell(window.id);
  const name = useWindowName(window);
  const [seen, setSeen] = useState(cell.symbol);
  const [flash, setFlash] = useState(0);
  if (seen !== cell.symbol) {
    setSeen(cell.symbol);
    setFlash((n) => n + 1);
  }
  return (
    <>
      <span className="dock-tab-name">{name}</span>
      {flash > 0 && <span key={flash} className="dock-tab-flash" aria-hidden="true" onAnimationEnd={() => setFlash(0)} />}
    </>
  );
}

function OtherTabLabel({ window, host }: { window: WindowState; host: WindowHeadHost }) {
  const name = useWindowName(window);
  return <><span className="dock-tab-name">{name}</span><WindowNameBadges window={window} host={host} /></>;
}

function TabLabel({ window, host }: { window: WindowState; host: WindowHeadHost }) {
  return window.kind === "chart" ? <ChartTabLabel window={window} /> : <OtherTabLabel window={window} host={host} />;
}

function CloseTab({ window, selected, onClosed }: { window: WindowState; selected: boolean; onClosed(): void }) {
  const name = useWindowName(window);
  const closing = useCloseAvailability(window);
  return (
    <button type="button" className="dock-tab-close" aria-label={`${name} 닫기`} title={closing.reason ?? undefined} disabled={!closing.canClose} tabIndex={selected ? 0 : -1}
      onClick={() => { if (closeWindow(window.id, name)) onClosed(); }}>
      <CloseIcon size={12} />
    </button>
  );
}

export function useStripOverflow(scroller: RefObject<HTMLDivElement | null>, tabs: string): StripOverflow {
  const [overflow, setOverflow] = useState(NO_OVERFLOW);
  useLayoutEffect(() => {
    const strip = scroller.current;
    if (!strip) return;
    const measure = () => {
      const next: StripOverflow = { overflowing: strip.scrollWidth > strip.clientWidth, hiddenBefore: strip.scrollLeft > 1, hiddenAfter: strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1 };
      setOverflow((now) => (now.overflowing === next.overflowing && now.hiddenBefore === next.hiddenBefore && now.hiddenAfter === next.hiddenAfter ? now : next));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    Array.from(strip.children).forEach((tab) => observer.observe(tab));
    const turnWheel = (event: WheelEvent) => {
      if (strip.scrollWidth <= strip.clientWidth || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      event.preventDefault();
      strip.scrollLeft += event.deltaY;
    };
    strip.addEventListener("scroll", measure, { passive: true });
    strip.addEventListener("wheel", turnWheel, { passive: false });
    measure();
    return () => {
      observer.disconnect();
      strip.removeEventListener("scroll", measure);
      strip.removeEventListener("wheel", turnWheel);
    };
  }, [scroller, tabs]);
  return overflow;
}

export function TabListMenu({ tabs, active, onSelect }: { tabs: readonly WindowId[]; active: WindowId; onSelect(tab: WindowId): void }) {
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const items: MenuItem[] = open
    ? tabs.map((tab) => ({
        kind: "radio",
        label: windowTabLabel(useLayoutStore.getState().layout.windows, tab),
        checked: tab === active,
        onSelect: () => onSelect(tab),
      }))
    : [];
  return (
    <div ref={root} className="contents">
      <button type="button" className="dock-tab-list" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((now) => !now)}>탭 {tabs.length}개<ChevronIcon /></button>
      {open && <Menu label="탭 목록" root={root} items={items} onClose={() => setOpen(false)} />}
    </div>
  );
}

type DockTabStripProps = {
  tabs: readonly WindowId[];
  active: WindowId;
  windows: readonly (WindowState | null)[];
  panelId: string;
  stripLabel: string;
  headHost: WindowHeadHost;
  stripRef: RefObject<HTMLDivElement | null>;
  stripOverflow: StripOverflow;
  sorting: StripLanding | null;
  grabbed: WindowId | null;
  onSelect(tab: WindowId): void;
  onKeyTab(event: KeyboardEvent<HTMLButtonElement>, tab: WindowId): boolean;
  onPressTab(event: PointerEvent<HTMLButtonElement>, tab: WindowId): void;
  onContextTab?: (event: MouseEvent<HTMLButtonElement>, tab: WindowId) => void;
  onTabClosed(): void;
};

export function DockTabStrip({ tabs, active, windows, panelId, stripLabel, headHost, stripRef, stripOverflow, sorting, grabbed, onSelect, onKeyTab, onPressTab, onContextTab, onTabClosed }: DockTabStripProps) {
  const activeCell = useSelectionStore((s) => s.activeCell);
  const dragPayload = useSymbolDragStore((s) => s.payload);
  const dragTarget = useSymbolDragStore((s) => s.target);
  const sortingNow = useRef(false);
  sortingNow.current = sorting !== null;
  useLayoutEffect(() => {
    if (sortingNow.current) return;
    const selected = stripRef.current?.querySelector<HTMLElement>('[role=tab][aria-selected=true]');
    if (selected) revealTab(selected);
  }, [active, tabs.length, stripOverflow.overflowing, stripRef]);

  const move = (event: KeyboardEvent<HTMLButtonElement>, from: WindowId) => {
    if (onKeyTab(event, from)) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const step = TAB_KEYS[event.key];
    if (!step) return;
    event.preventDefault();
    const to = tabs[step(tabs.indexOf(from), tabs.length)]!;
    onSelect(to);
    focusWithoutActivation(document.getElementById(tabId(to)));
  };

  return (
    <div className="dock-tab-viewport" data-hidden-before={stripOverflow.hiddenBefore ? "" : undefined} data-hidden-after={stripOverflow.hiddenAfter ? "" : undefined}>
      <div ref={stripRef} role="tablist" aria-label={stripLabel} className="dock-tab-scroll" data-tab-scroll="" data-sorting={sorting ? "" : undefined}>
        {sorting && <span aria-hidden="true" data-tab-slot="" className="dock-tab-slot" style={{ width: sorting.drop.slot.width, transform: `translateX(${sorting.drop.slot.left}px)` }} />}
        {tabs.map((tab, tabIndex) => {
          const window = windows[tabIndex] ?? null;
          if (!window) return null;
          const selected = tab === active;
          const canDropTab = isSymbolDropKind(window.kind);
          const lifted = sorting !== null && sorting.own && sorting.window === tab;
          const offset = sorting && (lifted ? sorting.drop.lift : sorting.drop.shifts.get(tab));
          const tabDropActive = dragPayload !== null && dragPayload.sourceWindow !== tab && dragTarget?.surface === "tab" && dragTarget.windowId === tab;
          return (
            <span key={tab} className="dock-tab-group" data-tab-window={tab} data-lifted={lifted ? "" : undefined} style={offset === null || offset === undefined ? undefined : { transform: `translateX(${offset}px)` }} data-selected={selected ? "" : undefined} data-active-cell={tab === activeCell ? "" : undefined} data-grabbed={tab === grabbed ? "" : undefined}
              data-symbol-drop-target={tabDropActive ? "" : undefined}
              onDragOver={canDropTab ? (event) => {
                if (!canDropDraggedSymbol(event.dataTransfer, tab)) return;
                event.preventDefault();
                event.stopPropagation();
                event.dataTransfer.dropEffect = "copy";
                useSymbolDragStore.getState().setTarget({ windowId: tab, kind: window.kind, surface: "tab" });
              } : undefined}
              onDragLeave={canDropTab ? (event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  const current = useSymbolDragStore.getState().target;
                  if (current?.windowId === tab && current.surface === "tab") useSymbolDragStore.getState().setTarget(null);
                }
              } : undefined}
              onDrop={canDropTab ? (event) => {
                const payload = readDraggedSymbol(event.dataTransfer);
                if (!payload || payload.sourceWindow === tab) return;
                event.preventDefault();
                event.stopPropagation();
                applySymbolDrop(tab, window.kind, payload, "tab");
              } : undefined}>
              <button id={tabId(tab)} type="button" role="tab" data-window-id={tab} data-active-cell={tab === activeCell ? "" : undefined}
                aria-selected={selected} aria-controls={selected ? panelId : undefined} tabIndex={selected ? 0 : -1}
                className="dock-tab" onClick={() => onSelect(tab)} onKeyDown={(event) => move(event, tab)}
                onPointerDown={(event) => onPressTab(event, tab)} onContextMenu={onContextTab ? (event) => onContextTab(event, tab) : undefined} onDragStart={(event) => event.preventDefault()}>
                <TabLabel window={window} host={headHost} />
              </button>
              <LinkDot window={window} selected={selected} />
              {selected && <WindowBodyBadges window={window} host={headHost} />}
              <CloseTab window={window} selected={selected} onClosed={onTabClosed} />
            </span>
          );
        })}
        {sorting && !sorting.own && <span aria-hidden="true" data-tab-tail="" className="dock-tab-tail" style={{ width: sorting.width }} />}
      </div>
    </div>
  );
}
