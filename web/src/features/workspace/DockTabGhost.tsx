import { useQueryClient } from "@tanstack/react-query";
import { useLayoutStore } from "../../stores/layout";
import type { TabGrab } from "./dockInteraction";
import { lookupCachedSymbolName, windowTabLabel } from "./tabLabel";

const POINTER_GAP = 12;

export function DockTabGhost({ grab }: { grab: TabGrab }) {
  const queryClient = useQueryClient();
  const windows = useLayoutStore((s) => s.layout.windows);
  const label = windowTabLabel(windows, grab.window, lookupCachedSymbolName(queryClient));
  return <div data-dock-ghost className="dock-tab-ghost" aria-hidden="true" style={{ transform: `translate(${grab.point.x + POINTER_GAP}px, ${grab.point.y + POINTER_GAP}px)` }}>{label}</div>;
}
