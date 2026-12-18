import type { RefObject } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import { shortcutOf } from "../../lib/hotkeys";
import type { RowStep, WatchRowRef } from "../../lib/watchlist";
import { quoteBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useActionKeys } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { ArrowIcon, ChartIcon, CloseIcon, PlusIcon } from "../../ui/icons";
import { symbolRowMenuItems } from "../list/symbolRowMenu";
import { Menu, type MenuItem } from "../menu/Menu";
import type { PhoneStockContext } from "../phone-shell";
import { insertMemoAboveRow, searchAboveRow } from "../watch/memoActions";
import { removeSymbolFromWatchlist } from "../watch/membershipActions";
import { removalUndo } from "../watch/removalUndo";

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

export function removePhoneWatchRow(list: Watchlist, row: WatchRowRef, name: string, wholeList = false): void {
  if (wholeList) {
    removeSymbolFromWatchlist(list.id, row.code, name);
    return;
  }
  const undo = removalUndo(useWatchlistStore.getState().removeRowWithUndo(list.id, row));
  if (!undo) return;
  const updated = useWatchlistStore.getState().lists.find((item) => item.id === list.id);
  const stillInGroup = updated?.groups.some((group) => group.symbols.includes(row.code)) ?? false;
  const place = list.groups.find((group) => group.id === row.groupId)?.name || "이 자리";
  useSelectionStore.getState().showToast(
    stillInGroup ? `${place}에서 뺐습니다: ${name}` : `관심종목에서 뺐습니다: ${name}`,
    undo,
  );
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
    const quote = quoteBook.get(code).quote;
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
  const items: MenuItem[] = [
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
    common.copyCode,
    { kind: "separator" },
    ...(multiMembership
      ? [
          {
            kind: "action",
            label: "여기서만 빼기",
            icon: <CloseIcon />,
            hint: removeKey,
            onSelect: () => removePhoneWatchRow(list, row, name),
          } satisfies MenuItem,
        ]
      : []),
    {
      kind: "action",
      label: "관심종목에서 빼기",
      icon: <CloseIcon />,
      hint: multiMembership ? "모든 자리" : removeKey,
      danger: true,
      onSelect: () => removePhoneWatchRow(list, row, name, true),
    },
  ];

  return (
    <Menu
      label={`${name} 행 동작`}
      root={root}
      focusTarget={focusTarget}
      style={{ left: menu.x, top: menu.y }}
      className="fixed overflow-auto"
      items={items}
      onClose={onClose}
    />
  );
}
