import type { RefObject } from "react";
import type { RankingRow } from "../../api/generated/RankingRow";
import { useWatchlists } from "../../stores/watchlist";
import { PlusIcon } from "../../ui/icons";
import { copySymbolCode, symbolRowMenuItems } from "../list/symbolRowMenu";
import { symbolMenuHead } from "../list/symbolMenuHead";
import { Menu, type MenuItem } from "../menu/Menu";
import { watchPutMenuItem } from "../watch/WatchPutSubmenu";

export interface RankingMenuState {
  code: RankingRow["code"];
  x: number;
  y: number;
}

interface Props {
  row: RankingRow;
  menu: RankingMenuState;
  root: RefObject<HTMLElement | null>;
  focusTarget: RefObject<HTMLElement | null>;
  onClose(): void;
}

export function RankingRowMenu({ row, menu, root, focusTarget, onClose }: Props) {
  const lists = useWatchlists();
  const common = symbolRowMenuItems({ name: row.name, code: row.code });
  const items: MenuItem[] = row.listed
    ? [
      common.heading,
      { ...watchPutMenuItem(lists, { code: row.code, name: row.name }), icon: <PlusIcon /> },
      common.copyCode,
    ]
    : [common.heading, { kind: "action", label: "종목코드 복사", glyph: "copy", onSelect: () => void copySymbolCode(row.code) }];
  return <Menu key="actions" contextHead={symbolMenuHead(row.code, row.name)} label={`${row.name} 행 동작`} root={root} focusTarget={focusTarget} style={{ left: menu.x, top: menu.y }} className="max-h-[60vh] overflow-auto" items={items} onClose={onClose} />;
}
