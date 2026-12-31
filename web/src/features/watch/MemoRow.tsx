import type { ReactNode } from "react";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import { ariaShortcutsOf, matchWatchRowHotkey } from "../../lib/hotkeys";
import { useThemeMode } from "../../persist/useThemeMode";
import { currentActionKeys, useActionKeys } from "../../stores/ui";
import { computeMemoRowPaint, memoColorLabel } from "../../lib/memoStyle";
import { MemoIcon, memoIconLabel, useMemoIconCatalog } from "./memoIcons";
import type { HeadDrop } from "./useWatchDrag";
import "./watch.css";

export type MemoDragProps = Pick<React.HTMLAttributes<HTMLDivElement>, "draggable" | "onDragStart" | "onDragEnd">;

interface MemoRowProps {
  readonly group: WatchGroup;
  readonly editing: boolean;
  readonly drop?: HeadDrop;
  readonly dragProps?: MemoDragProps;
  readonly trailing?: ReactNode;
  readonly field?: ReactNode;
  readonly editOnPress?: boolean;
  readonly onEdit: () => void;
  readonly onMenu: (x: number, y: number, trigger: HTMLElement) => void;
  readonly onRemove: () => void;
  readonly onStep: (step: -1 | 1) => void;
}

const MEMO_ROW_ACTION_IDS = ["watchMoveUp", "watchMoveDown", "watchRemove"] as const;

const isKeyboardActivation = (e: React.MouseEvent): boolean => e.detail === 0;

export function memoTitle(group: WatchGroup): string {
  const base = group.name !== ""
    ? `메모 ${group.name}`
    : (() => {
        const icon = group.icon === undefined ? null : memoIconLabel(group.icon);
        return icon === null ? "메모" : `메모 ${icon} 아이콘`;
      })();
  const color = group.color === undefined ? null : memoColorLabel(group.color);
  return color === null ? base : `${base}, ${color} 배경`;
}

export function MemoRow({ group, editing, drop, dragProps, trailing, field, editOnPress = false, onEdit, onMenu, onRemove, onStep }: MemoRowProps) {
  const mode = useThemeMode();
  useMemoIconCatalog(group.icon !== undefined);
  const hasContent = group.name !== "" || group.icon !== undefined;
  const paint = computeMemoRowPaint({
    color: group.color,
    opacity: group.opacity,
    effect: group.effect,
    iconTint: group.iconTint,
    mode,
    hasContent,
  });
  const dropActive = drop !== undefined && drop.state !== "idle";
  const keyShortcuts = `${ariaShortcutsOf(useActionKeys(), MEMO_ROW_ACTION_IDS)} Shift+F10`.trim();
  const main = (from: HTMLElement) => from.querySelector<HTMLElement>("[data-memo]") ?? from;
  const content = (
    <>
      <MemoIcon icon={group.icon} color={paint.iconColor} />
      {group.name !== "" && <span className="watch-memo-text">{group.name}</span>}
    </>
  );

  return (
    <div
      {...(field === undefined ? dragProps : {})}
      data-memo-row=""
      data-memo-color={paint.color}
      data-memo-effect={paint.color === undefined ? undefined : paint.effect}
      data-memo-opacity={paint.color === undefined ? undefined : String(paint.opacity)}
      data-memo-icon-tint={paint.iconColor === undefined ? undefined : ""}
      data-editing={editing ? "" : undefined}
      data-drop-state={dropActive ? drop.state : undefined}
      className="watch-memo"
      style={dropActive ? undefined : paint.rowStyle}
      onDragEnter={drop?.over}
      onDragOver={drop?.over}
      onDragLeave={drop?.leave}
      onDrop={drop?.drop}
      onContextMenu={(e) => {
        if (field !== undefined) return;
        e.preventDefault();
        e.stopPropagation();
        onMenu(e.clientX, e.clientY, main(e.currentTarget));
      }}
    >
      {field !== undefined ? (
        <span className="watch-memo-main"><MemoIcon icon={group.icon} color={paint.iconColor} />{field}</span>
      ) : <button
        type="button"
        data-memo=""
        className="watch-memo-main"
        aria-label={memoTitle(group)}
        aria-haspopup="dialog"
        aria-expanded={editing}
        aria-keyshortcuts={keyShortcuts}
        title={group.name === "" ? undefined : group.name}
        onClick={(e) => {
          if (editOnPress || isKeyboardActivation(e)) onEdit();
        }}
        onKeyDown={(e) => {
          if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
            e.preventDefault();
            const box = e.currentTarget.getBoundingClientRect();
            onMenu(box.x, box.bottom, e.currentTarget);
            return;
          }
          const act = matchWatchRowHotkey(e, currentActionKeys());
          if (act === "remove") {
            e.preventDefault();
            onRemove();
          } else if (act === "moveUp" || act === "moveDown") {
            e.preventDefault();
            e.stopPropagation();
            onStep(act === "moveUp" ? -1 : 1);
          }
        }}
      >
        {paint.chipStyle !== undefined ? (
          <span className="watch-memo-chip" style={paint.chipStyle}>{content}</span>
        ) : (
          content
        )}
      </button>}
      {drop !== undefined && drop.note !== null && <span className="watch-memo-note" data-tone={drop.note.tone}>{drop.note.text}</span>}
      {trailing}
    </div>
  );
}
