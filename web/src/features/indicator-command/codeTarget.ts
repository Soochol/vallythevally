import { opensAsCode } from "../../chart/indicators/kinds";
import type { IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import type { CodeTarget } from "../../stores/codePanel";

export { opensAsCode };

export function codeTargetOf(cellId: WindowId, config: Pick<IndicatorConfig, "id" | "spec">): CodeTarget | null {
  if (config.spec.kind === "custom") return { kind: "mine", indicatorId: config.spec.indicatorId, configId: config.id, chart: cellId, beside: cellId };
  return opensAsCode(config.spec) ? { kind: "builtin", configId: config.id, chart: cellId, beside: cellId } : null;
}
