import { type CSSProperties, type RefObject, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import {
  allWatchlistSymbols,
  createList,
  MAX_WATCHLIST_NAME,
  MAX_WATCHLISTS,
  putSymbol,
  validateWatchlistName,
} from "../../lib/watchlist";
import { useWatchlistSymbolCap } from "../../stores/keyPresence";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlists, useWatchlistStore } from "../../stores/watchlist";
import { CloseIcon, PlusIcon } from "../../ui/icons";
import { watchlistCapToast } from "../../vault-client/directFeedCopy";
import { Menu, type MenuItem } from "../menu/Menu";
import { setCollapsed } from "./groupActions";
import { removeSymbolFromAllWatchlists, toggleWatchList } from "./membershipActions";
import { removalUndo } from "./removalUndo";

export function symbolMembershipHint(lists: readonly Watchlist[], code: SymbolCode): string {
  const matched = lists.filter((list) => list.symbols.includes(code));
  if (matched.length === 0) return "▸";
  return matched.length === 1 ? `${matched[0]!.name} ▸` : `${matched[0]!.name} 외 ${matched.length - 1} ▸`;
}

function PickerHeader({ title, onBack }: { title: string; onBack?: () => void }) {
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
  const cap = useWatchlistSymbolCap();
  const [typed, setTyped] = useState("");
  const trimmed = typed.trim();
  const needle = trimmed.toLocaleLowerCase();
  const matchedLists = lists.filter((list) => list.name.toLocaleLowerCase().includes(needle));
  const membershipCount = lists.filter((list) => list.symbols.includes(code)).length;
  const inAnyList = membershipCount > 0;
  const validation = validateWatchlistName(lists, trimmed);
  const offersNewList = trimmed !== "" && (validation.ok || validation.reason === "too_long");
  const problem = offersNewList
    ? lists.length >= MAX_WATCHLISTS
      ? `목록은 ${MAX_WATCHLISTS}개까지입니다`
      : !validation.ok && validation.reason === "too_long"
        ? `목록 이름은 ${MAX_WATCHLIST_NAME}자까지입니다`
        : null
    : null;

  const createAndAdd = () => {
    if (problem !== null || !validation.ok) return;
    const listId = crypto.randomUUID();
    const firstGroupId = crypto.randomUUID();
    let limitHit = false;
    const removal = useWatchlistStore.getState().editListsWithUndo((current) => {
      const created = createList(current, listId, validation.name, firstGroupId);
      if (created === null) return null;
      const target = created.at(-1)!;
      const added = putSymbol(target, code, firstGroupId, null, cap, cap === null ? undefined : allWatchlistSymbols(current));
      if (added.outcome === "limit") {
        limitHit = true;
        return null;
      }
      if (added.outcome !== "added" && added.outcome !== "joined") return null;
      return [...created.slice(0, -1), added.list];
    });
    const selection = useSelectionStore.getState();
    if (limitHit && cap !== null) {
      selection.showToast(watchlistCapToast(cap));
      return;
    }
    if (removal !== null) {
      setCollapsed(firstGroupId, false);
      selection.showToast(`${name} · '${validation.name}'에 넣었습니다`, removalUndo(removal) ?? undefined);
      setTyped("");
    }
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
        onSelect: () => toggleWatchList(list.id, code, name),
      };
    }),
    ...(offersNewList ? [
      { kind: "separator" } satisfies MenuItem,
      {
        kind: "action",
        icon: <PlusIcon />,
        label: `'${trimmed}' 목록 만들고 넣기`,
        disabled: problem !== null,
        hint: problem ?? undefined,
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
        onSelect: () => removeSymbolFromAllWatchlists(code, name),
      } satisfies MenuItem,
    ] : []),
  ];

  return (
    <Menu
      label={label}
      root={root}
      focusTarget={focusTarget}
      restoreFocus={restoreFocus}
      style={{ ...style, minWidth: Math.max(248, Number(style?.minWidth) || 0) }}
      className={`max-h-[min(64dvh,420px)] max-w-[calc(100vw-16px)] overflow-auto ${className ?? ""}`}
      header={
        <PickerHeader title={`${name} · 넣을 곳`} onBack={onBack} />
      }
      filter={{ label: "넣을 곳 찾기", placeholder: "찾기 또는 새 목록", value: typed, onChange: setTyped }}
      items={items}
      onClose={onClose}
    />
  );
}
