import type { RefObject } from "react";
import type { RankingRow } from "../../api/generated/RankingRow";
import { chartWindow, useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { useWatchlistStore } from "../../stores/watchlist";
import { PlusIcon } from "../../ui/icons";
import { addRowToCompare, copySymbolCode, symbolRowMenuItems } from "../list/symbolRowMenu";
import { Menu, type MenuItem } from "../menu/Menu";
import { symbolMembershipHint, WatchGroupPickerMenu } from "../watch/WatchGroupPickerMenu";

export interface RankingMenuState {
  code: RankingRow["code"];
  kind: "actions" | "watchlists";
  x: number;
  y: number;
}

interface Props {
  row: RankingRow;
  menu: RankingMenuState;
  root: RefObject<HTMLElement | null>;
  focusTarget: RefObject<HTMLElement | null>;
  onOpen(): void;
  onWatchlists(): void;
  onBack(): void;
  onClose(): void;
}

function compare(row: RankingRow) {
  const cellId = useSelectionStore.getState().activeCell;
  addRowToCompare(cellId, chartWindow(useLayoutStore.getState().layout, cellId), row.code, row.name);
}

export function RankingRowMenu({ row, menu, root, focusTarget, onOpen, onWatchlists, onBack, onClose }: Props) {
  const lists = useWatchlistStore((s) => s.lists);
  const activeListId = useUiStore((s) => s.prefs.activeWatchlistId);
  if (menu.kind === "watchlists") {
    return (
      <WatchGroupPickerMenu
        key="watchlists"
        code={row.code}
        name={row.name}
        label={`${row.name} 관심종목에 넣기`}
        root={root}
        focusTarget={focusTarget}
        style={{ left: menu.x, top: menu.y }}
        onBack={onBack}
        onClose={onClose}
      />
    );
  }
  const common = symbolRowMenuItems({ name: row.name, code: row.code, onOpen, onCompare: () => compare(row) });
  const items: MenuItem[] = row.listed
    ? [
      common.heading,
      common.open,
      common.compare,
      { kind: "separator" },
      { kind: "action", label: "관심종목에 넣기", icon: <PlusIcon />, hint: symbolMembershipHint(lists, activeListId, row.code), keepOpen: true, onSelect: onWatchlists },
      common.copyCode,
    ]
    : [common.heading, { kind: "action", label: "종목코드 복사", onSelect: () => void copySymbolCode(row.code) }];
  return <Menu key="actions" label={`${row.name} 행 동작`} root={root} focusTarget={focusTarget} style={{ left: menu.x, top: menu.y }} className="max-h-[60vh] overflow-auto" items={items} onClose={onClose} />;
}
