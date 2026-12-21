import { workArea } from "../../layout/canvas/geometry";
import { floatRects } from "../../layout/dock/floats";
import type { Size } from "../../layout/dock/geometry";
import type { DockPlacement } from "../../layout/placement";
import { useLayoutStore, windowName, windowRefs, type WindowState } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useLadderDensity } from "../../stores/ui";
import { WINDOW_KIND_VIEWS } from "./windowKindViews";
import { floatPanelId, type DockInteraction } from "./dockInteraction";
import { WindowFrame } from "./WindowFrame";
import { WindowHeader } from "./WindowHeader";

export function DockFloats({ dock, windows, area, interaction }: { dock: DockPlacement; windows: readonly WindowState[]; area: Size; interaction: DockInteraction }) {
  const active = useSelectionStore((s) => s.activeCell);
  const density = useLadderDensity();
  const room = workArea(area.w, area.h);
  if (!room) return null;
  const boxes = floatRects(dock, windowRefs(windows, density), room);
  return <div className="dock-floats">
    {dock.floats.map((float, index) => {
      const window = windows.find((candidate) => candidate.id === float.active);
      if (!window) return null;
      return <WindowFrame key={float.id} surface="dock-float" id={window.id} name={windowName(windows, window)} rect={boxes[float.id]!} layer={index + 1} panelId={floatPanelId(float.id)} overflow={WINDOW_KIND_VIEWS[window.kind].content.overflow} bindings={interaction.floatBindings(float, window)} maximized={false} active={window.kind === "chart" && active === window.id} activeResizeHandle={interaction.activeResize?.floatId === float.id ? interaction.activeResize.handle : null} header={<WindowHeader window={window} action={{ kind: "attach", run: () => { useLayoutStore.getState().attachFloat(float.id); } }} />} />;
    })}
    {interaction.guides.x !== null && <div data-dock-guide="x" className="canvas-guide canvas-guide-x" style={{ left: interaction.guides.x }} />}
    {interaction.guides.y !== null && <div data-dock-guide="y" className="canvas-guide canvas-guide-y" style={{ top: interaction.guides.y }} />}
  </div>;
}
