import { type CSSProperties, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { GroupNode } from "../../layout/dock/tree";
import { dockScrollContentHeight } from "../../layout/kinds";
import type { Rect } from "../../layout/placement";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { applySymbolDrop, canDropDraggedSymbol, isSymbolDropKind, readDraggedSymbol, useSymbolDragStore } from "../../stores/symbolDrag";
import { CollapseIcon } from "../../ui/icons";
import { AddWindowMenu } from "./AddWindowMenu";
import type { DockInteraction } from "./dockInteraction";
import { DockTabStrip, tabId, TabListMenu, useStripOverflow, type StripInteraction } from "./DockTabStrip";
import { SymbolDropOverlay } from "./SymbolDragOverlay";
import { WindowHeadLine } from "./WindowHeadLine";
import { WINDOW_KIND_VIEWS } from "./windowKindViews";

export { tabId };

const panelId = (group: string) => `window-panel-${group}`;

export function DockGroup({ group, rect, number, interaction, maximized, onToggleMaximize }: { group: GroupNode; rect: Rect; number: number; interaction: StripInteraction & Pick<DockInteraction, "pressGroupHead">; maximized: boolean; onToggleMaximize(): void }) {
  const groupWindows = useLayoutStore(
    useShallow((s) => group.tabs.map((tab) => s.layout.windows.find((w) => w.id === tab) ?? null)),
  );
  const activeCell = useSelectionStore((s) => s.activeCell);
  const dragPayload = useSymbolDragStore((s) => s.payload);
  const dragTarget = useSymbolDragStore((s) => s.target);
  const shown = groupWindows.find((w) => w !== null && w.id === group.active) ?? null;
  const [adding, setAdding] = useState(false);
  const strip = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const stripOverflow = useStripOverflow(strip, group.tabs.join(" "));
  const shownId = shown?.id ?? null;
  const shownKind = shown?.kind ?? null;
  useLayoutEffect(() => {
    if (panelRef.current) panelRef.current.scrollTop = 0;
  }, [shownId]);
  const pressHead = useEffectEvent((event: PointerEvent) => {
    if (shownId !== null) interaction.pressGroupHead(event, shownId);
  });
  useEffect(() => {
    const head = headRef.current;
    if (!head) return;
    head.addEventListener("pointerdown", pressHead, true);
    return () => head.removeEventListener("pointerdown", pressHead, true);
  }, [shownId]);
  useEffect(() => {
    const el = panelRef.current;
    if (!el || shownId === null || shownKind === null || !isSymbolDropKind(shownKind)) return;
    const acceptDrag = (event: DragEvent) => {
      if (!canDropDraggedSymbol(event.dataTransfer, shownId)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      useSymbolDragStore.getState().setTarget({ windowId: shownId, kind: shownKind, surface: "panel" });
    };
    const onDragLeave = (event: DragEvent) => {
      if (!el.contains(event.relatedTarget as Node | null)) {
        const current = useSymbolDragStore.getState().target;
        if (current?.windowId === shownId && current.surface === "panel") useSymbolDragStore.getState().setTarget(null);
      }
    };
    const onDrop = (event: DragEvent) => {
      const payload = readDraggedSymbol(event.dataTransfer);
      if (!payload || payload.sourceWindow === shownId) return;
      event.preventDefault();
      applySymbolDrop(shownId, shownKind, payload, "panel");
    };
    el.addEventListener("dragenter", acceptDrag);
    el.addEventListener("dragover", acceptDrag);
    el.addEventListener("dragleave", onDragLeave);
    el.addEventListener("drop", onDrop);
    return () => {
      el.removeEventListener("dragenter", acceptDrag);
      el.removeEventListener("dragover", acceptDrag);
      el.removeEventListener("dragleave", onDragLeave);
      el.removeEventListener("drop", onDrop);
    };
  }, [shownId, shownKind]);
  if (!shown) return null;
  const { overflow } = WINDOW_KIND_VIEWS[shown.kind].content;
  const scrollMinHeight = dockScrollContentHeight(shown.kind);
  const scrolls = scrollMinHeight !== null;
  const select = interaction.selectTab;
  const panelDropActive = dragPayload !== null && dragPayload.sourceWindow !== shown.id && dragTarget?.surface === "panel" && dragTarget.windowId === shown.id;
  const single = group.tabs.length === 1;
  const tabStrip = (
    <DockTabStrip
      host={{ kind: "group", id: group.id }}
      tabs={group.tabs}
      active={group.active}
      windows={groupWindows}
      panelId={panelId(group.id)}
      stripLabel={`창 묶음 ${number}`}
      stripRef={strip}
      stripOverflow={stripOverflow}
      interaction={interaction}
    />
  );
  const addMenu = <AddWindowMenu targetGroup={group.id} open={adding} onOpenChange={setAdding} />;
  const tabList = stripOverflow.overflowing && <TabListMenu tabs={group.tabs} active={group.active} onSelect={select} />;
  const restore = maximized && <button type="button" className="dock-restore" aria-label="원래 크기로" title="원래 크기로" onClick={onToggleMaximize}><CollapseIcon size={14} /></button>;
  return (
    <div data-dock-group={group.id} data-dock-window={shown.id} data-kind={shown.kind} data-active-cell={shown.id === activeCell ? "" : undefined} data-symbol-drop-active={panelDropActive ? "" : undefined} className="dock-group"
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}>
      <div ref={headRef} className="dock-tabs" data-tab-count={single ? "one" : "many"} onDoubleClick={(event) => { if (!(event.target instanceof Element) || !event.target.closest("button, .link-dot, [popover]")) onToggleMaximize(); }}>
        {!single && (
          <div className="tabbed-tab-line">
            {tabStrip}
            {addMenu}
            <span className="dock-tab-actions">{tabList}{restore}</span>
          </div>
        )}
        <WindowHeadLine window={shown} host="dock" tabStrip={single && <span className="tabbed-single-tab">{tabStrip}{addMenu}</span>}>{single && restore}</WindowHeadLine>
      </div>
      <div
        ref={panelRef}
        id={panelId(group.id)}
        role="tabpanel"
        aria-labelledby={tabId(shown.id)}
        data-window-id={shown.id}
        data-scroll-y={scrolls ? "" : undefined}
        style={scrolls ? ({ "--dock-content-min-h": `${scrollMinHeight}px` } as CSSProperties) : undefined}
        className={overflow === "auto" ? "dock-panel overflow-auto" : scrolls ? "dock-panel" : "dock-panel overflow-hidden"}
      />
      {panelDropActive && dragPayload && <SymbolDropOverlay kind={shown.kind} payload={dragPayload} />}
    </div>
  );
}
