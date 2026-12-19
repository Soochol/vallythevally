import type { KstDate } from "../../api/generated/KstDate";
import type { WindowId } from "../../layout/kinds";
import { controllerFor } from "../grid/controllers";

export function focusCellMatchedDay(cellId: WindowId, date: KstDate): void {
  void controllerFor(cellId)?.focusMatchedDay(date);
}

export function clearCellMatchedDay(cellId: WindowId, opts?: { returnToLatest?: boolean }): void {
  controllerFor(cellId)?.clearMatchedDay(opts);
}
