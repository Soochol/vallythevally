import { floatRects } from "../../layout/dock/floats";
import type { DockSpace, layoutDock } from "../../layout/dock/geometry";
import { workArea } from "../../layout/canvas/geometry";
import { enlargedRects, enlargeShare } from "../../layout/enlarge";
import type { WindowId } from "../../layout/kinds";
import type { DockPlacement, Rect } from "../../layout/placement";
import type { WindowState } from "../../stores/layout";
import { floatKey, groupKey } from "./useDockMaximize";

export function enlargedDockRects(dock: DockPlacement, boxes: ReturnType<typeof layoutDock>, focus: string, windows: readonly WindowState[], { area, windows: refs }: DockSpace): ReadonlyMap<string, Rect> | null {
  const room = workArea(area.w, area.h);
  if (!room) return null;
  const floats = floatRects(dock, refs, room);
  const frames: { key: string; active: WindowId; rect: Rect }[] = [
    ...boxes.groups.map(({ group, rect }) => ({ key: groupKey(group.id), active: group.active, rect })),
    ...dock.floats.map((float) => ({ key: floatKey(float.id), active: float.active, rect: floats[float.id]! })),
  ];
  const active = frames.find((frame) => frame.key === focus)?.active;
  const kind = windows.find((window) => window.id === active)?.kind;
  return kind ? enlargedRects(new Map(frames.map((frame) => [frame.key, frame.rect])), focus, room, enlargeShare(kind)) : null;
}
