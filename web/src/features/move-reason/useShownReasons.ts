import { useQuery } from "@tanstack/react-query";
import type { KstDate } from "../../api/generated/KstDate";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { moveReasonDayQuery, moveReasonQuery } from "../../session/moveReasons";
import { type MoveReasonCard, moveReasonCard, moveReasonDayCard } from "./moveReasonModel";

export function useShownReasons(symbol: SymbolCode, pastDate: KstDate | null): MoveReasonCard | null {
  const today = useQuery({ ...moveReasonQuery(symbol), enabled: pastDate === null });
  const past = useQuery(moveReasonDayQuery(symbol, pastDate));
  if (pastDate === null) return today.data ? moveReasonCard(today.data) : null;
  return past.data ? moveReasonDayCard(past.data) : null;
}
