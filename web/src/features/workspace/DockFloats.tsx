import { useRef } from "react";
import { listInsetBelowArea, workArea } from "../../layout/canvas/geometry";
import { floatRects } from "../../layout/dock/floats";
import type { Size } from "../../layout/dock/geometry";
import type { WindowRef } from "../../layout/kinds";
import type { DockFloat, DockPlacement, Rect } from "../../layout/placement";
import { useLayoutStore, windowName, type WindowState } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { DockIcon } from "../../ui/icons";
import { chooseDockWindow, floatPanelId, type DockInteraction } from "./dockInteraction";
import { DockTabStrip, TabListMenu, useStripOverflow } from "./DockTabStrip";
import { floatKey } from "./useDockMaximize";
import { WindowFrame, type FrameBindings } from "./WindowFrame";
import { WindowHeadLine } from "./WindowHeadLine";
import { WINDOW_KIND_VIEWS } from "./windowKindViews";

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
  const tabStrip = (
    <DockTabStrip
      host={{ kind: "float", id: float.id }}
      tabs={float.tabs}
      active={float.active}
      windows={tabWindows}
      panelId={floatPanelId(float.id)}
      stripLabel={`${activeName} 창 탭`}
      stripRef={strip}
      stripOverflow={stripOverflow}
      interaction={interaction}
    />
  );
  const tabList = stripOverflow.overflowing && <TabListMenu tabs={float.tabs} active={float.active} onSelect={interaction.selectTab} />;
  const attach = (
    <button
      type="button"
      className="window-action"
      aria-label={`${activeName} 붙이기`}
      title="붙이기"
      onClick={() => { useLayoutStore.getState().attachFloat(float.id); }}
    >
      <DockIcon size={14} />
    </button>
  );
  const single = float.tabs.length === 1;
  return (
    <>
      {!single && <div className="tabbed-tab-line">{tabStrip}<span className="dock-tab-actions">{tabList}</span></div>}
      <WindowHeadLine window={activeWindow} host="window" tabStrip={single && <span className="tabbed-single-tab">{tabStrip}</span>}><span className="window-frame-ctl">{attach}</span></WindowHeadLine>
    </>
  );
}

const onFreeHeadSpot = (target: EventTarget | null): boolean => !(target instanceof Element && target.closest("button, .link-dot, [popover]"));

function enlargeableBindings(base: FrameBindings, window: WindowState, enlarged: boolean, toggle: () => void): FrameBindings {
  const header: FrameBindings["header"] = {
    ...(enlarged ? {} : base.header),
    onDoubleClick: (event) => { if (onFreeHeadSpot(event.target)) toggle(); },
    onKeyDown: (event) => {
      const own = event.target === event.currentTarget;
      if (own && event.key === "Enter") { event.preventDefault(); toggle(); return; }
      if (!enlarged || (own && (event.key === "Delete" || event.key === "Backspace"))) base.header.onKeyDown?.(event);
    },
  };
  return enlarged
    ? { header, activate: () => chooseDockWindow(window.id), resize: () => undefined }
    : { ...base, header };
}

export function DockFloats({ dock, windows, refs, area, interaction, enlarged, maximized, onToggleMaximize }: { dock: DockPlacement; windows: readonly WindowState[]; refs: readonly WindowRef[]; area: Size; interaction: DockInteraction; enlarged: ReadonlyMap<string, Rect> | null; maximized: string | null; onToggleMaximize(float: string): void }) {
  const active = useSelectionStore((s) => s.activeCell);
  const room = workArea(area.w, area.h);
  if (!room) return null;
  const boxes = floatRects(dock, refs, room);
  const ordered = [...dock.floats].sort((a, b) => a.id.localeCompare(b.id));
  return <div className="dock-floats" data-enlarged={enlarged ? "" : undefined}>
    {ordered.map((float) => {
      const window = windows.find((candidate) => candidate.id === float.active);
      if (!window) return null;
      const name = windowName(windows, window);
      const rect = enlarged?.get(floatKey(float.id)) ?? boxes[float.id]!;
      return (
        <WindowFrame
          key={float.id}
          surface="dock-float"
          floatId={float.id}
          leaving={interaction.leavingFloat === float.id}
          dragging={interaction.movingFloat === float.id}
          id={window.id}
          name={name}
          rect={rect}
          insetBottom={listInsetBelowArea(window.kind, rect, room)}
          layer={dock.floats.indexOf(float) + 1}
          panelId={floatPanelId(float.id)}
          overflow={WINDOW_KIND_VIEWS[window.kind].content.overflow}
          bindings={enlargeableBindings(interaction.floatBindings(float, window), window, enlarged !== null, () => onToggleMaximize(float.id))}
          maximized={maximized === floatKey(float.id)}
          resizable={!enlarged}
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
