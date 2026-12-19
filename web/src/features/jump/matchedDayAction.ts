import type { KstDate } from "../../api/generated/KstDate";
import type { WindowId } from "../../layout/kinds";

export function focusCellMatchedDay(_cellId: WindowId, _date: KstDate): void {}

export function clearCellMatchedDay(_cellId: WindowId, _opts?: { returnToLatest?: boolean }): void {}
