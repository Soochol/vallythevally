import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Watchlist } from "../../api/generated/Watchlist";
import { isVisitor } from "../../stores/persist";
import { passVisitorGate } from "../../stores/visitorGate";
import { useWatchlists } from "../../stores/watchlist";
import type { MenuItem } from "../menu/Menu";
import type { SubmenuSlot } from "../menu/submenu";
import { ListSubmenu } from "./ListSubmenu";
import { putSymbolInNewWatchlist, toggleWatchList } from "./watchlistEdits";

interface PutSymbol {
  readonly code: SymbolCode;
  readonly name: string;
}

export function symbolMembershipHint(lists: readonly Watchlist[], code: SymbolCode): string {
  const matched = lists.filter((list) => list.symbols.includes(code));
  if (matched.length === 0) return "▸";
  return matched.length === 1 ? `${matched[0]!.name} ▸` : `${matched[0]!.name} 외 ${matched.length - 1} ▸`;
}

export function watchPutMenuItem(lists: readonly Watchlist[], symbol: PutSymbol): Extract<MenuItem, { kind: "action" }> {
  const item = {
    kind: "action",
    label: "관심종목에 넣기",
    glyph: "star",
    hint: symbolMembershipHint(lists, symbol.code),
  } as const;
  return isVisitor()
    ? { ...item, onSelect: () => void passVisitorGate("watchlist") }
    : { ...item, submenu: (slot) => <WatchPutSubmenu symbol={symbol} slot={slot} />, onSelect: () => {} };
}

function WatchPutSubmenu({ symbol, slot }: { readonly symbol: PutSymbol; readonly slot: SubmenuSlot }) {
  const lists = useWatchlists();
  return (
    <ListSubmenu
      label={`${symbol.name} 관심종목에 넣기`}
      newListLabel="새 목록에 넣기"
      slot={slot}
      items={lists.map((list): MenuItem => ({
        kind: "check",
        label: list.name,
        value: list.id,
        hint: String(list.symbols.length),
        checked: list.symbols.includes(symbol.code),
        onSelect: () => toggleWatchList(list.id, symbol),
      }))}
      onCreate={(listName) => putSymbolInNewWatchlist(listName, symbol)}
    />
  );
}
