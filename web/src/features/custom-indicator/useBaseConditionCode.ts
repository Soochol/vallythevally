import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type { Condition } from "../../api/generated/Condition";
import { fetchConditionCode } from "../../api/screener";
import type { IndicatorCodeTarget } from "../../stores/codePanel";
import { useConditionLink } from "../../stores/conditionLink";
import type { ReadCode } from "./panelSession";

export interface BaseConditionCode {
  readonly read: ReadCode | null;
  readonly loading: boolean;
  readonly failure: string | null;
  retry(): void;
}

export function useBaseConditionCode(target: IndicatorCodeTarget | null): BaseConditionCode {
  const opened = target?.kind === "condition" ? target : null;
  const linked = useConditionLink((s) => (opened && s.link?.indicatorId === opened.indicatorId ? s.link.base?.condition : undefined));
  const [kept, setKept] = useState<{ readonly indicatorId: string; readonly condition: Condition } | null>(null);
  if (opened && linked && (kept?.indicatorId !== opened.indicatorId || kept.condition !== linked)) setKept({ indicatorId: opened.indicatorId, condition: linked });
  const condition = linked ?? (kept && kept.indicatorId === opened?.indicatorId ? kept.condition : opened?.condition);
  const query = useQuery({
    queryKey: ["screener", "condition-code", condition],
    queryFn: ({ signal }) => fetchConditionCode(condition!, signal),
    enabled: condition !== undefined,
    staleTime: Infinity,
    retry: false,
  });
  const code = query.data;
  const read = useMemo(() => (condition && code ? { code, from: condition } : null), [condition, code]);
  return {
    read,
    loading: condition !== undefined && query.isFetching,
    failure: condition !== undefined && query.isError ? query.error.message : null,
    retry: () => void query.refetch(),
  };
}
