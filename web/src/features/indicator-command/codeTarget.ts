import { opensAsCode } from "../../chart/indicators/kinds";
import type { IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import type { CustomCodeTarget } from "../../stores/customIndicatorPanel";

export { opensAsCode };

export function codeTargetOf(cellId: WindowId, config: Pick<IndicatorConfig, "id" | "spec">): CustomCodeTarget | null {
  if (config.spec.kind === "custom") return { kind: "mine", indicatorId: config.spec.indicatorId, configId: config.id, cellId };
  return opensAsCode(config.spec) ? { kind: "builtin", configId: config.id, cellId } : null;
}
