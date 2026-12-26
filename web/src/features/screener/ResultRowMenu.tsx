import type { RefObject } from "react";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import { useWatchlists } from "../../stores/watchlist";
import { PlusIcon } from "../../ui/icons";
import { symbolRowMenuItems } from "../list/symbolRowMenu";
import { symbolMenuHead } from "../list/symbolMenuHead";
import { Menu, type MenuItem } from "../menu/Menu";
import { watchPutMenuItem } from "../watch/WatchPutSubmenu";

export interface ResultMenuState {
  code: ScreenerRow["symbol"];
  x: number;
  y: number;
  restoreFocus: boolean;
}

interface Props {
  row: ScreenerRow;
  menu: ResultMenuState;
  root: RefObject<HTMLElement | null>;
  focusTarget: RefObject<HTMLElement | null>;
  onClose(): void;
}

export function ResultRowMenu({ row, menu, root, focusTarget, onClose }: Props) {
  const lists = useWatchlists();
  const common = symbolRowMenuItems({ name: row.name, code: row.symbol });
  const items: MenuItem[] = [
    common.heading,
    { ...watchPutMenuItem(lists, { code: row.symbol, name: row.name }), icon: <PlusIcon /> },
    common.copyCode,
  ];
  return <Menu key="actions" contextHead={symbolMenuHead(row.symbol, row.name)} label={`${row.name} 행 동작`} root={root} focusTarget={focusTarget} restoreFocus={menu.restoreFocus} style={{ left: menu.x, top: menu.y }} className="max-h-[60vh] overflow-auto" items={items} onClose={onClose} />;
}
