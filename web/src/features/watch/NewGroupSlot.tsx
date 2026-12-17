import { MAX_WATCH_GROUPS } from "../../lib/watchlist";
import { PlusIcon } from "../../ui/icons";
import { TextButton } from "../ui/WindowRows";
import type { NewGroupSlotOver, NewGroupSlotProps } from "./useWatchDrag";

const SLOT = "flex h-[var(--ctl-m)] w-full items-center gap-2 rounded-m px-2 text-s text-text-2 hover:bg-[var(--hover)] hover:text-text disabled:cursor-not-allowed disabled:text-text-3 disabled:hover:bg-transparent disabled:hover:text-text-3 phone:h-11";
const SLOT_REST = "border border-transparent";
const SLOT_OVER = "border border-[var(--accent)] bg-accent-soft text-accent hover:bg-accent-soft hover:text-accent";
const VERB: Record<NewGroupSlotOver, string> = { move: "옮김", copy: "복사", add: "추가" };
const LIMIT = `그룹은 ${MAX_WATCH_GROUPS}개까지입니다`;

const dropHint = (over: NewGroupSlotOver): string => `여기 놓으면 새 그룹으로 ${VERB[over]}`;

export function NewGroupSlot({ full, over, create, dragOver, dragLeave, drop }: NewGroupSlotProps) {
  return (
    <div className="flex-none px-2 pb-3 pt-2" onDragOver={dragOver} onDragLeave={dragLeave} onDrop={drop}>
      <button
        type="button"
        className={`${SLOT} ${over === null ? SLOT_REST : SLOT_OVER}`}
        aria-label="새 그룹"
        title={full ? LIMIT : undefined}
        disabled={full}
        onClick={create}
      >
        <PlusIcon size={14} />
        <span className="min-w-0 truncate">{full ? LIMIT : over === null ? "새 그룹" : dropHint(over)}</span>
        {!full && over === null && <span className="ml-auto flex-none text-xs text-text-3">종목을 끌어 놓아도 됩니다</span>}
      </button>
    </div>
  );
}

export function EmptyCell({ full, over, create, dragOver, dragLeave, drop, cellNumber }: NewGroupSlotProps & { cellNumber: number }) {
  return (
    <div className="watch-cell-empty" data-symbol-drop-target={over === null ? undefined : "cell"} onDragOver={dragOver} onDragLeave={dragLeave} onDrop={drop}>
      <p>{over === null ? "그룹이나 종목을 끌어 놓으세요" : dropHint(over)}</p>
      <TextButton aria-label={`칸 ${cellNumber}에 새 그룹`} title={full ? LIMIT : undefined} disabled={full} onClick={create}>새 그룹</TextButton>
    </div>
  );
}
