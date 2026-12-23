import { WINDOW_KINDS } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import type { TabGrab } from "./dockInteraction";

const POINTER_GAP = 12;

export function DockTabGhost({ grab }: { grab: TabGrab }) {
  const kind = useLayoutStore((s) => s.layout.windows.find((window) => window.id === grab.window)?.kind);
  return (
    <div data-dock-ghost className="dock-tab-ghost" aria-hidden="true" style={{ transform: `translate(${grab.point.x + POINTER_GAP}px, ${grab.point.y + POINTER_GAP}px)` }}>
      <span className="dock-tab-ghost-name">{kind && WINDOW_KINDS[kind].name}</span>
      {grab.hint && <span data-dock-ghost-hint className="dock-tab-ghost-hint">{grab.hint}</span>}
    </div>
  );
}
