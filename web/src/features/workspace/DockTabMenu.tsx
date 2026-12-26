import { type RefObject, useRef } from "react";
import { LAST_DOCKED_NOTICE } from "../../layout/dock/floats";
import { groupOfWindow } from "../../layout/dock/tree";
import { duplicateRefusal } from "../../layout/duplicate";
import type { DockPlacement } from "../../layout/placement";
import { closeAvailability, useLayoutStore, windowName } from "../../stores/layout";
import { Menu, type MenuItem } from "../menu/Menu";
import { closeWindow, duplicateReason } from "./manage";
import { focusTab, type DockInteraction } from "./dockInteraction";
import { focusWithoutActivation } from "./focus";

export function DockTabMenu({ interaction, dock, root, maximized, onToggleMaximize }: { interaction: Pick<DockInteraction, "menu" | "setMenu" | "canDetach" | "detach" | "duplicate">; dock: DockPlacement; root: RefObject<HTMLElement | null>; maximized: string | null; onToggleMaximize(group: string): void }) {
  const acted = useRef(false);
  const menu = interaction.menu;
  const layout = useLayoutStore((s) => s.layout);
  if (!menu) return null;
  const window = layout.windows.find((window) => window.id === menu.window);
  const source = groupOfWindow(dock.root, menu.window);
  if (!window || !source) return null;
  const name = windowName(layout.windows, window);
  const detachable = interaction.canDetach(window.id);
  const refusal = duplicateRefusal(layout.windows, window);
  const closing = closeAvailability(layout, window);
  const items: MenuItem[] = [
    { kind: "action", label: maximized === source.id ? "원래 크기로" : "크게 보기", glyph: "maximize", shortcut: maximized === source.id ? "Esc" : "더블클릭", onSelect: () => { acted.current = true; onToggleMaximize(source.id); focusTab(window.id); } },
    { kind: "action", label: "띄우기", glyph: "detach", disabled: !detachable, disabledReason: detachable ? undefined : LAST_DOCKED_NOTICE, onSelect: () => { acted.current = true; interaction.detach(window.id); } },
    { kind: "action", label: "복제", glyph: "duplicate", disabled: refusal !== null, disabledReason: refusal ? duplicateReason(refusal) : undefined, onSelect: () => { acted.current = true; interaction.duplicate(window.id); } },
    { kind: "separator" },
    { kind: "action", label: "닫기", glyph: "close", danger: true, disabled: !closing.canClose, disabledReason: closing.reason ?? undefined, onSelect: () => {
      acted.current = true;
      closeWindow(window.id, name);
      const next = groupOfWindow(useLayoutStore.getState().layout.placement.dock?.root ?? dock.root, source.tabs.find((id) => id !== window.id) ?? window.id);
      if (next) focusTab(next.active);
      else requestAnimationFrame(() => focusWithoutActivation(document.querySelector<HTMLElement>('[role=tab][aria-selected=true]')));
    } },
  ];
  return <Menu label="창 배치" contextHead={{ title: name }} root={root} items={items} style={{ left: menu.x, top: menu.y }} onClose={() => {
    interaction.setMenu(null);
    if (!acted.current) focusTab(window.id);
  }} />;
}
