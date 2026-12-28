import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { listGroups } from "../../layout/dock/tree";
import type { DockPlacement } from "../../layout/placement";
import { useLayoutStore } from "../../stores/layout";
import { useMaximizeRelease } from "./canvasRelease";
import { registerEnlarger } from "./windowKeyTargets";

export const groupKey = (group: string) => `group:${group}`;
export const floatKey = (float: string) => `float:${float}`;

export function useDockMaximize({ dock, enabled, dragging }: { dock: DockPlacement; enabled: boolean; dragging: boolean }) {
  const [requested, setRequested] = useState<string | null>(null);
  const session = useLayoutStore((s) => s.session);
  const present = enabled && requested !== null && (listGroups(dock.root).some((group) => groupKey(group.id) === requested) || dock.floats.some((float) => floatKey(float.id) === requested));
  const maximized = present ? requested : null;
  const toggle = useCallback((key: string) => setRequested((now) => (now === key ? null : key)), []);

  useEffect(() => (enabled ? registerEnlarger((id) => {
    const group = listGroups(dock.root).find((candidate) => candidate.active === id);
    const float = dock.floats.find((candidate) => candidate.active === id);
    if (group) toggle(groupKey(group.id));
    else if (float) toggle(floatKey(float.id));
  }) : undefined), [dock, enabled, toggle]);

  useLayoutEffect(() => { if (maximized === null) setRequested(null); }, [maximized]);
  useLayoutEffect(() => { setRequested(null); }, [session]);
  const releaseRevision = useMaximizeRelease((s) => s.revision);
  useLayoutEffect(() => { setRequested(null); }, [releaseRevision]);
  useLayoutEffect(() => { if (dragging) setRequested(null); }, [dragging]);
  useEffect(() => {
    if (maximized === null) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest("[role=menu],[role=dialog]")) return;
      event.preventDefault();
      setRequested(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [maximized]);

  return { maximized, toggle };
}
