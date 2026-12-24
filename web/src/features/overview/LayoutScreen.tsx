import { useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { useLadderDensity, useUiStore } from "../../stores/ui";
import { useLayoutsStore } from "../layouts/controller";
import { useHoveredLayoutPreview } from "../layouts/layoutPreviewCache";
import { layoutMenu } from "../layouts/presentation";
import { formatLayoutUpdatedAt, previewBoxes } from "../layouts/previewBoxes";
import type { PlaneGeometry, StageSize } from "./geometry";
import type { LayoutEntry } from "./layoutEntries";
import { WindowPicture } from "./WindowPicture";

const PLANE_MARGIN = 8;

export function LayoutPicture({ entry, currentId, shown, plane, stage }: {
  readonly entry: LayoutEntry;
  readonly currentId: string;
  readonly shown: boolean;
  readonly plane: PlaneGeometry;
  readonly stage: StageSize;
}) {
  const mode = useUiStore((s) => s.prefs.placementMode);
  const canvasArea = useLayoutStore((s) => s.canvasArea);
  const density = useLadderDensity();
  const preview = useHoveredLayoutPreview({ active: true, target: entry, currentId });
  const area = { w: stage.w - PLANE_MARGIN * 2, h: stage.h - PLANE_MARGIN * 2 };
  return (
    <span className="ov-picture" data-layout-picture={entry.id} data-shown={shown ? "" : undefined} aria-hidden={!shown}>
      {preview.status === "error" && <span className="ov-picture-note">배치를 불러오지 못했습니다</span>}
      {preview.status === "ready" && (
        <span className="ov-picture-plane" style={{ transform: `scale(${plane.k})` }}>
          {previewBoxes({ windows: preview.entry.windows, placement: preview.entry.placement, mode, canvasArea, density }).map((box) => box.kind && (
            <span key={box.id} style={{ left: PLANE_MARGIN + (box.x / 100) * area.w, top: PLANE_MARGIN + (box.y / 100) * area.h }}>
              <WindowPicture kind={box.kind} w={(box.w / 100) * area.w} h={(box.h / 100) * area.h} />
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

function CurrentLayoutSave() {
  const dirty = useLayoutStore((s) => s.dirty);
  const save = usePersistStore((s) => s.saves.layout);
  const persist = usePersistStore((s) => s.phase.kind);
  const busy = useLayoutsStore((s) => s.phase === "busy");
  if (save.kind === "saving") return <span className="ov-save-note">저장 중…</span>;
  const failed = save.kind === "failed" || persist === "offline";
  if (!dirty && !failed) return null;
  const locked = busy || persist !== "ready";
  const failure = save.kind === "failed" && save.reason === "too_large" ? "설정이 64KB를 넘습니다. 지표나 비교 종목을 줄이세요" : "저장하지 못했습니다";
  return (
    <>
      <span className="ov-save-note" data-state={failed ? "failed" : undefined}>{failed ? failure : "저장하지 않은 변경이 있습니다"}</span>
      <button type="button" className="ov-text" disabled={locked || !dirty} onClick={() => layoutMenu.revert()}>되돌리기</button>
      <button type="button" className="ov-text ov-text-strong" aria-keyshortcuts="Control+S Meta+S" disabled={locked} onClick={() => { void layoutMenu.save(); }}>{failed ? "다시 저장" : "저장"}</button>
    </>
  );
}

export function LayoutCaption({ entry, current }: { readonly entry: LayoutEntry; readonly current: boolean }) {
  if (current) return <CurrentLayoutSave />;
  return <span className="ov-save-note">{formatLayoutUpdatedAt(entry.updatedAt, Math.floor(Date.now() / 1000))}</span>;
}
