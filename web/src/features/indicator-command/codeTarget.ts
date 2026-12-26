import type { IndicatorSpec } from "../../chart/indicators/kinds";
import type { IndicatorConfig } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import type { CustomCodeTarget } from "../../stores/customIndicatorPanel";

export function opensAsCode(spec: IndicatorSpec): boolean {
  switch (spec.kind) {
    case "volumeProfile":
    case "quoteDepth":
    case "freshWall":
      return false;
    case "foreignBrokerFlow":
      return spec.source === "auto";
    case "anchoredVwap":
      return spec.anchorPreset === "open" || spec.anchorPreset === "custom" || spec.anchorPreset === "vi";
    default:
      return true;
  }
}

export function codeTargetOf(cellId: WindowId, config: Pick<IndicatorConfig, "id" | "spec">): CustomCodeTarget | null {
  if (config.spec.kind === "custom") return { kind: "mine", indicatorId: config.spec.indicatorId, configId: config.id, cellId };
  return opensAsCode(config.spec) ? { kind: "builtin", configId: config.id, cellId } : null;
}
