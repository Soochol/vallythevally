import type { RefObject } from "react";
import type { RankingRow } from "../../api/generated/RankingRow";
import { useWatchlists } from "../../stores/watchlist";
import { IndexIntradayIcon, PlusIcon } from "../../ui/icons";
import { symbolRowMenuItems } from "../list/symbolRowMenu";
import { symbolMenuHead } from "../list/symbolMenuHead";
import { Menu, type MenuItem } from "../menu/Menu";
import { watchPutMenuItem } from "../watch/WatchPutSubmenu";

export interface RankingMenuState {
  code: RankingRow["code"];
  x: number;
  y: number;
}

interface Props {
  row: Pick<RankingRow, "code" | "name" | "listed">;
  menu: RankingMenuState;
  root: RefObject<HTMLElement | null>;
  focusTarget: RefObject<HTMLElement | null>;
  onShowFlow?(): void;
  onClose(): void;
}

export function RankingRowMenu({ row, menu, root, focusTarget, onShowFlow, onClose }: Props) {
  const lists = useWatchlists();
  const common = symbolRowMenuItems({ name: row.name, code: row.code });
  const flow: MenuItem[] = onShowFlow === undefined ? [] : [{ kind: "action", label: "순위 흐름에서 보기", icon: <IndexIntradayIcon size={14} />, onSelect: onShowFlow }];
  const items: MenuItem[] = row.listed
    ? [
      common.heading,
      { ...watchPutMenuItem(lists, { code: row.code, name: row.name }), icon: <PlusIcon /> },
      ...flow,
      common.copyCode,
    ]
    : [common.heading, ...flow, common.copyCode];
  return <Menu key="actions" contextHead={symbolMenuHead(row.code, row.name)} label={`${row.name} 행 동작`} root={root} focusTarget={focusTarget} style={{ left: menu.x, top: menu.y }} className="max-h-[60vh] overflow-auto" items={items} onClose={onClose} />;
}
