import type { CustomSpec } from "../../chart/indicators/custom";
import { customPlacement, customStyle } from "../../chart/indicators/customStyle";
import type { Placement } from "../../chart/indicators/kinds";
import type { IndicatorConfig } from "../../chart/settings";
import type { DrawableEntry } from "./customConfig";
import { usedColors } from "./indicatorForm";

export function newCustomIndicator(entry: DrawableEntry, others: readonly IndicatorConfig[]): { spec: CustomSpec; style: IndicatorConfig["style"]; placement: Placement } {
  return {
    spec: { kind: "custom", indicatorId: entry.id, params: {}, definition: null },
    style: customStyle(entry.definition, entry.look, usedColors(others)),
    placement: customPlacement(entry.definition, entry.look),
  };
}
