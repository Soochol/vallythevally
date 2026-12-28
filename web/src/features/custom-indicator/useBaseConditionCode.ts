import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { Condition } from "../../api/generated/Condition";
import type { ConditionCode } from "../../api/generated/ConditionCode";
import { fetchConditionCode } from "../../api/screener";
import type { IndicatorCodeTarget } from "../../stores/codePanel";
import { useConditionLink } from "../../stores/conditionLink";

export interface BaseConditionCode {
  readonly code: ConditionCode | null;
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
  return {
    code: condition === undefined ? null : query.data ?? null,
    loading: condition !== undefined && query.isFetching,
    failure: condition !== undefined && query.isError ? query.error.message : null,
    retry: () => void query.refetch(),
  };
}
