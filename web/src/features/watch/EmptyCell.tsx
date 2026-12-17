import { TextButton } from "../ui/WindowRows";
import { MEMO_LIMIT } from "./memoActions";
import type { EmptySlotOver, EmptySlotProps } from "./useWatchDrag";

const VERB: Record<EmptySlotOver, string> = { move: "옮김", copy: "복사", add: "추가" };

interface EmptyCellProps extends EmptySlotProps {
  readonly cellNumber: number;
  readonly onAdd: () => void;
  readonly onContextMenu: React.MouseEventHandler<HTMLElement>;
}

export function EmptyCell({ full, over, dragOver, dragLeave, drop, cellNumber, onAdd, onContextMenu }: EmptyCellProps) {
  return (
    <div className="watch-cell-empty" data-symbol-drop-target={over === null ? undefined : "cell"} onDragOver={dragOver} onDragLeave={dragLeave} onDrop={drop} onContextMenu={onContextMenu}>
      <p>{over === null ? "종목이나 메모를 끌어 놓으세요" : `여기 놓으면 ${VERB[over]}`}</p>
      <TextButton aria-label={`칸 ${cellNumber}에 종목 추가`} aria-haspopup="dialog" title={full ? MEMO_LIMIT : undefined} disabled={full} onClick={onAdd}>종목 추가</TextButton>
    </div>
  );
}
