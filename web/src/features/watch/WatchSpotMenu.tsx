import type { RefObject } from "react";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { Watchlist } from "../../api/generated/Watchlist";
import { shortcutOf } from "../../lib/hotkeys";
import { useActionKeys } from "../../stores/ui";
import { PlusIcon, TrashIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { eraseMemo, insertMemoAboveMemo, insertMemoAtEnd, searchAboveMemo, searchAtEnd } from "./watchlistEdits";
import { memoTitle } from "./MemoRow";

export interface WatchSpotMenuState {
  readonly memoId: string | null;
  readonly cell: number;
  readonly x: number;
  readonly y: number;
}

interface WatchSpotMenuProps {
  readonly list: Watchlist;
  readonly memo: WatchGroup | null;
  readonly x: number;
  readonly y: number;
  readonly root: RefObject<HTMLElement | null>;
  readonly focusTarget: RefObject<HTMLElement | null>;
  readonly className?: string;
  readonly onEdit: (id: string | null) => void;
  readonly onClose: (restoreFocus: boolean) => void;
}

export function WatchSpotMenu({ list, memo, x, y, root, focusTarget, className = "", onEdit, onClose }: WatchSpotMenuProps) {
  const removeKey = shortcutOf(useActionKeys(), "watchRemove");
  const items: MenuItem[] = memo === null
    ? [
        { kind: "action", label: "종목 추가…", glyph: "plus", icon: <PlusIcon />, onSelect: () => searchAtEnd(list) },
        { kind: "action", label: "빈칸/메모 추가", glyph: "noteAdd", onSelect: () => onEdit(insertMemoAtEnd(list)) },
      ]
    : [
        { kind: "action", label: "위에 종목 추가…", glyph: "plus", icon: <PlusIcon />, onSelect: () => searchAboveMemo(list, memo) },
        { kind: "action", label: "위에 빈칸/메모 추가", glyph: "noteAdd", onSelect: () => onEdit(insertMemoAboveMemo(list, memo.id)) },
        { kind: "separator" },
        { kind: "action", label: "글자·배경색·아이콘 바꾸기", glyph: "pen", onSelect: () => onEdit(memo.id) },
        { kind: "separator" },
        { kind: "action", label: "빈칸/메모 지우기", glyph: "trash", icon: <TrashIcon />, hint: removeKey, danger: true, onSelect: () => eraseMemo(list, memo) },
      ];
  return (
    <Menu
      label={memo === null ? "빈 자리 메뉴" : `${memoTitle(memo)} 메뉴`}
      items={items}
      contextHead={{ title: memo === null ? list.name : memoTitle(memo) }}
      root={root}
      focusTarget={focusTarget}
      style={{ left: x, top: y }}
      className={`overflow-auto ${className}`}
      onClose={onClose}
    />
  );
}
