import { type CSSProperties, type KeyboardEvent, type RefObject, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import { groupNameProblem, listNameFrom, MAX_WATCH_GROUPS, ungrouped } from "../../lib/watchlist";
import { useUiStore } from "../../stores/ui";
import { activeWatchlist, useWatchlistStore } from "../../stores/watchlist";
import { CloseIcon, PlusIcon } from "../icons";
import { Menu, type MenuItem } from "../menu/Menu";
import {
  createWatchGroupWithSymbol,
  removeSymbolFromWatchlist,
  sendSymbolsToNewWatchGroup,
  sendSymbolsToWatchGroup,
  toggleWatchGroup,
  toggleWatchUngrouped,
} from "./membershipActions";

const NO_GROUP = "그룹 없음";

export function symbolMembershipHint(lists: readonly Watchlist[], activeListId: string | null, code: SymbolCode): string {
  const primary = activeWatchlist(lists, activeListId);
  const candidates = [primary, ...lists.filter((l) => l.id !== primary.id)];
  for (const list of candidates) {
    const groups = list.groups.filter((g) => g.symbols.includes(code));
    if (groups.length === 1) return `${groups[0]!.name} ▸`;
    if (groups.length > 1) return `${groups[0]!.name} 외 ${groups.length - 1} ▸`;
  }
  if (candidates.some((list) => list.symbols.includes(code))) return `${NO_GROUP} ▸`;
  return "▸";
}

function useWatchPickerState(initialListId?: string | null) {
  const lists = useWatchlistStore((s) => s.lists);
  const activeId = useUiStore((s) => s.prefs.activeWatchlistId);
  const defaultList = activeWatchlist(lists, initialListId ?? activeId);
  const [selectedListId, setSelectedListId] = useState(defaultList.id);
  const [typed, setTyped] = useState("");
  const targetList = lists.find((l) => l.id === selectedListId) ?? defaultList;
  const trimmed = typed.trim();
  const needle = trimmed.toLocaleLowerCase();
  const shown = (text: string) => text.toLocaleLowerCase().includes(needle);
  const matchedGroups = targetList.groups.filter((g) => shown(g.name));
  const showUngrouped = shown(NO_GROUP);
  const createProblem = (name: string): string | null =>
    targetList.groups.length >= MAX_WATCH_GROUPS
      ? `그룹은 ${MAX_WATCH_GROUPS}개까지입니다`
      : groupNameProblem(targetList, name, null);
  const selectList = (id: string) => {
    setSelectedListId(id);
    setTyped("");
  };
  return { lists, targetList, typed, setTyped, trimmed, matchedGroups, showUngrouped, createProblem, selectList };
}

function PickerHeader({
  title,
  lists,
  selectedListId,
  code,
  onBack,
  onSelectList,
}: {
  title: string;
  lists: readonly Watchlist[];
  selectedListId: string;
  code?: SymbolCode;
  onBack?: () => void;
  onSelectList(id: string): void;
}) {
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const onTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = -1;
    if (e.key === "ArrowRight") next = (index + 1) % lists.length;
    else if (e.key === "ArrowLeft") next = (index - 1 + lists.length) % lists.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = lists.length - 1;
    if (next < 0) return;
    e.preventDefault();
    e.stopPropagation();
    const target = lists[next];
    if (!target) return;
    onSelectList(target.id);
    tabRefs.current[next]?.focus();
  };

  return (
    <div className="flex flex-none flex-col gap-1 pb-1">
      <div className="flex items-center gap-1 px-1 pt-0.5">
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
      {lists.length > 1 && (
        <div role="tablist" aria-label="관심종목 목록" className="flex items-center gap-1 overflow-x-auto px-1 pb-0.5">
          {lists.map((list, index) => {
            const selected = list.id === selectedListId;
            const groupCount = code ? list.groups.filter((g) => g.symbols.includes(code)).length : 0;
            const inList = code ? list.symbols.includes(code) : false;
            return (
              <button
                key={list.id}
                ref={(el) => { tabRefs.current[index] = el; }}
                type="button"
                role="tab"
                tabIndex={selected ? 0 : -1}
                aria-selected={selected}
                onClick={() => onSelectList(list.id)}
                onKeyDown={(e) => onTabKeyDown(e, index)}
                className={`inline-flex h-6 flex-none items-center gap-1 rounded-m border px-2 text-xs font-[600] phone:h-9 ${
                  selected
                    ? "border-[var(--accent)] bg-accent-soft text-accent"
                    : "border-line text-text-2 hover:bg-[var(--hover)] hover:text-text"
                }`}
              >
                {inList && <span aria-hidden="true" className="h-1.5 w-1.5 flex-none rounded-full bg-accent" />}
                <span className="max-w-[7rem] truncate">{list.name}</span>
                {groupCount > 0 && <span className="text-xs opacity-80">({groupCount})</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface WatchGroupPickerProps {
  code: SymbolCode;
  name: string;
  label: string;
  initialListId?: string | null;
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
  initialListId,
  root,
  focusTarget,
  restoreFocus,
  style,
  className,
  onBack,
  onClose,
}: WatchGroupPickerProps) {
  const { lists, targetList, typed, setTyped, trimmed, matchedGroups, showUngrouped, createProblem, selectList } = useWatchPickerState(initialListId);
  const inAnyGroup = targetList.groups.some((g) => g.symbols.includes(code));
  const inList = targetList.symbols.includes(code);
  const isUngrouped = inList && !inAnyGroup;
  const offersNewGroup = trimmed !== "" && !targetList.groups.some((g) => g.name === trimmed);
  const problem = offersNewGroup ? createProblem(trimmed) : null;

  const createAndAdd = () => {
    if (problem !== null) return;
    if (createWatchGroupWithSymbol(targetList.id, trimmed, code, name)) setTyped("");
  };

  const items: MenuItem[] = [
    ...matchedGroups.map((g): MenuItem => {
      const included = g.symbols.includes(code);
      return {
        kind: "check",
        label: g.name,
        value: g.id,
        hint: `${g.symbols.length}`,
        checked: included,
        onSelect: () => toggleWatchGroup(targetList.id, g.id, g.name, code, name, included),
      };
    }),
    ...(showUngrouped ? [
      ...(matchedGroups.length > 0 ? [{ kind: "separator" } satisfies MenuItem] : []),
      {
        kind: "check",
        label: NO_GROUP,
        value: "",
        checked: isUngrouped,
        disabled: inAnyGroup,
        hint: inAnyGroup ? "다른 그룹에 속함" : `${ungrouped(targetList).length}`,
        onSelect: () => toggleWatchUngrouped(targetList.id, targetList.name, code, name, isUngrouped),
      } satisfies MenuItem,
    ] : []),
    ...(offersNewGroup ? [
      { kind: "separator" } satisfies MenuItem,
      {
        kind: "action",
        icon: <PlusIcon />,
        label: `'${trimmed}' 새 그룹 만들고 넣기`,
        disabled: problem !== null,
        hint: problem ?? undefined,
        keepOpen: true,
        onSelect: createAndAdd,
      } satisfies MenuItem,
    ] : []),
    ...(inList && trimmed === "" ? [
      { kind: "separator" } satisfies MenuItem,
      {
        kind: "action",
        icon: <CloseIcon />,
        label: `${targetList.name}에서 완전히 빼기`,
        danger: true,
        keepOpen: true,
        onSelect: () => removeSymbolFromWatchlist(targetList.id, targetList.name, code, name),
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
        <PickerHeader
          title={`${name} · 그룹 선택`}
          lists={lists}
          selectedListId={targetList.id}
          code={code}
          onBack={onBack}
          onSelectList={selectList}
        />
      }
      filter={{ label: "그룹 찾기", placeholder: "그룹 찾기 또는 새 그룹 이름", value: typed, onChange: setTyped }}
      items={items}
      onClose={onClose}
    />
  );
}

interface WatchBulkGroupMenuProps {
  codes: readonly SymbolCode[];
  suggestedGroupName: string | null;
  root: RefObject<HTMLElement | null>;
  className?: string;
  onBack(): void;
  onClose(restoreFocus: boolean): void;
}

export function WatchBulkGroupMenu({ codes, suggestedGroupName, root, className, onBack, onClose }: WatchBulkGroupMenuProps) {
  const { lists, targetList, typed, setTyped, trimmed, matchedGroups, showUngrouped, createProblem, selectList } = useWatchPickerState();
  const uniqueCodes = useMemo(() => [...new Set(codes)], [codes]);
  const freshCounts = useMemo(() => {
    const listSet = new Set(targetList.symbols);
    let inListMissing = 0;
    for (const c of uniqueCodes) if (!listSet.has(c)) inListMissing += 1;
    const byGroup = new Map<string, number>();
    for (const g of targetList.groups) {
      const groupSet = new Set(g.symbols);
      let missing = 0;
      for (const c of uniqueCodes) if (!groupSet.has(c)) missing += 1;
      byGroup.set(g.id, missing);
    }
    return { inListMissing, byGroup };
  }, [targetList, uniqueCodes]);

  const candidateName = trimmed !== ""
    ? (targetList.groups.some((g) => g.name === trimmed) ? null : trimmed)
    : (suggestedGroupName ? listNameFrom(targetList.groups, suggestedGroupName) : null);
  const problem = candidateName === null ? null : createProblem(candidateName);

  const items: MenuItem[] = [
    ...matchedGroups.map((g): MenuItem => {
      const fresh = freshCounts.byGroup.get(g.id) ?? 0;
      return {
        kind: "action",
        label: g.name,
        disabled: fresh === 0,
        hint: fresh === 0 ? "모두 있음" : `+${fresh.toLocaleString("ko-KR")}`,
        onSelect: () => sendSymbolsToWatchGroup(targetList.id, g.id, uniqueCodes),
      };
    }),
    ...(showUngrouped ? [
      ...(matchedGroups.length > 0 ? [{ kind: "separator" } satisfies MenuItem] : []),
      {
        kind: "action",
        label: NO_GROUP,
        disabled: freshCounts.inListMissing === 0,
        hint: freshCounts.inListMissing === 0 ? "모두 있음" : `+${freshCounts.inListMissing.toLocaleString("ko-KR")}`,
        onSelect: () => sendSymbolsToWatchGroup(targetList.id, null, uniqueCodes),
      } satisfies MenuItem,
    ] : []),
    ...(candidateName !== null ? [
      { kind: "separator" } satisfies MenuItem,
      {
        kind: "action",
        icon: <PlusIcon />,
        label: `'${candidateName}' 새 그룹 만들고 보내기`,
        disabled: problem !== null,
        hint: problem ?? undefined,
        onSelect: () => sendSymbolsToNewWatchGroup(targetList.id, candidateName, uniqueCodes),
      } satisfies MenuItem,
    ] : []),
  ];

  return (
    <Menu
      label="결과를 관심종목 그룹으로 보내기"
      root={root}
      style={{ minWidth: 256 }}
      className={`max-h-[min(64dvh,420px)] max-w-[calc(100vw-16px)] overflow-auto ${className ?? ""}`}
      header={
        <PickerHeader
          title={`결과 ${uniqueCodes.length.toLocaleString("ko-KR")}종목 보내기`}
          lists={lists}
          selectedListId={targetList.id}
          onBack={onBack}
          onSelectList={selectList}
        />
      }
      filter={{ label: "보낼 그룹 찾기", placeholder: "그룹 찾기 또는 새 그룹 이름", value: typed, onChange: setTyped }}
      items={items}
      onClose={onClose}
    />
  );
}
