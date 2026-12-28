import { useLayoutEffect, useRef } from "react";
import type { Size } from "../../layout/dock/geometry";
import type { Rect } from "../../layout/placement";
import { EdgeGlow } from "../ui/EdgeLight";
import { levelStepName, type DockPlan } from "./dockCommands";

const CAPTION_MARGIN = 8;
const CAPTION_INSET = 12;
const CAPTION_MAX_WIDTH = 320;
const PREVIEW_BORDER = 2;

function clampAxis(ideal: number, length: number, limit: number): number {
  return limit - length < CAPTION_MARGIN * 2
    ? (limit - length) / 2
    : Math.min(Math.max(ideal, CAPTION_MARGIN), limit - length - CAPTION_MARGIN);
}

export function captionOffset(previewRect: Rect, caption: Size, area: Size, border = PREVIEW_BORDER): { left: number; top: number } {
  const x = clampAxis(previewRect.x + (previewRect.w - caption.w) / 2, caption.w, area.w);
  const y = clampAxis(previewRect.y + CAPTION_INSET, caption.h, area.h);
  return { left: Math.round(x - previewRect.x - border), top: Math.round(y - previewRect.y - border) };
}

export function DockDropPreview({ preview, area }: { preview: Exclude<DockPlan, { kind: "unchanged" }>; area: Size }) {
  const { levels } = preview;
  const hint = preview.kind === "blocked" ? preview.hint : undefined;
  const captionRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const captionEl = captionRef.current;
    if (!captionEl) return;
    const parent = captionEl.offsetParent instanceof HTMLElement ? captionEl.offsetParent : null;
    const border = parent ? parent.clientLeft : PREVIEW_BORDER;
    const { left, top } = captionOffset(preview.rect, { w: captionEl.offsetWidth, h: captionEl.offsetHeight }, area, border);
    captionEl.style.left = `${left}px`;
    captionEl.style.top = `${top}px`;
  }, [preview, area.w, area.h]);

  return (
    <>
      {levels && <div data-dock-level-frame={preview.kind} className="dock-drop-level" style={{ left: levels.rect.x, top: levels.rect.y, width: levels.rect.w, height: levels.rect.h }} />}
      <div
        data-dock-preview={preview.kind}
        data-dock-preview-scope={hint?.scope}
        className="dock-drop-preview"
        style={{ left: preview.rect.x, top: preview.rect.y, width: preview.rect.w, height: preview.rect.h }}
      >
        {hint?.openEdges.map((side) => <div key={side} className="dock-drop-open" data-dock-open-side={side} />)}
        {preview.kind === "blocked" ? (
          <div ref={captionRef} className="dock-drop-caption" data-dock-preview-caption style={{ maxWidth: Math.min(CAPTION_MAX_WIDTH, Math.max(0, area.w - CAPTION_MARGIN * 2)) }}>
            <span data-dock-preview-label>{preview.label}</span>
            {hint && <span className="dock-drop-sub" data-dock-preview-sub>{hint.sub}</span>}
            {levels && levels.steps.length > 1 && (
              <ol className="dock-drop-steps" aria-label="놓을 단계">
                {levels.steps.map((step, index) => <li key={index} aria-current={index === levels.current ? "step" : undefined}>{levelStepName(step)}</li>)}
              </ol>
            )}
          </div>
        ) : <EdgeGlow />}
      </div>
    </>
  );
}
