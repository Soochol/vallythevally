import { useLayoutStore } from "../../stores/layout";
import type { TabGrab } from "./dockInteraction";
import { windowTabLabel } from "./tabLabel";

const POINTER_GAP = 12;

export function DockTabGhost({ grab }: { grab: TabGrab }) {
  const windows = useLayoutStore((s) => s.layout.windows);
  const label = windowTabLabel(windows, grab.window);
  return (
    <div data-dock-ghost className="dock-tab-ghost" aria-hidden="true" style={{ transform: `translate(${grab.point.x + POINTER_GAP}px, ${grab.point.y + POINTER_GAP}px)` }}>
      <span className="dock-tab-ghost-name">{label}</span>
      {grab.detachHint && <span data-dock-ghost-hint className="dock-tab-ghost-hint">Shift 띄우기</span>}
    </div>
  );
}
