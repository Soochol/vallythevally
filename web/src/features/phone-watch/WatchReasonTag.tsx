import { useQuery } from "@tanstack/react-query";
import type { MoveReasonDirection } from "../../api/generated/MoveReasonDirection";
import type { MoveReasonList } from "../../api/generated/MoveReasonList";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { moveReasonListQuery } from "../../session/moveReasons";
import { MOVE_REASON_NAME } from "../move-reason/moveReasonModel";

const REASON_LIST_LIMIT = 50;

function useListed(direction: MoveReasonDirection, code: SymbolCode, enabled: boolean): boolean {
  return useQuery({
    ...moveReasonListQuery(direction, REASON_LIST_LIMIT),
    enabled,
    select: (list: MoveReasonList) => list.items.some((item) => item.symbol === code),
  }).data ?? false;
}

export function WatchReasonTag({ code, enabled }: { readonly code: SymbolCode; readonly enabled: boolean }) {
  const rose = useListed("up", code, enabled);
  const fell = useListed("down", code, enabled);
  if (!rose && !fell) return null;
  const direction: MoveReasonDirection = rose ? "up" : "down";
  return (
    <span className="phone-watch-reason" data-direction={direction} title={MOVE_REASON_NAME}>
      <span aria-hidden="true">왜?</span>
      <span className="sr-only">{MOVE_REASON_NAME}</span>
    </span>
  );
}
