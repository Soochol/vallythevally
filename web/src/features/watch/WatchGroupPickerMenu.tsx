import { type CSSProperties, type RefObject, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import { newWatchlistOffer, type WatchRowRef } from "../../lib/watchlist";
import { useWatchlists } from "../../stores/watchlist";
import { ArrowIcon, CloseIcon, CopyIcon, PlusIcon } from "../../ui/icons";
import { useLayerEscape } from "../../ui/Popover";
import { Menu, type MenuItem } from "../menu/Menu";
import {
  putSymbolInNewWatchlist,
  removeSymbolFromAllWatchlists,
  sendWatchRowToList,
  sendWatchRowToNewList,
  toggleWatchList,
  type WatchRowDrop,
} from "./watchlistEdits";

export function symbolMembershipHint(lists: readonly Watchlist[], code: SymbolCode): string {
  const matched = lists.filter((list) => list.symbols.includes(code));
  if (matched.length === 0) return "▸";
  return matched.length === 1 ? `${matched[0]!.name} ▸` : `${matched[0]!.name} 외 ${matched.length - 1} ▸`;
}

function PickerHeader({ title, onBack, escapeBack }: { title: string; onBack?: () => void; escapeBack?: boolean }) {
  useLayerEscape(Boolean(escapeBack && onBack), () => {
    onBack?.();
  });
  return (
    <div className="flex flex-none items-center gap-1 px-1 pb-1 pt-0.5">
      {onBack && (
        <button
          type="button"
          aria-label="뒤로"
          onClick={onBack}
          className="grid h-6 w-6 flex-none place-items-center rounded-s text-m text-text-2 hover:bg-[var(--hover)] hover:text-text focus-visible:bg-[var(--hover)] focus-visible:text-text phone:h-9 phone:w-9"
        >
          ‹
        </button>
      )}
      <span className="min-w-0 flex-1 truncate px-1 text-xs font-[600] text-text-2">{title}</span>
    </div>
  );
}

interface WatchListPickerMenuProps {
  readonly label: string;
  readonly title: string;
  readonly filterLabel: string;
  readonly typed: string;
  readonly onTypedChange: (value: string) => void;
  readonly items: readonly MenuItem[];
  readonly root: RefObject<HTMLElement | null>;
  readonly focusTarget?: RefObject<HTMLElement | null>;
  readonly restoreFocus?: boolean;
  readonly style?: CSSProperties;
  readonly className?: string;
  readonly escapeBack?: boolean;
  readonly onBack?: () => void;
  readonly onClose: (restoreFocus: boolean) => void;
}

function WatchListPickerMenu({
  label,
  title,
  filterLabel,
  typed,
  onTypedChange,
  items,
  root,
  focusTarget,
  restoreFocus,
  style,
  className,
  escapeBack,
  onBack,
  onClose,
}: WatchListPickerMenuProps) {
  return (
    <Menu
      label={label}
      root={root}
      focusTarget={focusTarget}
      restoreFocus={restoreFocus}
      style={{ ...style, minWidth: Math.max(248, Number(style?.minWidth) || 0) }}
      className={`max-h-[min(64dvh,420px)] max-w-[calc(100vw-16px)] overflow-auto ${className ?? ""}`}
      header={<PickerHeader title={title} onBack={onBack} escapeBack={escapeBack} />}
      filter={{ label: filterLabel, placeholder: "찾기 또는 새 목록", value: typed, onChange: onTypedChange }}
      items={items}
      onClose={onClose}
    />
  );
}

interface WatchGroupPickerProps {
  code: SymbolCode;
  name: string;
  label: string;
  root: RefObject<HTMLElement | null>;
  focusTarget?: RefObject<HTMLElement | null>;
  restoreFocus?: boolean;
  style?: CSSProperties;
  className?: string;
  onBack?(): void;
  onClose(restoreFocus: boolean): void;
}

export function WatchGroupPickerMenu({
  code,
  name,
  label,
  root,
  focusTarget,
  restoreFocus,
  style,
  className,
  onBack,
  onClose,
}: WatchGroupPickerProps) {
  const lists = useWatchlists();
  const [typed, setTyped] = useState("");
  const trimmed = typed.trim();
  const needle = trimmed.toLocaleLowerCase();
  const matchedLists = lists.filter((list) => list.name.toLocaleLowerCase().includes(needle));
  const membershipCount = lists.filter((list) => list.symbols.includes(code)).length;
  const inAnyList = membershipCount > 0;
  const offer = newWatchlistOffer(lists, trimmed);

  const createAndAdd = () => {
    if (offer === null || !offer.ok) return;
    if (putSymbolInNewWatchlist(offer.name, { code, name })) setTyped("");
  };

  const items: MenuItem[] = [
    ...matchedLists.map((list): MenuItem => {
      const included = list.symbols.includes(code);
      const isLastChecked = included && membershipCount === 1;
      return {
        kind: "check",
        label: list.name,
        value: list.id,
        hint: isLastChecked ? "끄면 관심종목에서 빠짐" : `${list.symbols.length}`,
        checked: included,
        onSelect: () => toggleWatchList(list.id, { code, name }),
      };
    }),
    ...(offer !== null ? [
      { kind: "separator" } satisfies MenuItem,
      {
        kind: "action",
        icon: <PlusIcon />,
        label: `'${trimmed}' 목록 만들고 넣기`,
        disabled: !offer.ok,
        hint: offer.ok ? undefined : offer.problem,
        keepOpen: true,
        onSelect: createAndAdd,
      } satisfies MenuItem,
    ] : []),
    ...(inAnyList && trimmed === "" ? [
      { kind: "separator" } satisfies MenuItem,
      {
        kind: "action",
        icon: <CloseIcon />,
        label: "관심종목에서 완전히 빼기",
        danger: true,
        keepOpen: true,
        onSelect: () => removeSymbolFromAllWatchlists({ code, name }),
      } satisfies MenuItem,
    ] : []),
  ];

  return (
    <WatchListPickerMenu
      label={label}
      title={`${name} · 넣을 곳`}
      filterLabel="넣을 곳 찾기"
      typed={typed}
      onTypedChange={setTyped}
      items={items}
      root={root}
      focusTarget={focusTarget}
      restoreFocus={restoreFocus}
      style={style}
      className={className}
      onBack={onBack}
      onClose={onClose}
    />
  );
}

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
  const lists = useWatchlists();
  const [typed, setTyped] = useState("");
  const trimmed = typed.trim();
  const needle = trimmed.toLocaleLowerCase();
  const matchedLists = lists.filter((list) => list.name.toLocaleLowerCase().includes(needle));
  const orderedLists = [
    ...matchedLists.filter((list) => list.id === fromListId),
    ...matchedLists.filter((list) => list.id !== fromListId),
  ];
  const copy = TRANSFER_COPY[how];
  const offer = newWatchlistOffer(lists, trimmed);

  const items: MenuItem[] = [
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
              disabled: false,
              hint: "이미 있음 · 여기서 빠짐",
              onSelect: () => sendWatchRowToList(fromListId, row, list.id, "move", name),
            };
      }
      return {
        kind: "action",
        label: list.name,
        disabled: false,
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

  return (
    <WatchListPickerMenu
      label={`${name} ${copy.menuLabel}`}
      title={`${name} · ${copy.titleSuffix}`}
      filterLabel={copy.filterLabel}
      typed={typed}
      onTypedChange={setTyped}
      items={items}
      root={root}
      focusTarget={focusTarget}
      restoreFocus={restoreFocus}
      style={style}
      className={className}
      escapeBack
      onBack={onBack}
      onClose={onClose}
    />
  );
}
