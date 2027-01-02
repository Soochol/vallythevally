import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import { formatPercent } from "../../lib/format";
import { DIRECTION_TEXT } from "../list/listRow";
import { ExpectedMark } from "../phone-ui/PhoneStockRow";
import { useGroupSummary } from "../watch/groupSummary";
import { MemoRow } from "../watch/MemoRow";
import { useLongPress } from "./useLongPress";

export interface PhoneWatchMemoRowProps {
  readonly group: WatchGroup;
  readonly editing: boolean;
  readonly onEdit: () => void;
  readonly onMenu: (x: number, y: number, trigger: HTMLElement) => void;
  readonly onRemove: () => void;
  readonly onStep: (step: -1 | 1) => void;
}

function AverageRate({ codes }: { readonly codes: readonly SymbolCode[] }) {
  const summary = useGroupSummary(codes);
  if (summary.avgChangeRate === null) return null;
  return (
    <span aria-hidden="true" className={`phone-watch-memo-rate num ${DIRECTION_TEXT[summary.direction]}`}>
      {formatPercent(summary.avgChangeRate)}
      {summary.expected && <ExpectedMark />}
    </span>
  );
}

export function PhoneWatchMemoRow({ group, editing, onEdit, onMenu, onRemove, onStep }: PhoneWatchMemoRowProps) {
  const press = useLongPress((x, y, pressed) => onMenu(x, y, pressed.querySelector<HTMLElement>("[data-memo]") ?? pressed));
  return (
    <div className="phone-watch-memo" {...press}>
      <MemoRow
        group={group}
        editing={editing}
        trailing={<AverageRate codes={group.symbols} />}
        editOnPress
        onEdit={onEdit}
        onMenu={onMenu}
        onRemove={onRemove}
        onStep={onStep}
      />
    </div>
  );
}
