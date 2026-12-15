import { useQueryClient } from "@tanstack/react-query";
import { memo, useRef } from "react";
import type { WindowId } from "../../layout/kinds";
import { useSelectionStore } from "../../stores/selection";
import { dropOnTapeCell } from "./tapeGridActions";
import { TapeDropLabel } from "./TapeDropLabel";
import { useTapeCellDrop } from "./useTapeCellDrop";

export const TapeEmptyCell = memo(function TapeEmptyCell({ windowId, index }: { windowId: WindowId; index: number }) {
  const queryClient = useQueryClient();
  const ref = useRef<HTMLButtonElement>(null);
  const dropped = useTapeCellDrop(ref, windowId, index, (payload) => dropOnTapeCell(queryClient, windowId, index, payload));
  const number = index + 1;
  return (
    <button
      ref={ref}
      type="button"
      className="tm-card tm-empty"
      data-testid={`tape-cell-${index}`}
      data-tape-cell={index}
      data-tape-window={windowId}
      data-state="empty"
      data-drop-over={dropped ? "" : undefined}
      aria-label={`${number}번 빈 호가창, 종목 넣기`}
      onClick={() => useSelectionStore.getState().openTapeCellSearch({ windowId, index })}
    >
      <b className="tm-empty-plus" aria-hidden="true">+</b>
      <span className="tm-empty-title">{number}번 빈 호가창</span>
      <span className="tm-empty-hint">끌어다 놓거나 눌러서 검색</span>
      {dropped && <TapeDropLabel currentName={null} />}
    </button>
  );
});
