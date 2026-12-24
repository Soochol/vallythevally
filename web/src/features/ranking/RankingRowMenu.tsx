import type { RefObject } from "react";
import type { RankingRow } from "../../api/generated/RankingRow";
import { isVisitor } from "../../stores/persist";
import { passVisitorGate } from "../../stores/visitorGate";
import { useWatchlists } from "../../stores/watchlist";
import { PlusIcon } from "../../ui/icons";
import { copySymbolCode, symbolRowMenuItems } from "../list/symbolRowMenu";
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
  onWatchlists(): void;
  onBack(): void;
  onClose(): void;
}

export function RankingRowMenu({ row, menu, root, focusTarget, onWatchlists, onBack, onClose }: Props) {
  const lists = useWatchlists();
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
  const common = symbolRowMenuItems({ name: row.name, code: row.code });
  const items: MenuItem[] = row.listed
    ? [
      common.heading,
      { kind: "action", label: "관심종목에 넣기", icon: <PlusIcon />, hint: symbolMembershipHint(lists, row.code), keepOpen: !isVisitor(), onSelect: () => {
        if (passVisitorGate("watchlist")) onWatchlists();
      } },
      common.copyCode,
    ]
    : [common.heading, { kind: "action", label: "종목코드 복사", onSelect: () => void copySymbolCode(row.code) }];
  return <Menu key="actions" label={`${row.name} 행 동작`} root={root} focusTarget={focusTarget} style={{ left: menu.x, top: menu.y }} className="max-h-[60vh] overflow-auto" items={items} onClose={onClose} />;
}
