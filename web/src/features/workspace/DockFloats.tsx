import { useRef } from "react";
import { workArea } from "../../layout/canvas/geometry";
import { floatRects } from "../../layout/dock/floats";
import type { Size } from "../../layout/dock/geometry";
import type { DockFloat, DockPlacement } from "../../layout/placement";
import { useLayoutStore, windowName, windowRefs, type WindowState } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useLadderDensity } from "../../stores/ui";
import { DockIcon } from "../../ui/icons";
import { floatPanelId, type DockInteraction } from "./dockInteraction";
import { DockTabStrip, TabListMenu, useStripOverflow } from "./DockTabStrip";
import { focusWithoutActivation } from "./focus";
import { WindowFrame } from "./WindowFrame";
import { WindowHeadLeadTools, WindowHeadTools } from "./windowHead";
import { WINDOW_KIND_VIEWS } from "./windowKindViews";

function focusShownFloatTab(floatId: string) {
  requestAnimationFrame(() => {
    const frame = document.querySelector(`[data-dock-float-id="${floatId}"]`);
    const tab = frame?.querySelector<HTMLElement>('[role=tab][aria-selected=true]');
    if (tab) focusWithoutActivation(tab);
  });
}

function FloatHeader({ float, windows, activeWindow, activeName, interaction }: {
  float: DockFloat;
  windows: readonly WindowState[];
  activeWindow: WindowState;
  activeName: string;
  interaction: DockInteraction;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const stripOverflow = useStripOverflow(strip, float.tabs.join(" "));
  const tabWindows = float.tabs.map((tab) => windows.find((candidate) => candidate.id === tab) ?? null);
  const sorting = interaction.sorting?.host.kind === "float" && interaction.sorting.host.id === float.id ? interaction.sorting : null;
  return (
    <>
      <div className="dock-tabs-lead">
        <DockTabStrip
          tabs={float.tabs}
          active={float.active}
          windows={tabWindows}
          panelId={floatPanelId(float.id)}
          stripLabel={`${activeName} 창 탭`}
          headHost="window"
          stripRef={strip}
          stripOverflow={stripOverflow}
          sorting={sorting}
          grabbed={interaction.grabbed}
          onSelect={interaction.selectTab}
          onKeyTab={interaction.keyTab}
          onPressTab={interaction.pressTab}
          onTabClosed={() => focusShownFloatTab(float.id)}
        />
        <WindowHeadLeadTools window={activeWindow} host="window" />
      </div>
      <span className="float-head-space" aria-hidden="true" />
      <span className="window-actions">
        {stripOverflow.overflowing && <TabListMenu tabs={float.tabs} active={float.active} onSelect={interaction.selectTab} />}
        <WindowHeadTools window={activeWindow} host="window" />
        <span className="window-frame-ctl">
          <button
            type="button"
            className="window-action"
            aria-label={`${activeName} 붙이기`}
            title="붙이기"
            onClick={() => { useLayoutStore.getState().attachFloat(float.id); }}
          >
            <DockIcon size={14} />
          </button>
        </span>
      </span>
    </>
  );
}

export function DockFloats({ dock, windows, area, interaction }: { dock: DockPlacement; windows: readonly WindowState[]; area: Size; interaction: DockInteraction }) {
  const active = useSelectionStore((s) => s.activeCell);
  const density = useLadderDensity();
  const room = workArea(area.w, area.h);
  if (!room) return null;
  const boxes = floatRects(dock, windowRefs(windows, density), room);
  const ordered = [...dock.floats].sort((a, b) => a.id.localeCompare(b.id));
  return <div className="dock-floats">
    {ordered.map((float) => {
      const window = windows.find((candidate) => candidate.id === float.active);
      if (!window) return null;
      const name = windowName(windows, window);
      return (
        <WindowFrame
          key={float.id}
          surface="dock-float"
          floatId={float.id}
          leaving={interaction.leavingFloat === float.id}
          id={window.id}
          name={name}
          rect={boxes[float.id]!}
          layer={dock.floats.indexOf(float) + 1}
          panelId={floatPanelId(float.id)}
          overflow={WINDOW_KIND_VIEWS[window.kind].content.overflow}
          bindings={interaction.floatBindings(float, window)}
          maximized={false}
          active={window.kind === "chart" && active === window.id}
          activeResizeHandle={interaction.activeResize?.floatId === float.id ? interaction.activeResize.handle : null}
          header={<FloatHeader float={float} windows={windows} activeWindow={window} activeName={name} interaction={interaction} />}
        />
      );
    })}
    {interaction.guides.x !== null && <div data-dock-guide="x" className="canvas-guide canvas-guide-x" style={{ left: interaction.guides.x }} />}
    {interaction.guides.y !== null && <div data-dock-guide="y" className="canvas-guide canvas-guide-y" style={{ top: interaction.guides.y }} />}
  </div>;
}
