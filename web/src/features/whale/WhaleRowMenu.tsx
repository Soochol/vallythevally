import type { RefObject } from "react";
import { useWatchlists } from "../../stores/watchlist";
import { symbolMenuHead } from "../list/symbolMenuHead";
import { copySymbolCode } from "../list/symbolRowMenu";
import { Menu, type MenuItem } from "../menu/Menu";
import { watchPutMenuItem } from "../watch/WatchPutSubmenu";
import type { WhaleRowRef } from "./whaleKeys";

export interface WhaleMenuState extends WhaleRowRef {
  readonly name: string;
  readonly x: number;
  readonly y: number;
}

interface Props {
  readonly menu: WhaleMenuState;
  readonly filtered: boolean;
  readonly root: RefObject<HTMLElement | null>;
  readonly focusTarget: RefObject<HTMLElement | null>;
  onShowOnly(): void;
  onShowAll(): void;
  onPreview(active: boolean): void;
  onClose(): void;
}

const ONLY_MARK = "only";

export function WhaleRowMenu({ menu, filtered, root, focusTarget, onShowOnly, onShowAll, onPreview, onClose }: Props) {
  const lists = useWatchlists();
  const { symbol, name } = menu;
  const items: MenuItem[] = [
    filtered
      ? { kind: "action", label: "모든 종목 보기", glyph: "filter", onSelect: onShowAll }
      : { kind: "action", label: "이 종목 체결만", glyph: "filter", mark: ONLY_MARK, onSelect: onShowOnly },
    { kind: "separator" },
    watchPutMenuItem(lists, { code: symbol, name }),
    { kind: "action", label: "코드 복사", glyph: "copy", hint: symbol, onSelect: () => void copySymbolCode(symbol) },
  ];
  return (
    <Menu
      label={`${name} 행 동작`}
      contextHead={symbolMenuHead(symbol, name)}
      root={root}
      focusTarget={focusTarget}
      style={{ left: menu.x, top: menu.y }}
      items={items}
      onMark={(mark) => onPreview(mark === ONLY_MARK)}
      onClose={onClose}
    />
  );
}
