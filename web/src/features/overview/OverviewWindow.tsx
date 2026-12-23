import { type MouseEvent, type PointerEvent, useId, useRef } from "react";
import { closeAvailability, useLayoutStore } from "../../stores/layout";
import { CloseIcon, PinIcon } from "../../ui/icons";
import { type OpenWindowRow, statusLabel, stepsAside, toggleOpenWindowPin } from "../workspace/openWindows";
import type { ScaledBox } from "./geometry";
import { ScaledWindowPicture } from "./WindowPicture";

export function OverviewWindow({ row, box, layer, detail, pinnable, dimmed, matched, onOpen, onClose }: {
  readonly row: OpenWindowRow;
  readonly box: ScaledBox;
  readonly layer: number;
  readonly detail: string;
  readonly pinnable: boolean;
  readonly dimmed: boolean;
  readonly matched: boolean;
  readonly onOpen: () => void;
  readonly onClose: () => void;
}) {
  const noteId = useId();
  const pressedAct = useRef<Element | null>(null);
  const layout = useLayoutStore((s) => s.layout);
  const closing = closeAvailability(layout, row);
  const aside = stepsAside(row);
  const note = [detail, row.alwaysOnTop ? "항상 위" : null, statusLabel(row)].filter(Boolean).join(", ");
  const pinLabel = row.alwaysOnTop ? "항상 위 해제" : "항상 위";
  const notePress = (event: PointerEvent) => {
    pressedAct.current = event.target instanceof Element ? event.target.closest(".ov-window-act") : null;
  };
  const whenPressedInSight = (act: () => void) => (event: MouseEvent) => {
    const fromKeyboard = event.detail === 0;
    if (fromKeyboard || pressedAct.current === event.currentTarget) act();
    pressedAct.current = null;
  };
  return (
    <div
      className="ov-window"
      data-window-row={row.id}
      data-aside={aside ? "" : undefined}
      data-dimmed={dimmed ? "" : undefined}
      data-matched={matched ? "" : undefined}
      style={{ left: box.x, top: box.y, width: box.w, height: box.h, zIndex: layer }}
      onPointerDownCapture={notePress}
    >
      {row.status === "tab-hidden" && <ScaledWindowPicture kind={row.kind} w={box.w / box.k} h={box.h / box.k} k={box.k} />}
      <button type="button" className="ov-window-open" data-open-window-main="" aria-label={row.name} aria-describedby={noteId} onClick={onOpen} />
      <span id={noteId} className="sr-only">{note}</span>
      <span className="ov-window-acts">
        {pinnable && (
          <button type="button" className="ov-window-act" aria-label={`${row.name} ${pinLabel}`} aria-pressed={row.alwaysOnTop} title={pinLabel} onClick={whenPressedInSight(() => toggleOpenWindowPin(row.id))}>
            <PinIcon size={14} filled={row.alwaysOnTop} />
          </button>
        )}
        <button type="button" className="ov-window-act" aria-label={`${row.name} 닫기`} title={closing.reason ?? "닫기"} disabled={!closing.canClose} onClick={whenPressedInSight(onClose)}>
          <CloseIcon size={14} />
        </button>
      </span>
      {aside && <span className="ov-window-name" aria-hidden="true">{row.name}</span>}
    </div>
  );
}
