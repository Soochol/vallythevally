import { type CSSProperties, type RefObject, useState } from "react";
import { isBlankMemo, type WatchRowRef } from "../../lib/watchlist";
import type { Watchlist } from "../../api/generated/Watchlist";
import { useWatchlists } from "../../stores/watchlist";
import { ArrowIcon, CopyIcon, PlusIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import type { SubmenuSlot } from "../menu/submenu";
import { ListSubmenu } from "./ListSubmenu";
import { memoTitle } from "./MemoRow";
import type { WatchMenuMark } from "./watchMenuPreview";
import { moveWatchRowToMemo, sendWatchRowToList, sendWatchRowToNewList, type WatchRowDrop } from "./watchlistEdits";
import { WatchListPickerMenu } from "./WatchGroupPickerMenu";

const TRANSFER_COPY: Record<
  WatchRowDrop,
  { readonly titleSuffix: string; readonly filterLabel: string; readonly menuLabel: string; readonly createVerb: string }
> = {
  move: {
    titleSuffix: "옮길 곳",
    filterLabel: "옮길 곳 찾기",
    menuLabel: "다른 목록으로 옮기기",
    createVerb: "옮기기",
  },
  copy: {
    titleSuffix: "복사할 곳",
    filterLabel: "복사할 곳 찾기",
    menuLabel: "다른 목록에 복사",
    createVerb: "복사",
  },
};

export function watchRowTransferMenuItems(onPick: (how: WatchRowDrop) => void): MenuItem[] {
  return [
    { kind: "action", label: "다른 목록으로 옮기기", icon: <ArrowIcon dir="right" />, hint: "▸", keepOpen: true, onSelect: () => onPick("move") },
    { kind: "action", label: "다른 목록에 복사", icon: <CopyIcon />, hint: "▸", keepOpen: true, onSelect: () => onPick("copy") },
  ];
}

function transferItems(lists: readonly Watchlist[], fromListId: string, row: WatchRowRef, name: string, how: WatchRowDrop): MenuItem[] {
  const ordered = [...lists.filter((list) => list.id === fromListId), ...lists.filter((list) => list.id !== fromListId)];
  return ordered.map((list): MenuItem => {
    const held = list.symbols.includes(row.code);
    const item = { kind: "action", label: list.name, glyph: "list" } as const;
    if (list.id === fromListId) return { ...item, disabled: true, hint: "지금 목록", onSelect: () => {} };
    if (held && how === "copy") return { ...item, disabled: true, hint: "이미 있음", onSelect: () => {} };
    return {
      ...item,
      hint: held ? "이미 있음 · 여기서 빠짐" : String(list.symbols.length),
      onSelect: () => sendWatchRowToList(fromListId, row, list.id, how, name),
    };
  });
}

interface TransferSource {
  readonly fromListId: string;
  readonly row: WatchRowRef;
  readonly name: string;
  readonly onMark: (mark: WatchMenuMark | null) => void;
}

export function watchRowMoveItem(source: TransferSource): MenuItem {
  return { kind: "action", label: "옮기기", glyph: "moveOut", icon: <ArrowIcon dir="right" />, hint: "▸", submenu: (slot) => <WatchRowMoveSubmenu {...source} slot={slot} />, onSelect: () => {} };
}

function WatchRowMoveSubmenu({ fromListId, row, name, slot, onMark }: TransferSource & { readonly slot: SubmenuSlot }) {
  const lists = useWatchlists();
  const memos = (lists.find((list) => list.id === fromListId)?.groups ?? []).filter((group) => !isBlankMemo(group) && group.id !== row.groupId);
  const others = lists.filter((list) => list.id !== fromListId);
  return (
    <ListSubmenu
      label={`${name} 옮기기`}
      newListLabel="새 목록으로 옮기기"
      slot={slot}
      onMark={(mark) => onMark(mark as WatchMenuMark | null)}
      items={[
        ...memos.map((memo): MenuItem => ({ kind: "action", label: memo.name || memoTitle(memo), glyph: "noteAdd", mark: `group:${memo.id}`, onSelect: () => moveWatchRowToMemo(fromListId, row, memo, name) })),
        ...(memos.length > 0 && others.length > 0 ? [{ kind: "separator" } satisfies MenuItem] : []),
        ...others.map((list): MenuItem => ({
          kind: "choices",
          label: list.name,
          glyph: "list",
          options: [
            { label: "옮기기", onSelect: () => sendWatchRowToList(fromListId, row, list.id, "move", name) },
            { label: "복사", disabled: list.symbols.includes(row.code), onSelect: () => sendWatchRowToList(fromListId, row, list.id, "copy", name) },
          ],
        })),
      ]}
      onCreate={(listName) => {
        const sent = sendWatchRowToNewList(fromListId, row, listName, "move", name);
        if (sent) slot.onClose(true);
        return sent;
      }}
    />
  );
}

interface WatchRowTransferMenuProps {
  readonly fromListId: string;
  readonly row: WatchRowRef;
  readonly name: string;
  readonly how: WatchRowDrop;
  readonly root: RefObject<HTMLElement | null>;
  readonly focusTarget?: RefObject<HTMLElement | null>;
  readonly restoreFocus?: boolean;
  readonly style?: CSSProperties;
  readonly className?: string;
  readonly onBack: () => void;
  readonly onClose: (restoreFocus: boolean) => void;
}

export function WatchRowTransferMenu({
  fromListId,
  row,
  name,
  how,
  root,
  focusTarget,
  restoreFocus,
  style,
  className,
  onBack,
  onClose,
}: WatchRowTransferMenuProps) {
  const copy = TRANSFER_COPY[how];
  return (
    <WatchListPickerMenu
      label={`${name} ${copy.menuLabel}`}
      title={`${name} · ${copy.titleSuffix}`}
      filterLabel={copy.filterLabel}
      root={root}
      focusTarget={focusTarget}
      restoreFocus={restoreFocus}
      style={style}
      className={className}
      escapeBack
      onBack={onBack}
      onClose={onClose}
      buildItems={({ matchedLists, trimmed, offer }) => {
        const listItems = transferItems(matchedLists, fromListId, row, name, how);
        return [
          ...listItems,
          ...(offer !== null ? [
            ...(listItems.length > 0 ? [{ kind: "separator" } satisfies MenuItem] : []),
            {
              kind: "action",
              icon: <PlusIcon />,
              label: `'${trimmed}' 목록 만들고 ${copy.createVerb}`,
              disabled: !offer.ok,
              hint: offer.ok ? undefined : offer.problem,
              onSelect: () => {
                if (offer.ok) sendWatchRowToNewList(fromListId, row, offer.name, how, name);
              },
            } satisfies MenuItem,
          ] : []),
        ];
      }}
    />
  );
}

interface WatchRowActionMenuProps {
  readonly menuIdentity: object;
  readonly fromListId: string;
  readonly row: WatchRowRef;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly root: RefObject<HTMLElement | null>;
  readonly focusTarget: RefObject<HTMLElement | null>;
  readonly className?: string;
  readonly pickerClassName?: string;
  readonly buildItems: (openTransfer: (how: WatchRowDrop) => void) => readonly MenuItem[];
  readonly onClose: (restoreFocus: boolean) => void;
}

export function WatchRowActionMenu({
  menuIdentity,
  fromListId,
  row,
  name,
  x,
  y,
  root,
  focusTarget,
  className,
  pickerClassName,
  buildItems,
  onClose,
}: WatchRowActionMenuProps) {
  const [transfer, setTransfer] = useState<{ readonly identity: object; readonly how: WatchRowDrop } | null>(null);
  const how = transfer?.identity === menuIdentity ? transfer.how : null;
  if (how !== null) {
    return (
      <WatchRowTransferMenu
        key={how}
        fromListId={fromListId}
        row={row}
        name={name}
        how={how}
        root={root}
        focusTarget={focusTarget}
        style={{ left: x, top: y }}
        className={pickerClassName}
        onBack={() => setTransfer(null)}
        onClose={onClose}
      />
    );
  }
  return (
    <Menu
      key="row"
      label={`${name} 행 동작`}
      root={root}
      focusTarget={focusTarget}
      style={{ left: x, top: y }}
      className={className}
      items={buildItems((picked) => setTransfer({ identity: menuIdentity, how: picked }))}
      onClose={onClose}
    />
  );
}
