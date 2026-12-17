import { type RefObject, useCallback, useRef, useState } from "react";
import type { Watchlist } from "../../api/generated/Watchlist";
import {
  createList,
  defaultPutGroup,
  MAX_WATCHLIST_NAME,
  MAX_WATCHLISTS,
  validateWatchlistName,
} from "../../lib/watchlist";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlists, useWatchlistStore } from "../../stores/watchlist";
import { ChevronIcon, PlusIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";

export function PutTargetPill({ list, above, pillRef, onType, onBack }: { list: Watchlist; above?: string; pillRef: RefObject<HTMLButtonElement | null>; onType(char: string): void; onBack(): void }) {
  const lists = useWatchlists();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    setTyped("");
    if (restoreFocus) pillRef.current?.focus();
  }, [pillRef]);
  const choose = (target: Watchlist) => {
    useSelectionStore.getState().setPutTarget({ listId: target.id, groupId: defaultPutGroup(target) ?? target.groups[0]!.id });
  };
  const name = typed.trim();
  const needle = name.toLocaleLowerCase();
  const shown = (label: string) => label.toLocaleLowerCase().includes(needle);
  const validation = validateWatchlistName(lists, name);
  const offersNewList = name !== "" && (validation.ok || validation.reason === "too_long");
  const problem = offersNewList
    ? lists.length >= MAX_WATCHLISTS
      ? `목록은 ${MAX_WATCHLISTS}개까지입니다`
      : !validation.ok && validation.reason === "too_long"
        ? `목록 이름은 ${MAX_WATCHLIST_NAME}자까지입니다`
        : null
    : null;
  const radioItems = lists.filter((candidate) => shown(candidate.name)).map((candidate): MenuItem => ({
    kind: "radio",
    label: candidate.name,
    value: candidate.id,
    hint: `${candidate.symbols.length}`,
    checked: above === undefined && candidate.id === list.id,
    onSelect: () => choose(candidate),
  }));
  const items: MenuItem[] = [
    ...radioItems,
    ...(offersNewList ? [
      ...(radioItems.length > 0 ? [{ kind: "separator" } satisfies MenuItem] : []),
      {
        kind: "action",
        icon: <PlusIcon />,
        label: `'${name}' 목록 만들고 넣을 곳으로`,
        disabled: problem !== null,
        hint: problem ?? undefined,
        onSelect: () => {
          if (!validation.ok) return;
          const listId = crypto.randomUUID();
          const firstGroupId = crypto.randomUUID();
          const removal = useWatchlistStore.getState().editListsWithUndo((current) => createList(current, listId, validation.name, firstGroupId));
          if (removal !== null) {
            useSelectionStore.getState().setPutTarget({ listId, groupId: firstGroupId });
          }
        },
      } satisfies MenuItem,
    ] : []),
  ];
  const shownName = above === undefined ? list.name : `${list.name} · ${above} 위`;
  return <div ref={root} className="min-w-0 flex-none">
    <button ref={pillRef} type="button" aria-label={`넣을 곳: ${shownName}`} aria-haspopup="menu" aria-expanded={open} title="넣을 곳 바꾸기 (Tab)"
      onClick={() => setOpen((o) => !o)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setOpen(true);
        } else if (e.key === "Tab" && e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          onBack();
        } else if (e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          onType(e.key);
        }
      }}
      className="inline-flex h-[var(--ctl-m)] max-w-full items-center gap-2 rounded-full bg-raised pl-3 pr-2 text-xs hover:bg-overlay phone:h-11">
      <span className="flex-none text-text-3">넣을 곳</span>
      <span className="min-w-0 max-w-[9rem] truncate font-semibold text-text">{shownName}</span>
      <span aria-hidden="true" className="flex-none text-text-3"><ChevronIcon size={12} /></span>
    </button>
    {open && <Menu label="넣을 곳" items={items} onClose={close} root={root} placement="top" style={{ minWidth: 260 }}
      filter={{ label: "넣을 곳 찾기", placeholder: "찾기 또는 새 목록", value: typed, onChange: setTyped }}
      className="fixed max-h-[min(60dvh,420px)] max-w-[calc(100vw-16px)] overflow-auto" />}
  </div>;
}
