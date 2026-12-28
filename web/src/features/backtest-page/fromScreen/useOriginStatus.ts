import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchBacktestFromScreen } from "../../../api/backtest";
import type { BacktestFromScreen } from "../../../api/generated/BacktestFromScreen";
import type { Screen } from "../../../api/generated/Screen";
import type { StrategyOrigin } from "../../../api/generated/StrategyOrigin";
import { screensQuery } from "../../../api/screener";
import { hasCustomConditions } from "../../../lib/customCondition";
import { followCustomIndicators, useCustomIndicators } from "../../../stores/customIndicators";

export type OriginStatus =
  | { kind: "checking" }
  | { kind: "current" }
  | { kind: "changed"; screen: Screen; reply: BacktestFromScreen }
  | { kind: "deleted" }
  | { kind: "unreadable" };

export function useOriginStatus(origin: StrategyOrigin | undefined): OriginStatus {
  const screens = useQuery({ ...screensQuery, enabled: origin !== undefined, refetchOnMount: "always" });
  const screen = screens.data?.screens.find((item) => item.id === origin?.screenId);
  const usesIndicators = screen !== undefined && hasCustomConditions(screen);
  useEffect(() => {
    if (usesIndicators) void followCustomIndicators();
  }, [usesIndicators]);
  const indicators = useCustomIndicators((library) => (usesIndicators ? library.entries.map((entry) => `${entry.id}:${entry.revision}:${entry.unsaved ?? ""}`).join() : ""));
  const converted = useQuery({
    queryKey: ["backtest", "from-screen", screen, indicators],
    queryFn: ({ signal }) => fetchBacktestFromScreen(screen!, signal),
    enabled: screen !== undefined,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
  if (screen === undefined) {
    if (screens.data) return { kind: "deleted" };
    return screens.isError ? { kind: "unreadable" } : { kind: "checking" };
  }
  const reply = converted.data;
  if (reply === undefined) return converted.isError ? { kind: "unreadable" } : { kind: "checking" };
  return reply.kind === "converted" && reply.fingerprint === origin?.fingerprint ? { kind: "current" } : { kind: "changed", screen, reply };
}
