import type { RefObject } from "react";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import { chartWindow, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { PlusIcon } from "../../ui/icons";
import { addRowToCompare, symbolRowMenuItems } from "../list/symbolRowMenu";
import { Menu, type MenuItem } from "../menu/Menu";
import { symbolMembershipHint, WatchGroupPickerMenu } from "../watch/WatchGroupPickerMenu";

export interface ResultMenuState {
  code: ScreenerRow["symbol"];
  kind: "actions" | "watchlists";
  x: number;
  y: number;
  restoreFocus: boolean;
}

interface Props {
  row: ScreenerRow;
  menu: ResultMenuState;
  root: RefObject<HTMLElement | null>;
  focusTarget: RefObject<HTMLElement | null>;
  onOpen(): void;
  onWatchlists(): void;
  onBack(): void;
  onClose(): void;
}

function compare(row: ScreenerRow) {
  const cellId = useSelectionStore.getState().activeCell;
  addRowToCompare(cellId, chartWindow(useLayoutStore.getState().layout, cellId), row.symbol, row.name);
}

export function ResultRowMenu({ row, menu, root, focusTarget, onOpen, onWatchlists, onBack, onClose }: Props) {
  const lists = useWatchlistStore((s) => s.lists);
  const activeListId = useUiStore((s) => s.prefs.activeWatchlistId);
  if (menu.kind === "watchlists") {
    return (
      <WatchGroupPickerMenu
        key="watchlists"
        code={row.symbol}
        name={row.name}
        label={`${row.name} 관심종목에 넣기`}
        root={root}
        focusTarget={focusTarget}
        restoreFocus={menu.restoreFocus}
        style={{ left: menu.x, top: menu.y }}
        onBack={onBack}
        onClose={onClose}
      />
    );
  }
  const common = symbolRowMenuItems({ name: row.name, code: row.symbol, onOpen, onCompare: () => compare(row) });
  const items: MenuItem[] = [
    common.heading,
    common.open,
    common.compare,
    { kind: "separator" },
    { kind: "action", label: "관심종목에 넣기", icon: <PlusIcon />, hint: symbolMembershipHint(lists, activeListId, row.symbol), keepOpen: true, onSelect: onWatchlists },
    common.copyCode,
  ];
  return <Menu key="actions" label={`${row.name} 행 동작`} root={root} focusTarget={focusTarget} restoreFocus={menu.restoreFocus} style={{ left: menu.x, top: menu.y }} className="max-h-[60vh] overflow-auto" items={items} onClose={onClose} />;
}
