import { useEffect } from "react";
import { useLayoutStore } from "../../stores/layout";
import { usePersistStore } from "../../stores/persist";
import { useLadderDensity, useUiStore } from "../../stores/ui";
import { CheckIcon } from "../../ui/icons";
import { useLayoutsStore, useServerCopy } from "../layouts/controller";
import { type LayoutPreviewEntry, useHoveredLayoutPreview } from "../layouts/layoutPreviewCache";
import { LayoutServerNoticeDrop } from "../layouts/LayoutServerNoticeDrop";
import { layoutMenu } from "../layouts/presentation";
import { formatLayoutUpdatedAt, previewBoxes } from "../layouts/previewBoxes";
import { useLayoutServerNotice } from "../layouts/serverNotice";
import type { PlaneGeometry, StageSize } from "./geometry";
import type { LayoutEntry } from "./layoutEntries";
import { WindowPicture } from "./WindowPicture";

const PLANE_MARGIN = 8;

interface PictureFrame {
  readonly shown: boolean;
  readonly plane: PlaneGeometry;
  readonly stage: StageSize;
}

export function ArrangementPicture({ id, arrangement, failed = false, shown, plane, stage }: PictureFrame & {
  readonly id: string;
  readonly arrangement: Omit<LayoutPreviewEntry, "updatedAt"> | null;
  readonly failed?: boolean;
}) {
  const mode = useUiStore((s) => s.prefs.placementMode);
  const canvasArea = useLayoutStore((s) => s.canvasArea);
  const density = useLadderDensity();
  const area = { w: stage.w - PLANE_MARGIN * 2, h: stage.h - PLANE_MARGIN * 2 };
  return (
    <span className="ov-picture" data-layout-picture={id} data-shown={shown ? "" : undefined} aria-hidden={!shown}>
      {failed && <span className="ov-picture-note">배치를 불러오지 못했습니다</span>}
      {arrangement && (
        <span className="ov-picture-plane" style={{ transform: `scale(${plane.k})` }}>
          {previewBoxes({ windows: arrangement.windows, placement: arrangement.placement, mode, canvasArea, density }).map((box) => box.kind && (
            <span key={box.id} style={{ left: PLANE_MARGIN + (box.x / 100) * area.w, top: PLANE_MARGIN + (box.y / 100) * area.h }}>
              <WindowPicture kind={box.kind} w={(box.w / 100) * area.w} h={(box.h / 100) * area.h} />
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

export function LayoutPicture({ entry, currentId, ...frame }: PictureFrame & { readonly entry: LayoutEntry; readonly currentId: string }) {
  const preview = useHoveredLayoutPreview({ active: true, target: entry, currentId });
  return <ArrangementPicture id={entry.id} arrangement={preview.status === "ready" ? preview.entry : null} failed={preview.status === "error"} {...frame} />;
}

type ServerStatus = "saving" | "failed" | "tooLarge" | "ahead" | "local" | "synced";

const STATUS_NOTE: Record<ServerStatus, string> = {
  saving: "서버에 저장 중…",
  failed: "서버에 저장하지 못했습니다",
  tooLarge: "설정이 64KB를 넘습니다. 지표나 비교 종목을 줄이세요",
  ahead: "다른 PC에서 새로 저장한 배치가 있습니다",
  local: "이 PC에는 자동으로 저장됩니다",
  synced: "이 PC와 서버에 모두 저장됨",
};

function useServerStatus(): ServerStatus {
  const dirty = useLayoutStore((s) => s.dirty);
  const save = usePersistStore((s) => s.saves.layout);
  const offline = usePersistStore((s) => s.phase.kind === "offline");
  const { ahead } = useServerCopy();
  if (save.kind === "saving") return "saving";
  if (save.kind === "failed") return save.reason === "too_large" ? "tooLarge" : "failed";
  if (offline) return "failed";
  if (ahead) return "ahead";
  return dirty ? "local" : "synced";
}

function CurrentLayoutSave({ onServerPreview }: { readonly onServerPreview: (on: boolean) => void }) {
  const status = useServerStatus();
  const dirty = useLayoutStore((s) => s.dirty);
  const ready = usePersistStore((s) => s.phase.kind === "ready");
  const busy = useLayoutsStore((s) => s.phase === "busy");
  const notice = useLayoutServerNotice();
  useEffect(() => { if (notice) onServerPreview(false); }, [notice, onServerPreview]);
  const locked = busy || !ready || status === "saving";
  const failed = status === "failed" || status === "tooLarge";
  const settled = status === "local" || status === "synced";
  return (
    <>
      {notice ? <LayoutServerNoticeDrop notice={notice} /> : status !== "synced" && (
        <div role="group" aria-label="서버 저장" className="layout-drop">
          <button
            type="button"
            className="layout-drop-action"
            disabled={locked}
            onPointerEnter={() => onServerPreview(true)}
            onPointerLeave={() => onServerPreview(false)}
            onFocus={() => onServerPreview(true)}
            onBlur={() => onServerPreview(false)}
            onClick={() => { onServerPreview(false); void layoutMenu.loadFromServer(); }}
          >
            서버에서 불러오기
          </button>
          {(dirty || failed) && (
            <button type="button" className="layout-drop-action layout-drop-main" aria-keyshortcuts="Control+S Meta+S" disabled={locked} onClick={() => { void layoutMenu.save(); }}>서버에 저장</button>
          )}
        </div>
      )}
      <span className="ov-save-note" data-state={failed ? "failed" : undefined}>{settled && <CheckIcon size={14} />}{STATUS_NOTE[status]}</span>
    </>
  );
}

export function LayoutCaption({ entry, current, onServerPreview }: { readonly entry: LayoutEntry; readonly current: boolean; readonly onServerPreview: (on: boolean) => void }) {
  const notice = useLayoutServerNotice();
  if (current) return <CurrentLayoutSave onServerPreview={onServerPreview} />;
  if (notice?.kind === "problem") return <LayoutServerNoticeDrop notice={notice} />;
  return <span className="ov-save-note">{formatLayoutUpdatedAt(entry.updatedAt, Math.floor(Date.now() / 1000))}</span>;
}
