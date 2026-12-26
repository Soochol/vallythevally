import type { RefObject } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { MAX_THEME_SYMBOLS } from "../../lib/heatmapThemes";
import { useWatchlists } from "../../stores/watchlist";
import { symbolMenuHead } from "../list/symbolMenuHead";
import { Menu, type MenuItem } from "../menu/Menu";
import { watchPutMenuItem } from "../watch/WatchPutSubmenu";
import type { ThemeChoice } from "./themeQuickEdit";

export interface TileMenuState {
  code: SymbolCode;
  x: number;
  y: number;
}

interface Props {
  name: string;
  current: ThemeChoice;
  themes: readonly ThemeChoice[];
  code: SymbolCode;
  menu: TileMenuState;
  root: RefObject<HTMLElement | null>;
  onSend(): void;
  onAdd(theme: ThemeChoice): void;
  onRemove(): void;
  onClose(): void;
}

export function TileMenu({ name, current, themes, code, menu, root, onSend, onAdd, onRemove, onClose }: Props) {
  const lists = useWatchlists();
  const others = themes.filter((theme) => theme.id !== current.id);
  const items: MenuItem[] = [
    { kind: "heading", label: name },
    { kind: "action", label: "차트로 보내기", glyph: "chart", onSelect: onSend },
    watchPutMenuItem(lists, { code, name }),
    { kind: "separator" },
    {
      kind: "action",
      label: "다른 테마에 추가",
      glyph: "theme",
      hint: "▸",
      disabled: others.length === 0,
      submenu: (slot) => (
        <Menu
          label={`${name} 다른 테마에 추가`}
          root={slot.row}
          beside={slot}
          className="ui-submenu"
          items={others.map((theme): MenuItem => {
            const held = theme.symbols.includes(code);
            const full = theme.symbols.length >= MAX_THEME_SYMBOLS;
            return { kind: "action", label: theme.name, glyph: "theme", disabled: held || full, hint: held ? "이미 있음" : full ? "가득 참" : String(theme.symbols.length), keepOpen: true, onSelect: () => onAdd(theme) };
          })}
          onClose={slot.onClose}
        />
      ),
      onSelect: () => {},
    },
    { kind: "action", label: "이 테마에서 빼기", glyph: "close", danger: true, onSelect: onRemove },
  ];
  return <Menu contextHead={symbolMenuHead(code, name)} label={`${name} 칸 동작`} root={root} style={{ left: menu.x, top: menu.y }} className="max-h-[60vh] overflow-auto" items={items} onClose={onClose} />;
}
