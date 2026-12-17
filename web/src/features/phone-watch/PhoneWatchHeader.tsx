import { useCallback, useRef, useState } from "react";
import type { Watchlist } from "../../api/generated/Watchlist";
import {
  defaultPutGroup,
  WATCH_COLUMN_LABEL,
  WATCH_COLUMNS,
  WATCHLIST_TITLE,
} from "../../lib/watchlist";
import { useWatchlistSymbolCap } from "../../stores/keyPresence";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { ChevronIcon, PlusIcon, SearchIcon } from "../../ui/icons";
import { ShellAlertButton } from "../status/ShellAlertButton";
import { Menu, type MenuItem } from "../menu/Menu";

export interface PhoneWatchHeaderProps {
  readonly list: Watchlist;
  readonly editing: boolean;
  readonly onToggleEditing: () => void;
  readonly onOpenSearch: () => void;
}

export function putGroupForPhoneList(list: Watchlist): string {
  const target = useSelectionStore.getState().putTarget;
  const remembered = target?.listId === list.id ? target.groupId : null;
  return defaultPutGroup(list, remembered) ?? list.groups[0]!.id;
}

export function PhoneWatchHeader({
  list,
  editing,
  onToggleEditing,
  onOpenSearch,
}: PhoneWatchHeaderProps) {
  const openSearch = useSelectionStore((s) => s.openSearch);
  const cap = useWatchlistSymbolCap();

  return (
    <div className="phone-watch-head">
      <h2 className="sr-only">관심종목</h2>
      <PhoneWatchMenu />
      {cap !== null && (
        <span data-testid="phone-watchlist-cap" className={`flex-none text-xs ${list.symbols.length >= cap ? "text-warning" : "text-text-3"}`}>
          {list.symbols.length} / {cap}종목
        </span>
      )}
      <span className="flex-1" />
      <ShellAlertButton variant="phone" />
      <button
        type="button"
        className="phone-watch-add-btn"
        title="관심종목에 넣기 (종목 검색)"
        aria-label="관심종목에 넣기"
        aria-haspopup="dialog"
        onClick={() => openSearch("watch", { listId: list.id, groupId: putGroupForPhoneList(list) })}
      >
        <span className="text-accent">
          <PlusIcon size={14} />
        </span>
        <span>종목</span>
      </button>
      <button
        type="button"
        className="tb-btn phone-watch-edit-btn"
        aria-pressed={editing}
        onClick={onToggleEditing}
      >
        {editing ? "완료" : "편집"}
      </button>
      <button
        type="button"
        className="phone-shell-icon-btn"
        aria-label="종목 검색"
        onClick={onOpenSearch}
      >
        <SearchIcon size={20} />
      </button>
    </div>
  );
}

function PhoneWatchMenu() {
  const columns = useUiStore((s) => s.prefs.watchColumns);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) button.current?.focus();
  }, []);

  const ui = useUiStore.getState();
  const items: MenuItem[] = [
    { kind: "heading", label: "열" },
    ...WATCH_COLUMNS.map(
      (col): MenuItem => ({
        kind: "check",
        label: WATCH_COLUMN_LABEL[col],
        checked: columns.includes(col),
        onSelect: () => ui.toggleWatchColumn(col),
      }),
    ),
  ];

  return (
    <div ref={root} className="relative min-w-0">
      <button
        ref={button}
        type="button"
        className="tb-btn phone-watch-list-trigger"
        aria-label="관심종목 메뉴"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="truncate text-m font-[600]">{WATCHLIST_TITLE}</span>
        <ChevronIcon />
      </button>
      {open && (
        <Menu
          label="관심종목 메뉴"
          items={items}
          onClose={close}
          root={root}
          className="fixed max-h-[70vh] overflow-auto"
        />
      )}
    </div>
  );
}
