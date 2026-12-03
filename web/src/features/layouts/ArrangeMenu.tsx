import { useMemo, useRef, useState } from "react";
import { fitCanvas, rectsForArea } from "../../layout/canvas/arrange";
import { countOverlaps } from "../../layout/canvas/geometry";
import { useLadderDensity } from "../../stores/ui";
import { useLayoutStore, windowRefs } from "../../stores/layout";
import { DockIcon } from "../icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { Badge } from "../ui/Badge";
import { layoutCommands } from "./controller";

export function ArrangeMenu() {
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const density = useLadderDensity();
  const canvasPlacement = useLayoutStore((s) => s.layout.placement.canvas);
  const canvasArea = useLayoutStore((s) => s.canvasArea);
  const windows = useLayoutStore((s) => s.layout.windows);
  const canUndo = useLayoutStore((s) => s.steps.length > 0);
  const canRedo = useLayoutStore((s) => s.redos.length > 0);
  const overlaps = useMemo(() => {
    if (!canvasArea) return 0;
    const refs = windowRefs(windows, density);
    const fitted = fitCanvas(canvasPlacement, refs, canvasArea);
    return countOverlaps(Object.values(rectsForArea(fitted, refs, canvasArea)));
  }, [canvasArea, canvasPlacement, windows, density]);
  const items: MenuItem[] = [
    { kind: "action", label: "가지런히", hint: overlaps > 0 ? `겹침 ${overlaps}` : undefined, onSelect: layoutCommands.resetPlacement },
    { kind: "separator" },
    { kind: "action", label: "배치 되돌리기", shortcut: "Ctrl+Z", disabled: !canUndo, disabledReason: "되돌릴 배치 변경이 없습니다", onSelect: () => useLayoutStore.getState().undoArrangement() },
    { kind: "action", label: "배치 다시 하기", shortcut: "Ctrl+Shift+Z", disabled: !canRedo, disabledReason: "되돌린 배치가 없습니다", onSelect: () => useLayoutStore.getState().redoArrangement() },
  ];
  return (
    <div ref={root} className="contents">
      <button type="button" className="tb-btn aria-expanded:bg-accent-soft aria-expanded:text-accent" aria-label="배치" title="창 배치" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((now) => !now)}>
        <DockIcon />
        {overlaps > 0 && <Badge tone="warning">겹침 {overlaps}</Badge>}
      </button>
      {open && <Menu label="배치" root={root} items={items} onClose={() => setOpen(false)} />}
    </div>
  );
}
