import type { ReactNode, RefObject } from "react";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { Watchlist } from "../../api/generated/Watchlist";
import { PlusIcon, TrashIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { eraseMemo, insertMemoAboveMemo, insertMemoAtEnd, searchAboveMemo, searchAtEnd, type WatchCellRef } from "./memoActions";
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
  readonly at: WatchCellRef;
  readonly x: number;
  readonly y: number;
  readonly root: RefObject<HTMLElement | null>;
  readonly focusTarget: RefObject<HTMLElement | null>;
  readonly header?: ReactNode;
  readonly className?: string;
  readonly onHide?: (() => void) | null;
  readonly onEdit: (id: string | null) => void;
  readonly onClose: (restoreFocus: boolean) => void;
}

export function WatchSpotMenu({ list, memo, at, x, y, root, focusTarget, header, className = "", onHide, onEdit, onClose }: WatchSpotMenuProps) {
  const items: MenuItem[] = memo === null
    ? [
        { kind: "action", label: "종목 추가…", icon: <PlusIcon />, onSelect: () => searchAtEnd(list, at) },
        { kind: "action", label: "빈칸/메모 추가", onSelect: () => onEdit(insertMemoAtEnd(list, at)) },
      ]
    : [
        { kind: "action", label: "위에 종목 추가…", icon: <PlusIcon />, onSelect: () => searchAboveMemo(list, at, memo) },
        { kind: "action", label: "위에 빈칸/메모 추가", onSelect: () => onEdit(insertMemoAboveMemo(list, at, memo.id)) },
        { kind: "separator" },
        { kind: "action", label: "글자·아이콘 바꾸기", onSelect: () => onEdit(memo.id) },
        ...(onHide === undefined ? [] : [{ kind: "action", label: "이 창에서 숨기기", disabled: onHide === null, onSelect: () => onHide?.() } satisfies MenuItem]),
        { kind: "separator" },
        { kind: "action", label: "빈칸/메모 지우기", icon: <TrashIcon />, hint: "Del", danger: true, onSelect: () => eraseMemo(list, at, memo) },
      ];
  return (
    <Menu
      label={memo === null ? "빈 자리 메뉴" : `${memoTitle(memo)} 메뉴`}
      items={items}
      root={root}
      focusTarget={focusTarget}
      style={{ left: x, top: y }}
      className={`overflow-auto ${className}`}
      header={header}
      onClose={onClose}
    />
  );
}
