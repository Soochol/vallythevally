import { type RefObject, useCallback, useRef, useState } from "react";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { Watchlist } from "../../api/generated/Watchlist";
import { MAX_WATCH_GROUPS, MAX_WATCH_MEMO } from "../../lib/watchlist";
import { useSelectionStore } from "../../stores/selection";
import { useWatchlistStore } from "../../stores/watchlist";
import { ChevronIcon, PlusIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { MEMO_LIMIT } from "../watch/memoActions";
import { MemoIcon } from "../watch/memoIcons";

export function PutTargetPill({ list, group, above, labelOf, pillRef, onType, onBack }: { list: Watchlist; group: WatchGroup; above?: string; labelOf(group: WatchGroup): string; pillRef: RefObject<HTMLButtonElement | null>; onType(char: string): void; onBack(): void }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    setTyped("");
    if (restoreFocus) pillRef.current?.focus();
  }, [pillRef]);
  const choose = (groupId: string) => useSelectionStore.getState().setPutTarget({ listId: list.id, groupId });
  const name = typed.trim();
  const needle = name.toLocaleLowerCase();
  const shown = (label: string) => label.toLocaleLowerCase().includes(needle);
  const tooLong = [...name].length > MAX_WATCH_MEMO ? `메모는 ${MAX_WATCH_MEMO}자까지입니다` : null;
  const problem = list.groups.length >= MAX_WATCH_GROUPS ? MEMO_LIMIT : tooLong;
  const offersNewGroup = name !== "" && !list.groups.some((g) => g.name === name);
  const radioItems = list.groups.filter((g) => shown(labelOf(g))).map((g): MenuItem => ({
    kind: "radio",
    label: labelOf(g),
    icon: g.icon === undefined ? undefined : <MemoIcon icon={g.icon} />,
    value: g.id,
    hint: `${g.symbols.length}`,
    checked: above === undefined && g.id === group.id,
    onSelect: () => choose(g.id),
  }));
  const items: MenuItem[] = [
    ...radioItems,
    ...(offersNewGroup ? [
      ...(radioItems.length > 0 ? [{ kind: "separator" } satisfies MenuItem] : []),
      { kind: "action", icon: <PlusIcon />, label: `'${name}' 메모 만들고 넣을 곳으로`, disabled: problem !== null, hint: problem ?? undefined, onSelect: () => {
        const id = crypto.randomUUID();
        useWatchlistStore.getState().createGroupWithSymbols(list.id, id, name, []);
        choose(id);
      } } satisfies MenuItem,
    ] : []),
  ];
  const shownName = above === undefined ? labelOf(group) : `${above} 위`;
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
      filter={{ label: "넣을 곳 찾기", placeholder: "찾기 또는 새 메모", value: typed, onChange: setTyped }}
      className="fixed max-h-[min(60dvh,420px)] max-w-[calc(100vw-16px)] overflow-auto" />}
  </div>;
}
