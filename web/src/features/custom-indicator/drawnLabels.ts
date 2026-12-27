import type { ScriptIndicator } from "../../wasm/script/script";

export const drawnLabels = ({ plots, marks, fills }: Pick<ScriptIndicator, "plots" | "marks" | "fills">): string[] => [...plots, ...marks, ...fills].map((drawn) => drawn.label);

export const usableLabels = (indicator: Pick<ScriptIndicator, "plots" | "marks" | "fills" | "alerts">): string[] => [...drawnLabels(indicator), ...indicator.alerts.map((alert) => alert.label)];
