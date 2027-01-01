import { type MouseEvent, type ReactNode, type RefObject, useRef, useState } from "react";
import type { Watchlist } from "../../api/generated/Watchlist";
import { MAX_WATCH_GROUPS, MAX_WATCHLIST_NAME } from "../../lib/watchlist";
import { missingFromPack, type SymbolPack } from "../../lib/watchPacks";
import { isVisitor } from "../../stores/persist";
import { passVisitorGate } from "../../stores/visitorGate";
import { useWatchlists } from "../../stores/watchlist";
import { CheckIcon, PlusIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { NewListField } from "../watch/ListSubmenu";
import { applyWatchPackToList, putPackInNewWatchlist, removePackFromWatchlist } from "../watch/watchlistEdits";

interface Point {
  readonly x: number;
  readonly y: number;
}

function listItem(list: Watchlist, pack: SymbolPack): MenuItem {
  const missing = missingFromPack(list, pack);
  const full = missing === null && list.groups.length >= MAX_WATCH_GROUPS;
  const held = missing === 0;
  return {
    kind: "check",
    label: list.name,
    value: list.id,
    glyph: "star",
    hint: full ? "메모 가득 참" : held ? "누르면 빼기" : missing === null ? String(list.symbols.length) : `빠진 ${missing}종목 넣기`,
    checked: held,
    disabled: full,
    onSelect: () => (held ? removePackFromWatchlist(list.id, pack) : applyWatchPackToList(list.id, pack)),
  };
}

interface ThemeWatchMenuProps {
  readonly pack: SymbolPack;
  readonly root: RefObject<HTMLElement | null>;
  readonly point?: Point;
  onClose(): void;
}

function ThemeWatchMenu({ pack, root, point, onClose }: ThemeWatchMenuProps) {
  const lists = useWatchlists();
  const [naming, setNaming] = useState(false);
  const createList = (name: string) => {
    const created = putPackInNewWatchlist(name, pack);
    if (created) onClose();
    return created;
  };
  return (
    <Menu
      label={`${pack.name} 관심종목에 넣기`}
      contextHead={{ title: pack.name, aside: `${pack.codes.length}종목` }}
      root={root}
      placement="bottom"
      style={point && { left: point.x, top: point.y }}
      className="max-h-[60vh] overflow-auto"
      items={[
        { kind: "heading", label: pack.name },
        ...lists.map((list) => listItem(list, pack)),
        { kind: "separator" },
        ...(naming ? [] : [{ kind: "action", label: "새 목록에 넣기", icon: <PlusIcon />, keepOpen: true, onSelect: () => setNaming(true) } satisfies MenuItem]),
      ]}
      onClose={onClose}
    >
      {naming && <NewListField initialName={[...pack.name].slice(0, MAX_WATCHLIST_NAME).join("")} onCreate={createList} onDone={() => setNaming(false)} />}
    </Menu>
  );
}

function heldText(holders: readonly Watchlist[]): string | null {
  const first = holders[0];
  if (first === undefined) return null;
  return holders.length === 1 ? `‘${first.name}’에 있음` : `‘${first.name}’ 외 ${holders.length - 1}곳에 있음`;
}

export function ThemeWatchButton({ pack }: { readonly pack: SymbolPack }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const held = heldText(useWatchlists().filter((list) => missingFromPack(list, pack) !== null));
  if (pack.codes.length === 0) return null;
  return (
    <div className="hm-theme-watch">
      <button
        ref={trigger}
        type="button"
        className="hm-drop-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (isVisitor()) passVisitorGate("watchlist");
          else setOpen((was) => !was);
        }}
      >
        {held === null ? <PlusIcon size={14} /> : <CheckIcon />}
        <span>{held ?? "관심종목에 넣기"}</span>
      </button>
      {open && <ThemeWatchMenu pack={pack} root={trigger} onClose={() => setOpen(false)} />}
    </div>
  );
}

interface ContextMenuOptions {
  readonly root: RefObject<HTMLElement | null>;
  packAt(target: Element): SymbolPack | null;
}

export function useThemeWatchContextMenu({ root, packAt }: ContextMenuOptions): { onContextMenu(event: MouseEvent<HTMLElement>): void; menu: ReactNode } {
  const [opened, setOpened] = useState<{ pack: SymbolPack; point: Point } | null>(null);
  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as Element;
    if (!event.currentTarget.contains(target) || target.closest("a")) return;
    const pack = packAt(target);
    if (pack === null || pack.codes.length === 0) return;
    event.preventDefault();
    if (isVisitor()) passVisitorGate("watchlist");
    else setOpened({ pack, point: { x: event.clientX, y: event.clientY } });
  };
  const menu = opened && (
    <ThemeWatchMenu
      key={`${opened.pack.name} ${opened.point.x} ${opened.point.y}`}
      pack={opened.pack}
      point={opened.point}
      root={root}
      onClose={() => setOpened((current) => (current === opened ? null : current))}
    />
  );
  return { onContextMenu, menu };
}
