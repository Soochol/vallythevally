import { Popover } from "../../ui/Popover";
import { Menu } from "../menu/Menu";
import { ContextMenuHighlight, useDropMenu } from "../menu/contextMenu";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { useSlidingPlate } from "../overlay/slidingPlate";
import { Kbd } from "../ui/Kbd";
import { Icon, DRAWING_ICONS, KeycapIcon, StarIcon } from "../../ui/icons";
import { type CSSProperties, type PointerEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { surfaceFor } from "../../chart/drawings/DrawingSurface";
import { toolsByGroup, toolOf } from "../../chart/drawings/tools";
import type { Tool } from "../../chart/drawings/toolSpec";
import type { DrawingPrefs } from "../../chart/drawings/prefs";
import { MODES } from "../../chart/drawings/modes";
import { cellDrawing, useDrawingSession } from "../../stores/drawingSession";
import { listGroups } from "../../layout/dock/tree";
import { visibleDock, visibleWindows } from "../../layout/tucked";
import { chartWindows, fittedDock, useLayoutStore, type EditableLayout } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { passVisitorGate } from "../../stores/visitorGate";
import { useActionKeys, useUiStore } from "../../stores/ui";
import { menuIndex } from "../../ui/position";
import { allShortcutsOf, keyTitle, shortcutOf, toolActionId, type ActionKeys } from "../../lib/hotkeys";

export function toolTitle(tool: Tool, keys: ActionKeys, note?: string) {
  const shortcuts = allShortcutsOf(keys, toolActionId(tool.tool));
  return [shortcuts ? `${tool.label} (${shortcuts})` : tool.label, note].filter(Boolean).join(" · ");
}

const GROUP_LABEL = { line: "선", fib: "피보나치·갠", shape: "도형", note: "주석", measure: "측정", pattern: "패턴" };

const RAIL_SELECT_SLOTS = 1;
const RAIL_UTILITY_SLOTS = 3;
const RAIL_END_SLOTS = 2;

export function railSlotCount({ groups, modes, pinned }: { groups: number; modes: number; pinned: number }): number {
  return RAIL_SELECT_SLOTS + groups + modes + RAIL_UTILITY_SLOTS + RAIL_END_SLOTS + pinned;
}

export type ScrollOverflow = "" | "up" | "down" | "up down";

export function scrollOverflow({ scrollTop, clientHeight, scrollHeight }: { scrollTop: number; clientHeight: number; scrollHeight: number }): ScrollOverflow {
  const up = scrollTop > 1;
  const down = scrollTop + clientHeight < scrollHeight - 1;
  if (up && down) return "up down";
  if (up) return "up";
  if (down) return "down";
  return "";
}

interface DrawingRailStyle extends CSSProperties {
  readonly "--rail-slots": number;
  readonly "--pins": number;
}

function useScrollOverflow(scroller: React.RefObject<HTMLElement | null>, pinnedCount: number, shownPins: number): ScrollOverflow {
  const [more, setMore] = useState<ScrollOverflow>("");
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const update = () => {
      const next = scrollOverflow(element);
      setMore((prev) => (prev === next ? prev : next));
    };
    const observer = new ResizeObserver(update);
    observer.observe(element);
    element.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", update);
    };
  }, [scroller]);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const next = scrollOverflow(element);
    setMore((prev) => (prev === next ? prev : next));
  }, [scroller, pinnedCount, shownPins]);
  return more;
}

function usePinnedRoom(run: React.RefObject<HTMLElement | null>, count: number) {
  const [room, setRoom] = useState(Infinity);
  useLayoutEffect(() => {
    const element = run.current;
    if (!element || count === 0) return;
    const fit = () => {
      const first = element.firstElementChild;
      const gap = parseFloat(getComputedStyle(element).rowGap) || 0;
      const slot = first instanceof HTMLElement && first.offsetHeight > 0 ? first.offsetHeight + gap : 0;
      if (slot > 0) setRoom(Math.max(1, Math.floor((element.clientHeight + gap) / slot + 1e-6)));
    };
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    fit();
    return () => observer.disconnect();
  }, [run, count]);
  return Math.min(room, count);
}

function chartShown(layout: EditableLayout, mode: "dock" | "canvas") {
  if (mode === "canvas") return visibleWindows(chartWindows(layout), layout.placement).length > 0;
  const dock = visibleDock(fittedDock(layout), layout.placement.tucked);
  const shown = [...listGroups(dock.root).map((group) => group.active), ...dock.floats.map((float) => float.active)];
  return layout.windows.some((w) => w.kind === "chart" && shown.includes(w.id));
}

export function DrawingToolbar() {
  const mode = useUiStore((s) => s.prefs.placementMode);
  const shown = useLayoutStore((s) => chartShown(s.layout, mode));
  if (!shown) return null;
  return <DrawingRail />;
}

const activeSlot = (rail: HTMLElement): HTMLElement | null => {
  const button = rail.querySelector<HTMLElement>("[data-active-tool][aria-pressed=true]");
  return button?.closest<HTMLElement>(".draw-group") ?? button;
};

type RailMenu = Tool["group"] | "pinned" | "magnet";

interface RailMenuSlot {
  readonly open: boolean;
  setOpen(open: boolean): void;
  readonly follow: { onPointerEnter(e: PointerEvent): void; onPointerLeave(): void };
}

const FOLLOW_MS = 80;

function useRailMenus(): (menu: RailMenu) => RailMenuSlot {
  const [openMenu, setOpenMenu] = useState<RailMenu | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = () => clearTimeout(timer.current);
  useEffect(() => cancel, []);
  return (menu) => ({
    open: openMenu === menu,
    setOpen: (open) => { cancel(); setOpenMenu((now) => (open ? menu : now === menu ? null : now)); },
    follow: {
      onPointerEnter: (e) => {
        cancel();
        if (openMenu === null || openMenu === menu || e.buttons !== 0) return;
        timer.current = setTimeout(() => setOpenMenu((now) => (now === null ? null : menu)), FOLLOW_MS);
      },
      onPointerLeave: cancel,
    },
  });
}

function DrawingRail() {
  const active = useDrawingSession((s) => s.tool);
  const mode = useDrawingSession((s) => s.mode);
  const pinned = useDrawingSession((s) => s.pinnedTool);
  const cellId = useSelectionStore((s) => s.activeCell);
  const treeOpen = useDrawingSession((s) => cellDrawing(s, cellId).objectTreeOpen);
  const prefs = useUiStore((s) => s.prefs.drawing);
  const keys = useActionKeys();
  const pinnedRun = useRef<HTMLDivElement>(null);
  const { box: scrollArea, plate } = useSlidingPlate<HTMLDivElement>("y", activeSlot);
  const railMenu = useRailMenus();
  const pinnedTools = prefs.pinnedTools.flatMap((id) => toolOf(id) ?? []);
  const shownPins = usePinnedRoom(pinnedRun, pinnedTools.length);
  const scrollMore = useScrollOverflow(scrollArea, pinnedTools.length, shownPins);
  const toolGroups = [...toolsByGroup()];
  const railModes = MODES.filter((m) => m.id !== "demo");
  const railStyle: DrawingRailStyle = {
    "--rail-slots": railSlotCount({ groups: toolGroups.length, modes: railModes.length, pinned: pinnedTools.length }),
    "--pins": pinnedTools.length,
  };
  const [lastTools, setLastTools] = useState<Partial<Record<Tool["group"], Tool>>>({});
  useEffect(() => { const tool = active && toolOf(active); if (tool && !useUiStore.getState().prefs.drawing.pinnedTools.includes(tool.tool)) setLastTools((s) => ({ ...s, [tool.group]: tool })); }, [active]);
  const setTool = (tool: Tool) => { useDrawingSession.getState().setTool(cellId, tool.tool); surfaceFor(cellId)?.focus(); };
  const setPrefs = useUiStore.getState().setDrawingPrefs;
  const action = (f: () => void) => { f(); surfaceFor(cellId)?.focus(); };
  const pinnedButton = (tool: Tool, press?: GroupPress) => <button key={tool.tool} className="draw-tool" data-active-tool data-pinned-run={pinned === tool.tool || undefined} aria-label={`${tool.label} 고정 도구`} title={toolTitle(tool, keys, pinned === tool.tool ? "연속" : "고정")} aria-pressed={active === tool.tool} onClick={() => setTool(tool)} onDoubleClick={() => action(() => useDrawingSession.getState().setTool(cellId, tool.tool, true))} {...press}><Icon path={tool.icon} /></button>;
  const folded = pinnedTools.slice(shownPins);
  const onRail = pinnedTools.slice(0, shownPins);
  return <nav data-chart-control aria-label="드로잉 도구" data-icon-tooltips="right" className="drawing-toolbar ui-island phone:hidden" style={railStyle}>
    <div ref={scrollArea} className="draw-rail-scroll" data-more={scrollMore}>
      <span ref={plate} className="draw-rail-plate" aria-hidden="true" />
      <button className="draw-tool" data-active-tool aria-label="선택 도구" title={keyTitle("선택", keys, "select")} aria-pressed={active === null && mode === null} onClick={() => action(() => useDrawingSession.getState().setTool(cellId, null))}><Icon path={DRAWING_ICONS.pointer} /></button>
      <div className="draw-rail-break" />
      {toolGroups.map(([group, tools]) => {
        const unpinned = tools.filter((tool) => !onRail.includes(tool));
        const last = lastTools[group];
        const t = unpinned.find((tool) => tool.tool === active) ?? unpinned.find((tool) => tool === last) ?? unpinned[0] ?? tools[0]!;
        const groupButton = (press?: GroupPress) => <button className="draw-tool" data-active-tool data-pinned-run={pinned === t.tool || undefined} title={toolTitle(t, keys, pinned === t.tool ? "연속" : undefined)} aria-label={t.label} aria-pressed={active === t.tool} onClick={() => setTool(t)} onDoubleClick={() => action(() => useDrawingSession.getState().setTool(cellId, t.tool, true))} {...press}><Icon path={t.icon} /></button>;
        return tools.length > 1
          ? <ToolGroup key={group} menu={railMenu(group)} label={`${GROUP_LABEL[group]} 도구`} active={active} tools={tools} keys={keys} onChoose={setTool}>{groupButton}</ToolGroup>
          : <div className="draw-group" key={group}>{groupButton()}</div>;
      })}
      <div ref={pinnedRun} className="draw-pinned">
        {pinnedTools.length > 0 && pinnedTools.slice(0, shownPins - 1).map((tool) => pinnedButton(tool))}
        {pinnedTools.length > 0 && (folded.length > 0
          ? <ToolGroup menu={railMenu("pinned")} label="고정 도구" active={active} tools={folded} keys={keys} onChoose={setTool} pinnable={false}>{(press) => pinnedButton(pinnedTools[shownPins - 1]!, press)}</ToolGroup>
          : pinnedButton(pinnedTools[shownPins - 1]!))}
      </div>
      <div className="draw-rail-break" />
      {railModes.map((m) => <button key={m.id} className="draw-tool" data-active-tool aria-label={m.label} title={keyTitle(m.label, keys, `mode:${m.id}`)} aria-pressed={mode === m.id} onClick={() => { if (passVisitorGate("drawing")) action(() => useDrawingSession.setState({ tool: null, mode: mode === m.id ? null : m.id })); }}><Icon path={m.icon} /></button>)}
      <MagnetButton menu={railMenu("magnet")} action={action} keys={keys} />
      <button className="draw-tool" aria-label="연속 그리기" title={keyTitle("연속 그리기", keys, "keepDrawing")} aria-pressed={prefs.keepDrawing} onClick={() => action(() => setPrefs({ keepDrawing: !prefs.keepDrawing }))}><Icon path={DRAWING_ICONS.keepDrawing} /></button>
      <button type="button" className="draw-tool" aria-label="드로잉 목록" title={prefs.lockAll || prefs.hideAll ? `드로잉 목록 · 모두 ${prefs.hideAll ? "숨김" : "잠금"}` : "드로잉 목록"} aria-pressed={treeOpen} data-notice={prefs.lockAll || prefs.hideAll || undefined} onClick={() => action(() => useDrawingSession.getState().patchCell(cellId, { objectTreeOpen: !treeOpen, hoveredId: null }))}><Icon path={DRAWING_ICONS.list} /></button>
    </div>
    <div className="draw-toolbar-end">
      <button className="draw-tool" aria-label="단축키" title="단축키 (?)" onClick={() => useSelectionStore.getState().openHotkeySheet()}><KeycapIcon /></button>
    </div>
  </nav>;
}

const LONG_PRESS_MS = 300;

const pointerClick = (e: React.MouseEvent) => e.detail > 0;

interface GroupPress {
  "aria-haspopup": "menu";
  "aria-expanded": boolean;
  onContextMenu(e: React.MouseEvent): void;
  onPointerDown(e: PointerEvent): void;
  onPointerUp(): void;
  onPointerCancel(): void;
  onPointerLeave(): void;
  onKeyDown(e: React.KeyboardEvent): void;
  onClickCapture(e: React.MouseEvent): void;
}

function ToolGroup({ menu: { open, setOpen, follow }, label, active, tools, keys, onChoose, pinnable = true, children }: { menu: RailMenuSlot; label: string; active: Tool["tool"] | null; tools: readonly Tool[]; keys: ActionKeys; onChoose(tool: Tool): void; pinnable?: boolean; children(press: GroupPress): ReactNode }) {
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pinned = useUiStore((s) => s.prefs.drawing.pinnedTools);
  const drop = useDropMenu();
  const typed = useRef({ text: "", at: 0 });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);
  const clear = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  useEffect(() => clear, []);
  const besideRail = () => {
    const own = wrapper.current?.getBoundingClientRect();
    const rail = wrapper.current?.closest("nav")?.getBoundingClientRect();
    return own && rail ? { left: rail.left, right: rail.right, top: own.top, bottom: own.bottom } : own;
  };
  const pressesAnotherRailButton = (target: Node) => {
    const button = target instanceof Element ? target.closest("button") : null;
    if (!button || !wrapper.current?.closest("nav")?.contains(button)) return false;
    return !wrapper.current.contains(button) || button.getAttribute("aria-pressed") === "false";
  };
  const press: GroupPress = {
    "aria-haspopup": "menu", "aria-expanded": open,
    onContextMenu: (e) => { e.preventDefault(); clear(); held.current = false; setOpen(true); },
    onPointerDown: (e) => { if (e.button !== 0) return; held.current = false; clear(); timer.current = setTimeout(() => { held.current = true; setOpen(true); }, LONG_PRESS_MS); },
    onPointerUp: clear, onPointerCancel: clear, onPointerLeave: clear,
    onKeyDown: (e) => { if (e.key === "ArrowRight" && !e.nativeEvent.isComposing) { e.preventDefault(); setOpen(true); } },
    onClickCapture: (e) => { const swallow = held.current && pointerClick(e); held.current = false; const reopen = e.detail === 1 && e.currentTarget.getAttribute("aria-pressed") === "true"; if (!swallow && !reopen) return; e.preventDefault(); e.stopPropagation(); if (!swallow) setOpen(true); },
  };
  return <div className="draw-group" data-tools="" data-open={open || undefined} ref={wrapper} {...follow}>{children(press)}<div className="draw-group-toggle"><button ref={trigger} type="button" aria-label={`${label} 펼치기`} title={label} aria-haspopup="menu" aria-expanded={open} className="draw-group-dot" onClick={() => setOpen(!open)} />
    {open && <Popover data-chart-control data-context-menu={drop ? "" : undefined} anchor={trigger} anchorRect={besideRail} releasesClick={pressesAnotherRailButton} follow placement="right" role="menu" aria-label={label} className="draw-tool-menu" onClose={() => setOpen(false)} onKeyDown={(e) => {
      e.stopPropagation();
      if (e.nativeEvent.isComposing) return;
      if (e.key === "Tab") { setOpen(false); return; }
      const letters = e.key.length === 1 && !e.ctrlKey && !e.metaKey && e.key !== " ";
      if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key) && !letters) return;
      e.preventDefault();
      const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(".draw-tool-choice")];
      const index = rows.findIndex((row) => row.contains(document.activeElement));
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        rows[index]?.querySelector<HTMLButtonElement>(e.key === "ArrowRight" ? "[role=menuitemcheckbox]" : "[role=menuitem]")?.focus();
        return;
      }
      if (letters) { const now = Date.now(); typed.current = { text: now - typed.current.at < 600 ? typed.current.text + e.key : e.key, at: now }; }
      rows[menuIndex(tools.map((tool) => tool.label), index, e.key, letters ? typed.current.text : "")]?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
    }}>
      <PopoverFrame>
        {drop && <ContextMenuHighlight />}
        <div className="draw-tool-list" role="none">{tools.map((tool) => <div className="draw-tool-choice" data-row-rest={tool.tool === active || undefined} key={tool.tool}>
          <button type="button" role="menuitem" onClick={() => { onChoose(tool); setOpen(false); }}><Icon path={tool.icon} size={18} /><span>{tool.label}</span>{shortcutOf(keys, toolActionId(tool.tool)) && <Kbd aria-hidden="true">{shortcutOf(keys, toolActionId(tool.tool))}</Kbd>}</button>
          {pinnable && <button type="button" role="menuitemcheckbox" aria-label={`${tool.label} 막대에 고정`} aria-checked={pinned.includes(tool.tool)} title="막대에 고정" onClick={() => {
            const next = pinned.includes(tool.tool) ? pinned.filter((id) => id !== tool.tool) : [...pinned, tool.tool];
            useUiStore.getState().setDrawingPrefs({ pinnedTools: next });
          }}><StarIcon size={12} /></button>}
        </div>)}</div>
      </PopoverFrame>
    </Popover>}
  </div></div>;
}

const MAGNET_LABEL = { weak: "약", strong: "강" } as const;

export function nextMagnet({ magnet, magnetStrength }: Pick<DrawingPrefs, "magnet" | "magnetStrength">): Pick<DrawingPrefs, "magnet" | "magnetStrength"> {
  if (!magnet) return { magnet: true, magnetStrength: "weak" };
  return magnetStrength === "weak" ? { magnet: true, magnetStrength: "strong" } : { magnet: false, magnetStrength: "weak" };
}

function MagnetButton({ menu: { open, setOpen, follow }, action, keys }: { menu: RailMenuSlot; action(f: () => void): void; keys: ActionKeys }) {
  const prefs = useUiStore((s) => s.prefs.drawing);
  const root = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef(false);
  const clear = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  useEffect(() => clear, []);
  return <div className="draw-group" data-tools="" data-open={open || undefined} ref={root} {...follow}>
    <button className="draw-tool" data-strength={prefs.magnet ? prefs.magnetStrength : undefined} aria-label="자석" title={`${keyTitle(`자석 ${prefs.magnet ? MAGNET_LABEL[prefs.magnetStrength] : "끔"}`, keys, "magnet")}, ${keyTitle("세기 바꾸기", keys, "magnetStrength")}`} aria-pressed={prefs.magnet} aria-haspopup="menu" aria-expanded={open}
      onContextMenu={(e) => { e.preventDefault(); held.current = true; setOpen(true); }}
      onPointerDown={(e) => { if (e.button !== 0) return; held.current = false; timer.current = setTimeout(() => { held.current = true; setOpen(true); }, 500); }}
      onPointerUp={clear} onPointerCancel={clear} onPointerLeave={clear}
      onClick={(e) => { const swallow = held.current && pointerClick(e); held.current = false; if (!swallow) action(() => useUiStore.getState().setDrawingPrefs(nextMagnet(prefs))); }}>
      <Icon path={DRAWING_ICONS.magnet} />
    </button>
    <div className="draw-group-toggle">
      <button type="button" className="draw-group-dot" aria-label="자석 세기 펼치기" title="자석 세기 선택" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} />
    </div>
    {open && <Menu label="자석 세기" contextHead={null} root={root} placement="right" onClose={() => setOpen(false)} items={[
      { kind: "radio", label: "약", glyph: "magnetWeak", shortcut: "16px", checked: prefs.magnet && prefs.magnetStrength === "weak", onSelect: () => useUiStore.getState().setDrawingPrefs({ magnet: true, magnetStrength: "weak" }) },
      { kind: "radio", label: "강", glyph: "magnetStrong", shortcut: "항상", checked: prefs.magnet && prefs.magnetStrength === "strong", onSelect: () => useUiStore.getState().setDrawingPrefs({ magnet: true, magnetStrength: "strong" }) },
      { kind: "separator" },
      { kind: "radio", label: "자석 끄기", glyph: "close", checked: !prefs.magnet, onSelect: () => useUiStore.getState().setDrawingPrefs({ magnet: false }) },
    ]} />}
  </div>;
}
