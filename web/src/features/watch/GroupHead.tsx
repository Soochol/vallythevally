import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { Watchlist } from "../../api/generated/Watchlist";
import { type DropRefusal, groupNameProblem, MAX_WATCHLIST_NAME } from "../../lib/watchlist";
import type { WatchPlacement } from "../../layout/windows/watchGrid";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { ArrowIcon, ChevronIcon, CloseIcon, MoreIcon, PlusIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { DeleteGroupDialog } from "./DeleteGroupDialog";
import { type GroupNaming, setCollapsed } from "./groupActions";

const GROUP_HEAD = "sticky top-0 z-[var(--z-sticky)] flex h-[var(--row-h)] items-center gap-[var(--win-gap)] border-t border-[var(--line-subtle)] pl-1 pr-1 text-row-sub font-[600] text-text-2 phone:h-11 phone:pl-3";
type HeadDropState = "idle" | "accept" | "refuse";
const HEAD_FILL: Record<HeadDropState, string> = {
  idle: "watch-group-head-fill",
  accept: "bg-accent-soft shadow-[inset_0_0_0_1px_var(--accent)]",
  refuse: "bg-[color-mix(in_srgb,var(--danger)_15%,transparent)] shadow-[inset_0_0_0_1px_var(--danger)]",
};
export const REFUSAL_NOTE: Partial<Record<DropRefusal, string>> = { "already-in-group": "이미 있음" };

export type DropNoteTone = "danger" | "accent" | "muted";

export interface HeadDropNote {
  readonly text: string;
  readonly tone: DropNoteTone;
}

export interface HeadDrop {
  state: HeadDropState;
  note: HeadDropNote | null;
  over(e: React.DragEvent): void;
  leave(e: React.DragEvent): void;
  drop(e: React.DragEvent): void;
}

const COUNT_BADGE = "flex-none rounded-s bg-[var(--hover)] px-1 text-row-sub font-[500] leading-4 text-text-2";
const DROP_NOTE_TONE: Record<DropNoteTone, string> = {
  danger: "text-danger",
  accent: "text-accent",
  muted: "text-text-2",
};

function DropNote({ note }: { note: HeadDropNote | null }) {
  if (note === null) return null;
  return <span className={`flex-none text-xs font-[600] ${DROP_NOTE_TONE[note.tone]}`}>{note.text}</span>;
}

export interface GroupPlace {
  readonly cols: number;
  readonly cells: WatchPlacement;
  readonly cell: number;
  moveTo(cell: number): void;
  shift(step: -1 | 1): void;
  readonly hide: (() => void) | null;
}

interface GroupHeadProps {
  list: Watchlist;
  group: WatchGroup;
  collapsed: boolean;
  naming: boolean;
  onNaming: GroupNaming["onNaming"];
  drop: HeadDrop;
  dragProps: Pick<React.HTMLAttributes<HTMLDivElement>, "draggable" | "onDragStart" | "onDragEnd">;
  place: GroupPlace;
  panelId: string;
}

export function GroupHead({ list, group, collapsed, naming, onNaming, drop, dragProps, place, panelId }: GroupHeadProps) {
  if (naming) return <div className={`${GROUP_HEAD} ${HEAD_FILL.idle}`}><GroupNameInput list={list} group={group} onDone={() => onNaming(null)} /></div>;
  return (
    <div {...dragProps} data-drop-state={drop.state !== "idle" ? drop.state : undefined} className={`group/head ${GROUP_HEAD} ${HEAD_FILL[drop.state]}`} onDragOver={drop.over} onDragLeave={drop.leave} onDrop={drop.drop}>
      <button
        type="button"
        data-group-toggle=""
        className="flex h-full min-w-0 flex-1 items-center gap-1 text-left"
        aria-label={`${group.name} ${group.symbols.length}종목`}
        aria-expanded={!collapsed}
        aria-controls={collapsed || group.symbols.length === 0 ? undefined : panelId}
        onClick={() => setCollapsed(group.id, !collapsed)}
      >
        <span className={`grid flex-none place-items-center text-text transition-transform ${collapsed ? "-rotate-90" : ""}`}><ChevronIcon /></span>
        <span className="truncate">{group.name}</span>
        <span className={COUNT_BADGE}>{group.symbols.length}</span>
      </button>
      <DropNote note={drop.note} />
      <button
        type="button"
        className="icon-btn h-[var(--ctl-s)] w-[var(--ctl-s)] flex-none text-accent hover:text-accent opacity-0 group-focus-within/head:opacity-100 group-hover/head:opacity-100 [@media(hover:none)]:opacity-100 phone:h-11 phone:w-11 phone:opacity-100"
        title={`${group.name}에 종목 넣기`}
        aria-label={`${group.name}에 종목 넣기`}
        aria-haspopup="dialog"
        onClick={() => useSelectionStore.getState().openSearch("watch", { listId: list.id, groupId: group.id })}
      >
        <PlusIcon size={14} />
      </button>
      <GroupMenu list={list} group={group} place={place} onRename={() => onNaming(group.id)} />
    </div>
  );
}

function CellMap({ place, onPick }: { place: GroupPlace; onPick(cell: number): void }) {
  return (
    <div role="group" aria-label="칸으로 옮기기" className="watch-cell-map">
      <div className="ui-menu-heading">칸으로 옮기기</div>
      <div className="watch-cell-map-grid" style={{ "--watch-cols": place.cols } as React.CSSProperties}>
        {place.cells.map((groups, cell) => (
          <button
            key={cell}
            type="button"
            aria-label={`칸 ${cell + 1}`}
            aria-current={cell === place.cell || undefined}
            data-filled={groups.length > 0 ? "" : undefined}
            disabled={cell === place.cell}
            onClick={() => onPick(cell)}
          >
            {cell + 1}
          </button>
        ))}
      </div>
    </div>
  );
}

function GroupMenu({ list, group, place, onRename }: { list: Watchlist; group: WatchGroup; place: GroupPlace; onRename(): void }) {
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) button.current?.focus();
  }, []);
  const stacked = place.cells[place.cell] ?? [];
  const index = stacked.indexOf(group.id);
  const onlyGroup = list.groups.length <= 1;
  const items: MenuItem[] = [
    { kind: "action", label: "이름 바꾸기", onSelect: onRename },
    { kind: "action", label: "위로 옮기기", icon: <ArrowIcon dir="up" />, disabled: index <= 0, onSelect: () => place.shift(-1) },
    { kind: "action", label: "아래로 옮기기", icon: <ArrowIcon dir="down" />, disabled: index === stacked.length - 1, onSelect: () => place.shift(1) },
    { kind: "action", label: "이 창에서 숨기기", disabled: place.hide === null, onSelect: () => place.hide?.() },
    { kind: "separator" },
    {
      kind: "action",
      label: "그룹 지우기…",
      danger: true,
      disabled: onlyGroup,
      hint: onlyGroup ? "그룹이 하나 이상 필요합니다" : undefined,
      onSelect: () => setDeleting(true),
    },
  ];
  return (
    <div ref={root} className="flex-none">
      <button
        ref={button}
        type="button"
        className="icon-btn h-6 w-6 phone:h-11 phone:w-11"
        title="그룹 메뉴"
        aria-label={`${group.name} 그룹 메뉴`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <MoreIcon />
      </button>
      {open && <Menu label={`${group.name} 그룹 메뉴`} items={items} onClose={close} root={root} className="fixed overflow-auto" header={place.cells.length > 1 ? <CellMap place={place} onPick={(cell) => { setOpen(false); place.moveTo(cell); }} /> : undefined} />}
      {deleting && <DeleteGroupDialog list={list} group={group} onClose={() => setDeleting(false)} />}
    </div>
  );
}

function GroupNameInput({ list, group, onDone }: { list: Watchlist; group: WatchGroup; onDone(): void }) {
  const [value, setValue] = useState(group.name);
  const input = useRef<HTMLInputElement>(null);
  const problem = groupNameProblem(list, value, group.id);
  useEffect(() => input.current?.select(), []);
  const problemId = useId();
  return (
    <form
      className="relative flex min-w-0 flex-1 items-center gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (problem !== null) return;
        useWatchlistStore.getState().renameGroup(list.id, group.id, value.trim());
        onDone();
      }}
    >
      <input
        ref={input}
        autoFocus
        aria-label="그룹 이름"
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
        className="h-6 min-w-0 flex-1 rounded-s border border-line bg-surface px-2 text-s outline-none focus:border-accent aria-invalid:border-danger phone:h-11 phone:text-l"
      />
      <button type="submit" className="tb-btn h-6 text-s phone:h-11 phone:min-w-11" disabled={problem !== null}>
        바꾸기
      </button>
      <button type="button" className="icon-btn h-6 w-6 phone:h-11 phone:w-11" aria-label="취소" onClick={onDone}>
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
