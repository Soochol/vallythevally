import { type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject, useCallback, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useWatchlists } from "../../stores/watchlist";
import { PlusIcon } from "../../ui/icons";
import { symbolMenuHead } from "../list/symbolMenuHead";
import { symbolRowMenuItems } from "../list/symbolRowMenu";
import { Menu, type MenuItem } from "../menu/Menu";
import { watchPutMenuItem } from "./WatchPutSubmenu";

interface MenuSymbol {
  readonly code: SymbolCode;
  readonly name: string;
}

export interface SymbolMenuPlace {
  readonly x: number;
  readonly y: number;
  readonly restoreFocus: boolean;
}

interface Props {
  readonly symbol: MenuSymbol;
  readonly place: SymbolMenuPlace;
  readonly root: RefObject<HTMLElement | null>;
  readonly focusTarget: RefObject<HTMLElement | null>;
  readonly extra?: readonly MenuItem[];
  onClose(): void;
}

const NO_EXTRA: readonly MenuItem[] = [];

export function SymbolRowMenu({ symbol: { code, name }, place, root, focusTarget, extra = NO_EXTRA, onClose }: Props) {
  const lists = useWatchlists();
  const common = symbolRowMenuItems({ name, code });
  return (
    <Menu
      label={`${name} 행 동작`}
      contextHead={symbolMenuHead(code, name)}
      root={root}
      focusTarget={focusTarget}
      restoreFocus={place.restoreFocus}
      style={{ left: place.x, top: place.y }}
      className="max-h-[60vh] overflow-auto"
      items={[common.heading, { ...watchPutMenuItem(lists, { code, name }), icon: <PlusIcon /> }, ...extra, common.copyCode]}
      onClose={onClose}
    />
  );
}

export interface SymbolRowMenuHandlers {
  onContextMenu?(event: MouseEvent<HTMLElement>): void;
  onKeyDown?(event: KeyboardEvent<HTMLElement>): void;
}

export type SymbolRowMenuOf = (symbol: MenuSymbol) => SymbolRowMenuHandlers;

export function useSymbolRowMenu(root: RefObject<HTMLElement | null>, extraOf?: (code: SymbolCode, name: string) => readonly MenuItem[]): { readonly rowMenuOf: SymbolRowMenuOf; readonly rowMenu: ReactNode } {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const focusTarget = useRef<HTMLElement | null>(null);
  const [opened, setOpened] = useState<{ readonly symbol: MenuSymbol; readonly place: SymbolMenuPlace } | null>(null);
  const rowMenuOf = useCallback<SymbolRowMenuOf>((symbol) => !desktop ? {} : {
    onContextMenu: (event) => {
      event.preventDefault();
      focusTarget.current = null;
      setOpened({ symbol, place: { x: event.clientX, y: event.clientY, restoreFocus: false } });
    },
    onKeyDown: (event) => {
      if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
      event.preventDefault();
      focusTarget.current = event.target instanceof HTMLElement ? event.target : null;
      const box = event.currentTarget.getBoundingClientRect();
      setOpened({ symbol, place: { x: box.x, y: box.bottom, restoreFocus: true } });
    },
  }, [desktop]);
  const rowMenu = opened && (
    <SymbolRowMenu
      key={`${opened.symbol.code}:${opened.place.x}:${opened.place.y}`}
      symbol={opened.symbol}
      place={opened.place}
      root={root}
      focusTarget={focusTarget}
      extra={extraOf?.(opened.symbol.code, opened.symbol.name)}
      onClose={() => setOpened((current) => current === opened ? null : current)}
    />
  );
  return { rowMenuOf, rowMenu };
}
