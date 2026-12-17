import type { ReactNode } from "react";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import { MemoIcon, memoIconLabel } from "./memoIcons";
import type { HeadDrop } from "./useWatchDrag";
import type { MemoHead } from "./watchVirtual";

export type MemoDragProps = Pick<React.HTMLAttributes<HTMLDivElement>, "draggable" | "onDragStart" | "onDragEnd">;

interface MemoRowProps {
  readonly group: WatchGroup;
  readonly head: Exclude<MemoHead, "none">;
  readonly collapsed: boolean;
  readonly editing: boolean;
  readonly panelId: string;
  readonly drop?: HeadDrop;
  readonly dragProps?: MemoDragProps;
  readonly trailing?: ReactNode;
  readonly onEdit: () => void;
  readonly onFold: (collapsed: boolean) => void;
  readonly onMenu: (x: number, y: number, trigger: HTMLElement) => void;
  readonly onRemove: () => void;
  readonly onStep: (step: -1 | 1) => void;
}

export function memoTitle(group: WatchGroup): string {
  if (group.name !== "") return `메모 ${group.name}`;
  const icon = group.icon === undefined ? null : memoIconLabel(group.icon);
  return icon === null ? "빈칸" : `메모 ${icon} 아이콘`;
}

export function MemoRow({ group, head, collapsed, editing, panelId, drop, dragProps, trailing, onEdit, onFold, onMenu, onRemove, onStep }: MemoRowProps) {
  const count = group.symbols.length;
  const main = (from: HTMLElement) => from.closest("[data-memo-row]")!.querySelector<HTMLElement>("[data-memo]")!;
  return (
    <div
      {...dragProps}
      data-memo-row={head}
      data-drop-state={drop === undefined || drop.state === "idle" ? undefined : drop.state}
      className="watch-memo"
      onDragOver={drop?.over}
      onDragLeave={drop?.leave}
      onDrop={drop?.drop}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onMenu(e.clientX, e.clientY, main(e.currentTarget));
      }}
    >
      <button
        type="button"
        data-memo=""
        className="watch-memo-main"
        aria-label={memoTitle(group)}
        aria-haspopup="dialog"
        aria-expanded={editing}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Delete Shift+F10"
        title={group.name === "" ? undefined : group.name}
        onClick={onEdit}
        onKeyDown={(e) => {
          if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
            e.preventDefault();
            const box = e.currentTarget.getBoundingClientRect();
            onMenu(box.x, box.bottom, e.currentTarget);
          } else if (e.key === "Delete") {
            e.preventDefault();
            onRemove();
          } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
            e.preventDefault();
            e.stopPropagation();
            onStep(e.key === "ArrowUp" ? -1 : 1);
          }
        }}
      >
        <MemoIcon icon={group.icon} />
        {group.name !== "" && <span className="watch-memo-text">{group.name}</span>}
        <span className="watch-memo-line" aria-hidden="true" />
      </button>
      {drop !== undefined && drop.note !== null && <span className="watch-memo-note" data-tone={drop.note.tone}>{drop.note.text}</span>}
      {trailing}
      {count > 0 && (
        <button
          type="button"
          className="watch-memo-fold"
          aria-label={`${memoTitle(group)} 아래 ${count}종목 ${collapsed ? "펴기" : "접기"}`}
          aria-expanded={!collapsed}
          aria-controls={collapsed ? undefined : panelId}
          onClick={() => onFold(!collapsed)}
        >
          {collapsed ? `${count}종목 펴기` : "접기"}
        </button>
      )}
    </div>
  );
}
