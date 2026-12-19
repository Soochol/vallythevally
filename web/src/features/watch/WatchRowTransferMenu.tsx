import { type CSSProperties, type RefObject, useState } from "react";
import type { WatchRowRef } from "../../lib/watchlist";
import { ArrowIcon, CopyIcon, PlusIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { sendWatchRowToList, sendWatchRowToNewList, type WatchRowDrop } from "./watchlistEdits";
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
        const orderedLists = [
          ...matchedLists.filter((list) => list.id === fromListId),
          ...matchedLists.filter((list) => list.id !== fromListId),
        ];
        return [
          ...orderedLists.map((list): MenuItem => {
            if (list.id === fromListId) {
              return { kind: "action", label: list.name, disabled: true, hint: "지금 목록", onSelect: () => {} };
            }
            if (list.symbols.includes(row.code)) {
              return how === "copy"
                ? { kind: "action", label: list.name, disabled: true, hint: "이미 있음", onSelect: () => {} }
                : {
                    kind: "action",
                    label: list.name,
                    hint: "이미 있음 · 여기서 빠짐",
                    onSelect: () => sendWatchRowToList(fromListId, row, list.id, "move", name),
                  };
            }
            return {
              kind: "action",
              label: list.name,
              hint: String(list.symbols.length),
              onSelect: () => sendWatchRowToList(fromListId, row, list.id, how, name),
            };
          }),
          ...(offer !== null ? [
            ...(orderedLists.length > 0 ? [{ kind: "separator" } satisfies MenuItem] : []),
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
