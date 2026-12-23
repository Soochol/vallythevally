import type { RefObject } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import { shortcutOf } from "../../lib/hotkeys";
import type { RowStep, WatchRowRef } from "../../lib/watchlist";
import { tradedQuoteOf } from "../../stores/quoteBook";
import { quoteBook } from "../../stores/realtime";
import { useActionKeys } from "../../stores/ui";
import { ArrowIcon, ChartIcon, CloseIcon, PlusIcon } from "../../ui/icons";
import { symbolRowMenuItems } from "../list/symbolRowMenu";
import { type MenuItem } from "../menu/Menu";
import type { PhoneStockContext } from "../phone-shell";
import { insertMemoAboveRow, removeWatchRow, searchAboveRow } from "../watch/watchlistEdits";
import { WatchRowActionMenu, watchRowTransferMenuItems } from "../watch/WatchRowTransferMenu";

export interface PhoneWatchRowMenuState {
  readonly row: WatchRowRef;
  readonly name: string;
  readonly x: number;
  readonly y: number;
}

export interface PhoneWatchRowMenuProps {
  readonly list: Watchlist;
  readonly listSymbols: readonly SymbolCode[];
  readonly menu: PhoneWatchRowMenuState;
  readonly canArrange: boolean;
  readonly root: RefObject<HTMLElement | null>;
  readonly focusTarget: RefObject<HTMLElement | null>;
  readonly onOpenStock: (
    symbol: string,
    options?: { readonly section?: string; readonly context?: PhoneStockContext },
  ) => void;
  readonly onMoveRow: (row: WatchRowRef, step: RowStep) => void;
  readonly onEditMemo: (id: string | null) => void;
  readonly onClose: (restoreFocus: boolean) => void;
}

export function PhoneWatchRowMenu({
  list,
  listSymbols,
  menu,
  canArrange,
  root,
  focusTarget,
  onOpenStock,
  onMoveRow,
  onEditMemo,
  onClose,
}: PhoneWatchRowMenuProps) {
  const { row, name } = menu;
  const { code } = row;
  const symbols = list.groups.find((group) => group.id === row.groupId)?.symbols ?? [];
  const index = symbols.indexOf(code);
  const first = index === 0 && list.groups[0]?.id === row.groupId;
  const last = index === symbols.length - 1 && list.groups.at(-1)?.id === row.groupId;
  const multiMembership = list.groups.filter((group) => group.symbols.includes(code)).length > 1;

  const openStock = () => {
    const quote = tradedQuoteOf(quoteBook.get(code));
    onOpenStock(code, {
      context: {
        listSymbols,
        previewName: name,
        previewPrice: quote?.price,
        previewChangeRate: quote?.changeRate,
      },
    });
  };

  const common = symbolRowMenuItems({ name, code });
  const removeKey = shortcutOf(useActionKeys(), "watchRemove");

  return (
    <WatchRowActionMenu
      menuIdentity={menu}
      fromListId={list.id}
      row={row}
      name={name}
      x={menu.x}
      y={menu.y}
      root={root}
      focusTarget={focusTarget}
      className="fixed overflow-auto"
      pickerClassName="fixed"
      buildItems={(openTransfer) => [
        common.heading,
        { kind: "action", label: "이 칸에 열기", icon: <ChartIcon />, hint: "↵", onSelect: openStock },
        { kind: "separator" },
        ...(canArrange
          ? [
              { kind: "action", label: "위에 종목 추가…", icon: <PlusIcon />, onSelect: () => searchAboveRow(list, row, name) },
              { kind: "action", label: "위에 빈칸/메모 추가", onSelect: () => onEditMemo(insertMemoAboveRow(list, row)) },
              { kind: "separator" },
              { kind: "action", label: "맨 위로", icon: <ArrowIcon dir="up" />, disabled: first, onSelect: () => onMoveRow(row, "top") },
              { kind: "action", label: "위로 옮기기", icon: <ArrowIcon dir="up" />, disabled: first, onSelect: () => onMoveRow(row, -1) },
              { kind: "action", label: "아래로 옮기기", icon: <ArrowIcon dir="down" />, disabled: last, onSelect: () => onMoveRow(row, 1) },
            ] satisfies MenuItem[]
          : []),
        ...watchRowTransferMenuItems(openTransfer),
        common.copyCode,
        { kind: "separator" },
        ...(multiMembership
          ? [
              {
                kind: "action",
                label: "여기서만 빼기",
                icon: <CloseIcon />,
                hint: removeKey,
                onSelect: () => removeWatchRow(list, row, name),
              } satisfies MenuItem,
            ]
          : []),
        {
          kind: "action",
          label: "관심종목에서 빼기",
          icon: <CloseIcon />,
          hint: multiMembership ? "모든 자리" : removeKey,
          danger: true,
          onSelect: () => removeWatchRow(list, row, name, true),
        },
      ]}
      onClose={onClose}
    />
  );
}
