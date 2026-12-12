import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { Watchlist } from "../../api/generated/Watchlist";
import { direction, formatPercent } from "../../lib/format";
import { groupNameProblem, MAX_WATCHLIST_NAME } from "../../lib/watchlist";
import { quoteBook } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { ArrowIcon, ChevronIcon, CloseIcon, MoreIcon, PlusIcon } from "../../ui/icons";
import { DIRECTION_TEXT, stripSignPrefix } from "../list/listRow";
import { Menu, type MenuItem } from "../menu/Menu";
import { DeleteGroupDialog } from "../watch/DeleteGroupDialog";
import { type GroupNaming, setCollapsed } from "../watch/groupActions";
import { type GroupSummary, summarizeGroup } from "./model";

export interface PhoneWatchGroupHeadProps {
  readonly list: Watchlist;
  readonly group: WatchGroup;
  readonly collapsed: boolean;
  readonly naming: boolean;
  readonly onNaming: GroupNaming["onNaming"];
  readonly panelId: string;
}

function useGroupSummary(codes: readonly SymbolCode[]): GroupSummary {
  const cachedRef = useRef<GroupSummary>({ count: codes.length, avgChangeRate: null, direction: "flat" });
  const subscribe = useCallback(
    (listener: () => void) => {
      const unsubs = codes.map((code) => quoteBook.subscribe(code, listener));
      return () => {
        for (const unsub of unsubs) unsub();
      };
    },
    [codes],
  );

  const getSnapshot = useCallback((): GroupSummary => {
    const next = summarizeGroup(codes, (code) => quoteBook.get(code).quote);
    const prev = cachedRef.current;
    if (prev.count === next.count && prev.avgChangeRate === next.avgChangeRate && prev.direction === next.direction) {
      return prev;
    }
    cachedRef.current = next;
    return next;
  }, [codes]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function formatGroupAvgRate(avgRate: number): string {
  const dir = direction(avgRate);
  const magnitude = stripSignPrefix(formatPercent(avgRate));
  if (dir === "up") return `▲ ${magnitude}`;
  if (dir === "down") return `▼ ${magnitude}`;
  return magnitude;
}

export function PhoneWatchGroupHead({
  list,
  group,
  collapsed,
  naming,
  onNaming,
  panelId,
}: PhoneWatchGroupHeadProps) {
  const summary = useGroupSummary(group.symbols);

  if (naming) {
    return (
      <div className="phone-watch-group-head">
        <PhoneGroupNameInput list={list} group={group} onDone={() => onNaming(null)} />
      </div>
    );
  }

  return (
    <div className="phone-watch-group-head">
      <button
        type="button"
        className="phone-watch-group-toggle"
        aria-label={`${group.name} ${group.symbols.length}종목`}
        aria-expanded={!collapsed}
        aria-controls={collapsed || group.symbols.length === 0 ? undefined : panelId}
        onClick={() => setCollapsed(group.id, !collapsed)}
      >
        <span className="phone-watch-group-chevron" data-collapsed={collapsed ? "true" : "false"}>
          <ChevronIcon />
        </span>
        <span className="truncate font-[600]">{group.name}</span>
        <span className="phone-watch-group-count">{group.symbols.length}</span>
        {summary.avgChangeRate !== null && (
          <span
            aria-hidden="true"
            className={`phone-watch-group-rate num ${DIRECTION_TEXT[summary.direction]}`}
          >
            {formatGroupAvgRate(summary.avgChangeRate)}
          </span>
        )}
      </button>
      <button
        type="button"
        className="icon-btn h-11 w-11 flex-none text-accent hover:text-accent"
        title={`${group.name}에 종목 넣기`}
        aria-label={`${group.name}에 종목 넣기`}
        aria-haspopup="dialog"
        onClick={() => useSelectionStore.getState().openSearch("watch", { listId: list.id, groupId: group.id })}
      >
        <PlusIcon size={14} />
      </button>
      <PhoneGroupMenu list={list} group={group} onRename={() => onNaming(group.id)} />
    </div>
  );
}

function PhoneGroupMenu({
  list,
  group,
  onRename,
}: {
  readonly list: Watchlist;
  readonly group: WatchGroup;
  readonly onRename: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) button.current?.focus();
  }, []);
  const index = list.groups.findIndex((g) => g.id === group.id);
  const store = useWatchlistStore.getState();
  const onlyGroup = list.groups.length <= 1;

  const items: MenuItem[] = [
    { kind: "action", label: "이름 바꾸기", onSelect: onRename },
    {
      kind: "action",
      label: "위로 옮기기",
      icon: <ArrowIcon dir="up" />,
      disabled: index <= 0,
      onSelect: () => store.moveGroupBy(list.id, group.id, -1),
    },
    {
      kind: "action",
      label: "아래로 옮기기",
      icon: <ArrowIcon dir="down" />,
      disabled: index === list.groups.length - 1,
      onSelect: () => store.moveGroupBy(list.id, group.id, 1),
    },
    { kind: "separator" },
    {
      kind: "action",
      label: "그룹 지우기…",
      danger: true,
      disabled: onlyGroup,
      hint: onlyGroup ? "목록에는 그룹이 하나 이상 필요합니다" : undefined,
      onSelect: () => setDeleting(true),
    },
  ];

  return (
    <div ref={root} className="flex-none">
      <button
        ref={button}
        type="button"
        className="icon-btn h-11 w-11"
        title="그룹 메뉴"
        aria-label={`${group.name} 그룹 메뉴`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <MoreIcon />
      </button>
      {open && (
        <Menu
          label={`${group.name} 그룹 메뉴`}
          items={items}
          onClose={close}
          root={root}
          className="fixed overflow-auto"
        />
      )}
      {deleting && <DeleteGroupDialog list={list} group={group} onClose={() => setDeleting(false)} />}
    </div>
  );
}

function PhoneGroupNameInput({
  list,
  group,
  onDone,
}: {
  readonly list: Watchlist;
  readonly group: WatchGroup;
  readonly onDone: () => void;
}) {
  const [value, setValue] = useState(group.name);
  const inputRef = useRef<HTMLInputElement>(null);
  const problem = groupNameProblem(list, value, group.id);
  const problemId = useId();
  useEffect(() => inputRef.current?.select(), []);

  return (
    <form
      className="relative flex min-w-0 flex-1 items-center gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (problem !== null) return;
        useWatchlistStore.getState().renameGroup(list.id, group.id, value.trim());
        onDone();
      }}
    >
      <input
        ref={inputRef}
        autoFocus
        aria-label="그룹 이름"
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
        바꾸기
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
