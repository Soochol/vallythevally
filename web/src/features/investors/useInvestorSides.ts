import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { KstDate } from "../../api/generated/KstDate";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { fetchInvestorSides } from "../../api/investors";
import type { SidesByDay } from "./flow";

const NO_SIDES: SidesByDay = new Map();
const STALE_MS = 30 * 60_000;

export function useInvestorSides(code: SymbolCode, today: KstDate, enabled: boolean): SidesByDay {
  const { data } = useQuery({
    queryKey: ["investor-sides", code, today],
    queryFn: ({ signal }) => fetchInvestorSides(code, signal),
    enabled,
    staleTime: STALE_MS,
  });
  return useMemo(() => (data === undefined ? NO_SIDES : new Map(data.days.map((day) => [day.day, day]))), [data]);
}
