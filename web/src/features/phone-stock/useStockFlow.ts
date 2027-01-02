import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { etfStockQuery } from "../../api/etf";
import {
  fetchForeignBrokerSeries,
  fetchProgramSeries,
  fetchTapeVelocity,
  fetchTickCvd,
} from "../../api/microSeries";
import { buildStockFlowModel, etfInflowText, type FlowAxis } from "./flowModel";

export const STOCK_FLOW_REFRESH_MS = 60_000;

export interface UseStockFlowResult {
  readonly axes: readonly FlowAxis[];
  readonly etfInflow: string | null;
  readonly loading: boolean;
  readonly refetch: () => void;
}

export function useStockFlow(code: SymbolCode, enabled: boolean): UseStockFlowResult {
  const tickCvd = useQuery({
    queryKey: ["phone-stock", "flow", "tick-cvd", code],
    queryFn: ({ signal }) => fetchTickCvd(code, "1m", undefined, signal),
    enabled,
    staleTime: STOCK_FLOW_REFRESH_MS,
    refetchInterval: enabled ? STOCK_FLOW_REFRESH_MS : false,
    refetchOnWindowFocus: false,
  });

  const program = useQuery({
    queryKey: ["phone-stock", "flow", "program", code],
    queryFn: ({ signal }) => fetchProgramSeries(code, "1m", undefined, signal),
    enabled,
    staleTime: STOCK_FLOW_REFRESH_MS,
    refetchInterval: enabled ? STOCK_FLOW_REFRESH_MS : false,
    refetchOnWindowFocus: false,
  });

  const foreignBroker = useQuery({
    queryKey: ["phone-stock", "flow", "foreign-broker", code],
    queryFn: ({ signal }) => fetchForeignBrokerSeries(code, "1m", undefined, signal),
    enabled,
    staleTime: STOCK_FLOW_REFRESH_MS,
    refetchInterval: enabled ? STOCK_FLOW_REFRESH_MS : false,
    refetchOnWindowFocus: false,
  });

  const etf = useQuery({
    ...etfStockQuery(code),
    enabled,
    staleTime: STOCK_FLOW_REFRESH_MS,
    refetchInterval: enabled ? STOCK_FLOW_REFRESH_MS : false,
    refetchOnWindowFocus: false,
  });

  const tapeVelocity = useQuery({
    queryKey: ["phone-stock", "flow", "tape-velocity", code],
    queryFn: ({ signal }) => fetchTapeVelocity(code, "1m", undefined, signal),
    enabled,
    staleTime: STOCK_FLOW_REFRESH_MS,
    refetchInterval: enabled ? STOCK_FLOW_REFRESH_MS : false,
    refetchOnWindowFocus: false,
  });

  const axes = useMemo(
    () =>
      buildStockFlowModel({
        tickCvd: tickCvd.data,
        program: program.data,
        foreignBroker: foreignBroker.data,
        tapeVelocity: tapeVelocity.data,
      }),
    [tickCvd.data, program.data, foreignBroker.data, tapeVelocity.data],
  );
  const etfInflow = useMemo(() => etfInflowText(etf.data), [etf.data]);

  const loading =
    enabled &&
    tickCvd.isPending &&
    program.isPending &&
    foreignBroker.isPending &&
    etf.isPending &&
    tapeVelocity.isPending;

  const refetch = () => {
    void Promise.all([
      tickCvd.refetch(),
      program.refetch(),
      foreignBroker.refetch(),
      etf.refetch(),
      tapeVelocity.refetch(),
    ]);
  };

  return { axes, etfInflow, loading, refetch };
}
