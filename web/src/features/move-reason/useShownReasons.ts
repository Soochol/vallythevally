import { useQuery } from "@tanstack/react-query";
import type { KstDate } from "../../api/generated/KstDate";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { moveReasonDayQuery, moveReasonQuery } from "../../session/moveReasons";
import { moveReasonCard, moveReasonDayCard, type ShownReasons } from "./moveReasonModel";

export function useShownReasons(symbol: SymbolCode, pastDate: KstDate | null): ShownReasons {
  const today = useQuery({ ...moveReasonQuery(symbol), enabled: pastDate === null });
  const past = useQuery(moveReasonDayQuery(symbol, pastDate));
  const asked = pastDate === null ? today : past;
  if (asked.data === undefined) return { kind: asked.isError ? "failed" : "waiting" };
  const card = pastDate === null ? today.data && moveReasonCard(today.data) : past.data && moveReasonDayCard(past.data);
  return card ? { kind: "found", card } : { kind: "none" };
}
