import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { layoutMenu, useLayoutMenuPresentation } from "../layouts/presentation";
import { useHeadPlate } from "../workspace/headPlate";
import { Workspace } from "../workspace/Workspace";
import { playArrival } from "./arrival";
import { preloadWorkspaceOverview } from "./preload";

const SETTLE_MS = 400;

const WorkspaceOverview = lazy(() => preloadWorkspaceOverview().then((module) => ({ default: module.WorkspaceOverview })));

function useStageMoving(open: boolean): boolean {
  const [settled, setSettled] = useState(true);
  useLayoutEffect(() => {
    if (open) {
      setSettled(false);
      return;
    }
    const timer = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [open]);
  return open || !settled;
}

export function WorkspaceStage({ shown }: { readonly shown: boolean }) {
  const stage = useRef<HTMLDivElement>(null);
  const plane = useRef<HTMLDivElement>(null);
  const open = useLayoutMenuPresentation((s) => s.surface.kind === "menu") && shown;
  const moving = useStageMoving(open);
  const [mounted, setMounted] = useState(false);
  useHeadPlate();

  useEffect(() => { if (!shown) layoutMenu.dismissMenu(); }, [shown]);
  useLayoutEffect(() => {
    setMounted(true);
    playArrival(plane.current);
  }, []);

  return (
    <div ref={stage} className="workspace-stage" data-overview={open ? "open" : undefined} data-moving={moving ? "" : undefined}>
      <div ref={plane} className="workspace-plane" inert={open}>
        <Workspace />
      </div>
      {open && mounted && (
        <Suspense fallback={null}>
          <WorkspaceOverview stage={stage} plane={plane} />
        </Suspense>
      )}
    </div>
  );
}
