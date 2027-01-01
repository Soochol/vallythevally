import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { keyCapsLabel } from "../../lib/hotkeys";
import { useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { useActionKeys, useLadderDensity, useUiStore } from "../../stores/ui";
import { LayoutServerNoticeDrop } from "../layouts/LayoutServerNoticeDrop";
import { previewBoxes } from "../layouts/previewBoxes";
import { acknowledgeLayoutMenuFocus, layoutMenu, useLayoutMenuPresentation } from "../layouts/presentation";
import { type LayoutServerNotice, useLayoutServerNotice } from "../layouts/serverNotice";
import { openWindowsLabel, useOpenWindows } from "../workspace/openWindows";
import { preloadWorkspaceOverview } from "./preload";

const GLYPH_W = 24;
const GLYPH_H = 16;
const GLYPH_GAP = 1;

const saveNote = (failed: boolean, dirty: boolean): string | null =>
  failed ? "저장 실패" : dirty ? "이 PC에만 저장됨" : null;

const BESIDE_GAP = 12;

function NoticeBeside({ button, notice }: { readonly button: HTMLButtonElement; readonly notice: LayoutServerNotice }) {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const { left, top, height } = button.getBoundingClientRect();
    setAt({ left: left - BESIDE_GAP, top: top + height / 2 });
  }, [button]);
  return at && createPortal(<div className="layout-drop-beside" style={at}><LayoutServerNoticeDrop notice={notice} /></div>, document.body);
}

export function WorkspaceRailButton() {
  const button = useRef<HTMLButtonElement>(null);
  const noteId = useId();
  const layout = useLayoutStore((s) => s.layout);
  const dirty = useLayoutStore((s) => s.dirty);
  const canvasArea = useLayoutStore((s) => s.canvasArea);
  const mode = useUiStore((s) => s.prefs.placementMode);
  const density = useLadderDensity();
  const failed = usePersistStore((s) => s.saves.layout.kind === "failed" || s.phase.kind === "offline");
  const saving = usePersistStore((s) => s.saves.layout.kind === "saving");
  const open = useLayoutMenuPresentation((s) => s.surface.kind === "menu");
  const focus = useLayoutMenuPresentation((s) => s.focus);
  const view = useOpenWindows();
  const key = useActionKeys().overview?.[0];

  const boxes = useMemo(() => {
    const covered = new Set<string>(view.rows.filter((row) => row.status === "covered").map((row) => row.id));
    return previewBoxes({ windows: layout.windows, placement: layout.placement, mode, canvasArea, density }).filter((box) => !covered.has(box.id));
  }, [layout.windows, layout.placement, mode, canvasArea, density, view.rows]);

  useEffect(() => {
    if (focus?.target !== "trigger") return;
    button.current?.focus({ preventScroll: true });
    acknowledgeLayoutMenuFocus(focus.revision);
  }, [focus]);

  const notice = useLayoutServerNotice();
  const note = saveNote(failed, dirty);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="page-rail-item"
        data-layout-trigger=""
        data-layout-dirty={dirty ? "true" : undefined}
        data-layout-save-failed={failed ? "true" : undefined}
        aria-label={`레이아웃: ${layout.name}`}
        aria-describedby={noteId}
        aria-current="page"
        aria-busy={saving}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`${layout.name} · ${note ?? "작업 화면 펼쳐 보기"}${key ? ` (${keyCapsLabel(key)})` : ""}`}
        data-hover-tooltip="icon"
        onPointerEnter={() => { preloadWorkspaceOverview().catch(() => {}); }}
        onClick={() => layoutMenu.toggle()}
      >
        <svg className="rail-layout-glyph" width={GLYPH_W} height={GLYPH_H} viewBox={`0 0 ${GLYPH_W} ${GLYPH_H}`} aria-hidden="true">
          {boxes.map((box) => (
            <rect
              key={box.id}
              data-wide={box.wide ? "" : undefined}
              x={(box.x / 100) * GLYPH_W + GLYPH_GAP / 2}
              y={(box.y / 100) * GLYPH_H + GLYPH_GAP / 2}
              width={Math.max(1, (box.w / 100) * GLYPH_W - GLYPH_GAP)}
              height={Math.max(1, (box.h / 100) * GLYPH_H - GLYPH_GAP)}
              rx={1}
            />
          ))}
        </svg>
        {note && !open && <span className="rail-layout-dot" data-state={failed ? "failed" : "dirty"} aria-hidden="true" />}
        <span id={noteId} className="sr-only">{[openWindowsLabel(view), note].filter(Boolean).join(", ")}</span>
      </button>
      {notice && !open && button.current && <NoticeBeside button={button.current} notice={notice} />}
    </>
  );
}
