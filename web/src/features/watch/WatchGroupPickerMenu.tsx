import { type CSSProperties, type RefObject, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import { groupNameProblem, listNameFrom, MAX_WATCH_GROUPS, ungrouped } from "../../lib/watchlist";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { activeWatchlist, useWatchlistStore } from "../../stores/watchlist";
import { CloseIcon, PlusIcon } from "../icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { sendToNewWatchGroup, sendToWatchlistGroup } from "../screener/resultActions";
import { setCollapsed } from "./groupActions";
import { removalUndo } from "./removalUndo";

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

function uniqueGroupName(list: Watchlist, base: string): string {
  return listNameFrom(list.groups.map((g) => ({ id: g.id, name: g.name, symbols: g.symbols, groups: [] })), base);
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
  return (
    <div className="flex flex-none flex-col gap-1 pb-1">
      <div className="flex items-center gap-1 px-1 pt-0.5">
        {onBack && (
          <button
            type="button"
            aria-label="뒤로"
            onClick={onBack}
            className="grid h-6 w-6 flex-none place-items-center rounded-s text-m text-text-2 hover:bg-[var(--hover)] hover:text-text phone:h-9 phone:w-9"
          >
            ‹
          </button>
        )}
        <span className="min-w-0 flex-1 truncate px-1 text-xs font-[600] text-text-2">{title}</span>
      </div>
      {lists.length > 1 && (
        <div role="tablist" aria-label="관심종목 목록" className="flex items-center gap-1 overflow-x-auto px-1 pb-0.5">
          {lists.map((list) => {
            const selected = list.id === selectedListId;
            const groupCount = code ? list.groups.filter((g) => g.symbols.includes(code)).length : 0;
            const inList = code ? list.symbols.includes(code) : false;
            return (
              <button
                key={list.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => onSelectList(list.id)}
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
  style?: CSSProperties;
  className?: string;
  onBack?(): void;
  onAfterGroupAdd?(listId: string, groupId: string): void;
  onClose(restoreFocus: boolean): void;
}

export function WatchGroupPickerMenu({
  code,
  name,
  label,
  initialListId,
  root,
  style,
  className,
  onBack,
  onAfterGroupAdd,
  onClose,
}: WatchGroupPickerProps) {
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
  const inAnyGroup = targetList.groups.some((g) => g.symbols.includes(code));
  const inList = targetList.symbols.includes(code);
  const isUngrouped = inList && !inAnyGroup;
  const offersNewGroup = trimmed !== "" && !targetList.groups.some((g) => g.name === trimmed);
  const createProblem = targetList.groups.length >= MAX_WATCH_GROUPS
    ? `그룹은 ${MAX_WATCH_GROUPS}개까지입니다`
    : groupNameProblem(targetList, trimmed, null);

  const toggleGroup = (groupId: string, groupName: string, included: boolean) => {
    const store = useWatchlistStore.getState();
    const selection = useSelectionStore.getState();
    if (included) {
      const undo = removalUndo(store.removeRowWithUndo(targetList.id, { code, groupId }));
      const updated = useWatchlistStore.getState().lists.find((l) => l.id === targetList.id);
      const stillInGroup = updated?.groups.some((g) => g.symbols.includes(code)) ?? false;
      selection.showToast(
        stillInGroup ? `${groupName}에서 뺐습니다: ${name}` : `${groupName}에서 뺐습니다 (그룹 없음에 유지): ${name}`,
        undo ?? undefined,
      );
      return;
    }
    const { outcome, undo } = store.put(targetList.id, code, groupId);
    if (outcome === "added" || outcome === "joined") {
      setCollapsed(groupId, false);
      onAfterGroupAdd?.(targetList.id, groupId);
      selection.showToast(`${name} · ${groupName}에 넣었습니다`, removalUndo(undo) ?? undefined);
    }
  };

  const toggleUngrouped = () => {
    const store = useWatchlistStore.getState();
    const selection = useSelectionStore.getState();
    if (isUngrouped) {
      const undo = removalUndo(store.removeFromListWithUndo(targetList.id, code));
      selection.showToast(`${targetList.name}에서 뺐습니다: ${name}`, undo ?? undefined);
      return;
    }
    const { outcome, undo } = store.put(targetList.id, code, null);
    if (outcome === "added") {
      selection.showToast(`${targetList.name}에 넣었습니다: ${name}`, removalUndo(undo) ?? undefined);
    }
  };

  const createAndAdd = () => {
    if (createProblem !== null) return;
    const id = crypto.randomUUID();
    const { created, undo } = useWatchlistStore.getState().createGroupWithSymbols(targetList.id, id, trimmed, [code]);
    if (!created) return;
    setCollapsed(id, false);
    onAfterGroupAdd?.(targetList.id, id);
    setTyped("");
    useSelectionStore.getState().showToast(`${name} · '${trimmed}' 그룹에 넣었습니다`, removalUndo(undo) ?? undefined);
  };

  const removeFromList = () => {
    const undo = removalUndo(useWatchlistStore.getState().removeFromListWithUndo(targetList.id, code));
    if (undo) useSelectionStore.getState().showToast(`${targetList.name}에서 뺐습니다: ${name}`, undo);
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
        onSelect: () => toggleGroup(g.id, g.name, included),
      };
    }),
    ...(shown(NO_GROUP) ? [
      ...(matchedGroups.length > 0 ? [{ kind: "separator" } satisfies MenuItem] : []),
      {
        kind: "check",
        label: NO_GROUP,
        value: "",
        checked: isUngrouped,
        disabled: inAnyGroup,
        hint: inAnyGroup ? "다른 그룹에 속함" : `${ungrouped(targetList).length}`,
        onSelect: toggleUngrouped,
      } satisfies MenuItem,
    ] : []),
    ...(offersNewGroup ? [
      { kind: "separator" } satisfies MenuItem,
      {
        kind: "action",
        icon: <PlusIcon />,
        label: `'${trimmed}' 새 그룹 만들고 넣기`,
        disabled: createProblem !== null,
        hint: createProblem ?? undefined,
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
        onSelect: removeFromList,
      } satisfies MenuItem,
    ] : []),
  ];

  return (
    <Menu
      label={label}
      root={root}
      style={{ ...style, minWidth: Math.max(248, Number(style?.minWidth) || 0) }}
      className={`max-h-[min(64dvh,420px)] max-w-[calc(100vw-16px)] overflow-auto ${className ?? ""}`}
      header={
        <PickerHeader
          title={`${name} · 그룹 선택`}
          lists={lists}
          selectedListId={targetList.id}
          code={code}
          onBack={onBack}
          onSelectList={(id) => {
            setSelectedListId(id);
            setTyped("");
          }}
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
  const lists = useWatchlistStore((s) => s.lists);
  const activeId = useUiStore((s) => s.prefs.activeWatchlistId);
  const defaultList = activeWatchlist(lists, activeId);
  const [selectedListId, setSelectedListId] = useState(defaultList.id);
  const [typed, setTyped] = useState("");
  const targetList = lists.find((l) => l.id === selectedListId) ?? defaultList;
  const trimmed = typed.trim();
  const needle = trimmed.toLocaleLowerCase();
  const shown = (text: string) => text.toLocaleLowerCase().includes(needle);
  const matchedGroups = targetList.groups.filter((g) => shown(g.name));
  const freshInList = codes.filter((c) => !targetList.symbols.includes(c)).length;
  const candidateName = trimmed !== ""
    ? (targetList.groups.some((g) => g.name === trimmed) ? null : trimmed)
    : (suggestedGroupName ? uniqueGroupName(targetList, suggestedGroupName) : null);
  const createProblem = candidateName === null
    ? null
    : targetList.groups.length >= MAX_WATCH_GROUPS
      ? `그룹은 ${MAX_WATCH_GROUPS}개까지입니다`
      : groupNameProblem(targetList, candidateName, null);

  const items: MenuItem[] = [
    ...matchedGroups.map((g): MenuItem => {
      const fresh = codes.filter((c) => !g.symbols.includes(c)).length;
      return {
        kind: "action",
        label: g.name,
        disabled: fresh === 0,
        hint: fresh === 0 ? "모두 있음" : `+${fresh.toLocaleString("ko-KR")}`,
        onSelect: () => sendToWatchlistGroup(targetList.id, g.id, codes),
      };
    }),
    ...(shown(NO_GROUP) ? [
      ...(matchedGroups.length > 0 ? [{ kind: "separator" } satisfies MenuItem] : []),
      {
        kind: "action",
        label: NO_GROUP,
        disabled: freshInList === 0,
        hint: freshInList === 0 ? "모두 있음" : `+${freshInList.toLocaleString("ko-KR")}`,
        onSelect: () => sendToWatchlistGroup(targetList.id, null, codes),
      } satisfies MenuItem,
    ] : []),
    ...(candidateName !== null ? [
      { kind: "separator" } satisfies MenuItem,
      {
        kind: "action",
        icon: <PlusIcon />,
        label: `'${candidateName}' 새 그룹 만들고 보내기`,
        disabled: createProblem !== null,
        hint: createProblem ?? undefined,
        onSelect: () => sendToNewWatchGroup(targetList.id, candidateName, codes),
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
          title={`결과 ${codes.length.toLocaleString("ko-KR")}종목 보내기`}
          lists={lists}
          selectedListId={targetList.id}
          onBack={onBack}
          onSelectList={(id) => {
            setSelectedListId(id);
            setTyped("");
          }}
        />
      }
      filter={{ label: "보낼 그룹 찾기", placeholder: "그룹 찾기 또는 새 그룹 이름", value: typed, onChange: setTyped }}
      items={items}
      onClose={onClose}
    />
  );
}
