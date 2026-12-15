import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { Watchlist } from "../../api/generated/Watchlist";
import {
  defaultPutGroup,
  MAX_WATCH_GROUPS,
  MAX_WATCHLIST_NAME,
  MAX_WATCHLISTS,
  nameProblem,
  nextListName,
  WATCH_COLUMN_LABEL,
  WATCH_COLUMNS,
} from "../../lib/watchlist";
import { useWatchlistSymbolCap } from "../../stores/keyPresence";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { chooseWatchlist, useWatchlistStore } from "../../stores/watchlist";
import { watchlistCapToast } from "../../vault-client/directFeedCopy";
import { ChevronIcon, CloseIcon, CopyIcon, PlusIcon, SearchIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { confirmAction } from "../overlay/Confirm";
import { type GroupNaming, startGroup } from "../watch/groupActions";

type ListNaming = { readonly kind: "create" } | { readonly kind: "rename"; readonly id: string };

export interface PhoneWatchHeaderProps {
  readonly list: Watchlist;
  readonly editing: boolean;
  readonly onToggleEditing: () => void;
  readonly onNamingGroup: GroupNaming["onNaming"];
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
  onNamingGroup,
  onOpenSearch,
}: PhoneWatchHeaderProps) {
  const openSearch = useSelectionStore((s) => s.openSearch);
  const cap = useWatchlistSymbolCap();
  const [naming, setNaming] = useState<ListNaming | null>(null);

  return (
    <div className="phone-watch-head">
      <h2 className="sr-only">관심종목</h2>
      {naming ? (
        <PhoneListNameInput naming={naming} onDone={() => setNaming(null)} />
      ) : (
        <>
          <PhoneListMenu list={list} onName={setNaming} onNamingGroup={onNamingGroup} />
          {cap !== null && (
            <span data-testid="phone-watchlist-cap" className={`flex-none text-xs ${list.symbols.length >= cap ? "text-warning" : "text-text-3"}`}>
              {list.symbols.length} / {cap}종목
            </span>
          )}
          <span className="flex-1" />
          <button
            type="button"
            className="phone-watch-add-btn"
            title={`${list.name}에 넣기 (종목 검색)`}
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
        </>
      )}
    </div>
  );
}

function PhoneListMenu({
  list,
  onName,
  onNamingGroup,
}: {
  readonly list: Watchlist;
  readonly onName: (next: ListNaming) => void;
  readonly onNamingGroup: GroupNaming["onNaming"];
}) {
  const lists = useWatchlistStore((s) => s.lists);
  const columns = useUiStore((s) => s.prefs.watchColumns);
  const cap = useWatchlistSymbolCap();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) button.current?.focus();
  }, []);

  const removeActive = async () => {
    const ok = await confirmAction(
      `${list.name} 목록과 그 안의 ${list.symbols.length}종목을 지웁니다. 되돌릴 수 없습니다`,
      { action: "목록 지우기", danger: true },
    );
    if (!ok) return;
    const index = lists.findIndex((item) => item.id === list.id);
    const next = lists[index - 1] ?? lists[index + 1];
    useWatchlistStore.getState().removeList(list.id);
    if (next) chooseWatchlist(null, next.id);
  };

  const ui = useUiStore.getState();
  const items: MenuItem[] = [
    { kind: "heading", label: "목록" },
    ...lists.map(
      (item): MenuItem => ({
        kind: "radio",
        label: item.name,
        hint: `${item.symbols.length}`,
        checked: item.id === list.id,
        onSelect: () => chooseWatchlist(null, item.id),
      }),
    ),
    { kind: "separator" },
    {
      kind: "action",
      label: "새 그룹",
      icon: <PlusIcon />,
      disabled: list.groups.length >= MAX_WATCH_GROUPS,
      onSelect: () => startGroup(list, onNamingGroup),
    },
    {
      kind: "action",
      label: "새 목록",
      icon: <PlusIcon />,
      disabled: lists.length >= MAX_WATCHLISTS,
      onSelect: () => onName({ kind: "create" }),
    },
    {
      kind: "action",
      label: "이름 바꾸기",
      onSelect: () => onName({ kind: "rename", id: list.id }),
    },
    {
      kind: "action",
      label: "복제",
      icon: <CopyIcon />,
      disabled: lists.length >= MAX_WATCHLISTS || (cap !== null && list.symbols.length > cap),
      onSelect: () => {
        const id = crypto.randomUUID();
        const { blocked, cap: currentCap } = useWatchlistStore.getState().duplicate(list.id, id);
        if (blocked && currentCap !== null) {
          useSelectionStore.getState().showToast(watchlistCapToast(currentCap));
          return;
        }
        chooseWatchlist(null, id);
      },
    },
    { kind: "separator" },
    { kind: "heading", label: "열" },
    ...WATCH_COLUMNS.map(
      (col): MenuItem => ({
        kind: "check",
        label: WATCH_COLUMN_LABEL[col],
        checked: columns.includes(col),
        onSelect: () => ui.toggleWatchColumn(col),
      }),
    ),
    { kind: "separator" },
    {
      kind: "action",
      label: "목록 지우기",
      danger: true,
      disabled: lists.length <= 1,
      onSelect: () => void removeActive(),
    },
  ];

  return (
    <div ref={root} className="relative min-w-0">
      <button
        ref={button}
        type="button"
        className="tb-btn phone-watch-list-trigger"
        title="관심종목 목록과 열"
        aria-label={`관심종목 목록: ${list.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="truncate text-m font-[600]">{list.name}</span>
        <ChevronIcon />
      </button>
      {open && (
        <Menu
          label="관심종목 목록"
          items={items}
          onClose={close}
          root={root}
          className="fixed max-h-[70vh] overflow-auto"
        />
      )}
    </div>
  );
}

function PhoneListNameInput({
  naming,
  onDone,
}: {
  readonly naming: ListNaming;
  readonly onDone: () => void;
}) {
  const lists = useWatchlistStore((s) => s.lists);
  const self = naming.kind === "rename" ? naming.id : null;
  const [value, setValue] = useState(() =>
    naming.kind === "rename" ? (lists.find((item) => item.id === naming.id)?.name ?? "") : nextListName(lists),
  );
  const inputRef = useRef<HTMLInputElement>(null);
  const problemId = useId();
  const problem = nameProblem(lists, value, self);
  useEffect(() => inputRef.current?.select(), []);

  const commit = () => {
    if (problem !== null) return;
    const trimmed = value.trim();
    if (naming.kind === "rename") {
      useWatchlistStore.getState().rename(naming.id, trimmed);
    } else {
      const id = crypto.randomUUID();
      useWatchlistStore.getState().create(id, trimmed);
      chooseWatchlist(null, id);
    }
    onDone();
  };

  return (
    <form
      className="relative flex min-w-0 flex-1 items-center gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        commit();
      }}
    >
      <input
        ref={inputRef}
        aria-label={naming.kind === "create" ? "새 목록 이름" : "목록 이름"}
        aria-invalid={problem !== null}
        aria-describedby={problem ? problemId : undefined}
        maxLength={MAX_WATCHLIST_NAME}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          onDone();
        }}
        className="h-11 min-w-0 flex-1 rounded-s border border-line bg-surface px-2 text-l outline-none focus:border-accent aria-invalid:border-danger"
      />
      <button type="submit" className="tb-btn h-11 min-w-11 text-s" disabled={problem !== null}>
        {naming.kind === "create" ? "만들기" : "바꾸기"}
      </button>
      <button type="button" className="icon-btn h-11 w-11" aria-label="취소" onClick={onDone}>
        <CloseIcon />
      </button>
      {problem && (
        <p
          id={problemId}
          role="alert"
          className="absolute left-0 top-[calc(100%+6px)] z-[var(--z-pop)] rounded-s border border-line bg-surface px-2 py-1 text-s text-danger shadow-dialog"
        >
          {problem}
        </p>
      )}
    </form>
  );
}
