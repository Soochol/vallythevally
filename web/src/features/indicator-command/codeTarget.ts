import type { IndicatorKind } from "../../chart/indicators/kinds";
import type { IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import type { CustomCodeTarget } from "../../stores/customIndicatorPanel";

const BUILTIN_CODE_KINDS: ReadonlySet<IndicatorKind> = new Set<IndicatorKind>(["ma", "bollinger", "ichimoku", "volume", "rsi", "macd", "stochSlow"]);

export function codeTargetOf(cellId: WindowId, config: Pick<IndicatorConfig, "id" | "spec">): CustomCodeTarget | null {
  if (config.spec.kind === "custom") return { kind: "mine", indicatorId: config.spec.indicatorId, configId: config.id, cellId };
  return BUILTIN_CODE_KINDS.has(config.spec.kind) ? { kind: "builtin", configId: config.id, cellId } : null;
}
