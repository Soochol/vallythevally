import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Watchlist } from "../../api/generated/Watchlist";
import {
  MAX_WATCH_GROUPS,
  MAX_WATCHLIST_NAME,
  MAX_WATCHLISTS,
  nameProblem,
  nextListName,
  WATCH_COLUMN_LABEL,
  WATCH_EXTRA_COLUMNS,
  type WatchExtraColumn,
  watchExtraColumns,
} from "../../lib/watchlist";
import type { WindowId } from "../../layout/kinds";
import { placeWatchGroups } from "../../layout/windows/watchGrid";
import { densitySpec } from "../../persist/density";
import { useWatchlistSymbolCap } from "../../stores/keyPresence";
import { useDensity, useUiStore } from "../../stores/ui";
import { chooseWatchlist, useWatchlistStore, useWindowWatchlist } from "../../stores/watchlist";
import { watchlistOverCapNotice } from "../../vault-client/directFeedCopy";
import { ChevronIcon, CloseIcon, CopyIcon, PlusIcon } from "../../ui/icons";
import { NARROW_HIDDEN } from "../list/NarrowHidden";
import { Menu, type MenuItem } from "../menu/Menu";
import { confirmAction } from "../overlay/Confirm";
import { useBeforeConnect } from "../status/beforeConnect";
import { type GroupNaming, startGroup } from "./groupActions";
import { duplicateWatchlistWithToast } from "./membershipActions";
import { openWatchSearch } from "./openWatchSearch";
import { useWatchFit } from "./useWatchFit";
import { WatchArrayControls } from "./WatchArrayControls";
import { WatchBoard } from "./WatchBoard";
import { watchBoardMetrics } from "./watchBoardLayout";
import { WatchColumnPicker } from "./WatchColumnPicker";
import { placeNewWatchGroup, useWatchGrid } from "./watchGridActions";

export function WatchPanel({ id }: { id: WindowId }) {
  const [naming, onNaming] = useState<string | null>(null);
  const board = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const list = useWindowWatchlist(id);
  const grid = useWatchGrid(id);
  const preferred = useUiStore((s) => s.prefs.watchColumns);
  const chosen = useMemo(() => watchExtraColumns(preferred), [preferred]);
  const spec = densitySpec(useDensity());
  const cap = useWatchlistSymbolCap();
  const fit = useWatchFit(probe, chosen, spec);
  const metrics = watchBoardMetrics(spec, fit.scrollbarPx, chosen.length > 0);
  const placement = useMemo(() => placeWatchGroups(grid, list.groups.map((group) => group.id)), [grid, list.groups]);
  const nameNewGroup = (groupId: string | null) => {
    if (groupId !== null) placeNewWatchGroup(id, list.id, groupId, null);
    onNaming(groupId);
  };
  return (
    <aside aria-label="관심종목" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WatchHead window={id} list={list} hidden={fit.hidden} onNaming={nameNewGroup}>
        <WatchArrayControls window={id} list={list} grid={grid} placement={placement} metrics={metrics} board={board} />
      </WatchHead>
      {cap !== null && list.symbols.length > cap && (
        <div role="status" data-testid="watchlist-over-cap" className="flex-none border-b border-line-subtle bg-[var(--warning-soft)] px-[var(--win-pad-x)] py-1 text-xs text-warning">
          {watchlistOverCapNotice(cap)}
        </div>
      )}
      <WatchBoard
        sender={id}
        list={list}
        shape={grid}
        placement={placement}
        naming={naming}
        onNaming={onNaming}
        fit={fit}
        metrics={metrics}
        boardRef={board}
        probeRef={probe}
      />
    </aside>
  );
}

type Naming = { kind: "create" } | { kind: "rename"; id: string };

function WatchHead({ window, list, hidden, children, onNaming }: { window: WindowId; list: Watchlist; hidden: readonly WatchExtraColumn[]; children: React.ReactNode; onNaming: GroupNaming["onNaming"] }) {
  const [naming, setNaming] = useState<Naming | null>(null);
  const offline = useBeforeConnect() !== null;
  const cap = useWatchlistSymbolCap();
  return (
    <div className="flex h-[var(--win-head-h)] flex-none items-center gap-[var(--ctrl-gap-s)] pl-[var(--win-pad-xs)] pr-[var(--win-gap)] phone:h-[52px]">
      <h2 className="sr-only">관심종목</h2>
      {naming ? (
        <NameInput window={window} naming={naming} onDone={() => setNaming(null)} />
      ) : (
        <>
          <ListMenu window={window} list={list} hidden={hidden} onName={setNaming} onNaming={onNaming} />
          {cap === null ? (
            <span className="flex-none text-[length:var(--ctrl-fs-s)] text-text-3">{list.symbols.length}종목</span>
          ) : (
            <span data-testid="watchlist-cap" className={`flex-none text-[length:var(--ctrl-fs-s)] ${list.symbols.length >= cap ? "text-warning" : "text-text-3"}`}>
              {list.symbols.length} / {cap}종목
            </span>
          )}
          {offline && <span className="min-w-0 shrink-[8] truncate pl-2 text-[length:var(--ctrl-fs-sub)] text-text-3">저장된 목록 · 시세 없음</span>}
          <span className="flex-1" />
          {children}
          <WatchColumnPicker hidden={hidden} />
          <button
            type="button"
            className="btn-ghost btn-sm h-[var(--ctl-s)] flex-none gap-1 text-[length:var(--ctrl-fs-s)] phone:h-11 phone:px-3"
            title={`${list.name}에 넣기 (종목 검색)`}
            aria-label="관심종목에 넣기"
            aria-haspopup="dialog"
            onClick={() => openWatchSearch(list)}
          >
            <span className="text-accent"><PlusIcon size={14} /></span>
            종목
          </button>
        </>
      )}
    </div>
  );
}

function ListMenu({ window, list, hidden, onName, onNaming }: { window: WindowId; list: Watchlist; hidden: readonly WatchExtraColumn[]; onName(n: Naming): void; onNaming: GroupNaming["onNaming"] }) {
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
    if (!await confirmAction(`${list.name} 목록과 그 안의 ${list.symbols.length}종목을 지웁니다. 되돌릴 수 없습니다`, { action: "목록 지우기", danger: true })) return;
    const i = lists.findIndex((l) => l.id === list.id);
    const next = lists[i - 1] ?? lists[i + 1];
    useWatchlistStore.getState().removeList(list.id);
    if (next) chooseWatchlist(window, next.id);
  };
  const ui = useUiStore.getState();
  const items: MenuItem[] = [
    { kind: "heading", label: "목록" },
    ...lists.map((l): MenuItem => ({ kind: "radio", label: l.name, hint: `${l.symbols.length}`, checked: l.id === list.id, onSelect: () => chooseWatchlist(window, l.id) })),
    { kind: "separator" },
    { kind: "action", label: "새 그룹", icon: <PlusIcon />, disabled: list.groups.length >= MAX_WATCH_GROUPS, onSelect: () => startGroup(list, onNaming) },
    { kind: "action", label: "새 목록", icon: <PlusIcon />, disabled: lists.length >= MAX_WATCHLISTS, onSelect: () => onName({ kind: "create" }) },
    { kind: "action", label: "이름 바꾸기", onSelect: () => onName({ kind: "rename", id: list.id }) },
    { kind: "action", label: "복제", icon: <CopyIcon />, disabled: lists.length >= MAX_WATCHLISTS || (cap !== null && list.symbols.length > cap), onSelect: () => duplicateWatchlistWithToast(list.id, window) },
    { kind: "separator" },
    { kind: "heading", label: "열" },
    ...WATCH_EXTRA_COLUMNS.map((c): MenuItem => ({ kind: "check", label: WATCH_COLUMN_LABEL[c], checked: columns.includes(c), hint: hidden.includes(c) ? NARROW_HIDDEN : undefined, onSelect: () => ui.toggleWatchColumn(c) })),
    { kind: "separator" },
    { kind: "action", label: "목록 지우기", danger: true, disabled: lists.length <= 1, onSelect: removeActive },
  ];
  return (
    <div ref={root} className="relative min-w-0">
      <button
        ref={button}
        type="button"
        className="tb-btn h-[var(--ctl-m)] min-w-0 max-w-full gap-1 px-[var(--ctrl-gap-s)] phone:h-11 phone:min-w-11"
        aria-label={`관심종목 목록: ${list.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="truncate text-[length:var(--ctrl-fs-m)] font-[600]">{list.name}</span>
        <ChevronIcon />
      </button>
      {open && <Menu label="관심종목 목록" items={items} onClose={close} root={root} className="absolute left-0 top-[calc(100%+4px)] max-h-[70vh] overflow-auto" />}
    </div>
  );
}

function NameInput({ window, naming, onDone }: { window: WindowId; naming: Naming; onDone(): void }) {
  const lists = useWatchlistStore((s) => s.lists);
  const self = naming.kind === "rename" ? naming.id : null;
  const [value, setValue] = useState(() => (naming.kind === "rename" ? (lists.find((l) => l.id === naming.id)?.name ?? "") : nextListName(lists)));
  const input = useRef<HTMLInputElement>(null);
  const problemId = useId();
  const problem = nameProblem(lists, value, self);
  useEffect(() => input.current?.select(), []);

  const commit = () => {
    if (problem !== null) return;
    const name = value.trim();
    if (naming.kind === "rename") useWatchlistStore.getState().rename(naming.id, name);
    else {
      const id = crypto.randomUUID();
      useWatchlistStore.getState().create(id, name);
      chooseWatchlist(window, id);
    }
    onDone();
  };
  return (
    <form
      className="relative flex min-w-0 flex-1 items-center gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        commit();
      }}
    >
      <input
        ref={input}
        aria-label={naming.kind === "create" ? "새 목록 이름" : "목록 이름"}
        aria-invalid={problem !== null}
        aria-describedby={problem ? problemId : undefined}
        maxLength={MAX_WATCHLIST_NAME}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.stopPropagation();
          onDone();
        }}
        className="h-[var(--ctl-m)] min-w-0 flex-1 rounded-s border border-line bg-surface px-2 text-m outline-none focus:border-accent aria-invalid:border-danger phone:h-11 phone:text-l"
      />
      <button type="submit" className="tb-btn h-7 text-s phone:h-11 phone:min-w-11" disabled={problem !== null}>
        {naming.kind === "create" ? "만들기" : "바꾸기"}
      </button>
      <button type="button" className="icon-btn phone:h-11 phone:w-11" aria-label="취소" onClick={onDone}>
        <CloseIcon />
      </button>
      {problem && (
        <p id={problemId} role="alert" className="absolute left-0 top-[calc(100%+6px)] z-[var(--z-pop)] rounded-m bg-overlay px-2 py-1 text-s text-danger shadow-[var(--shadow-s)]">
          {problem}
        </p>
      )}
    </form>
  );
}
