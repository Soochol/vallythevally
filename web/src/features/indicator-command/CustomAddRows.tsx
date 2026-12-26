import type { WindowId } from "../../layout/kinds";
import type { LibraryEntry } from "../../stores/customIndicators";
import { useCell } from "../../stores/layout";
import { customConfigsOf, isDrawable } from "../indicator-dialog/customConfig";

export function CustomAddRow({ cellId, entry, optionId, current, onPoint, onRun }: {
  cellId: WindowId;
  entry: LibraryEntry;
  optionId: string;
  current: boolean;
  onPoint(): void;
  onRun(): void;
}) {
  const configs = customConfigsOf(useCell(cellId).chartSettings, entry.id);
  const on = configs.length > 0;
  const blocked = !on && !isDrawable(entry);
  return <li id={optionId} role="option" aria-label={entry.name} aria-selected={on} aria-checked={on} aria-disabled={blocked || undefined} data-current={current || undefined}
    className="ui-switch ia-row" data-size="sm" onMouseEnter={onPoint} onClick={onRun}>
    <span className="ia-row-name"><span>{entry.name}</span>{configs.length > 1 && <small>{configs.length}개</small>}{!isDrawable(entry) && <small>고칠 곳 있음</small>}</span>
    <span aria-hidden="true" className="ui-switch-track"><span /></span>
  </li>;
}
