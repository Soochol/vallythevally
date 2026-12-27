import type { ScriptIndicator } from "../../wasm/script/script";

export const drawnLabels = ({ plots, marks, fills, paints, numbers }: Pick<ScriptIndicator, "plots" | "marks" | "fills" | "paints" | "numbers">): string[] => [...plots, ...marks, ...fills, ...paints, ...numbers].map((drawn) => drawn.label);

export const usableLabels = (indicator: Pick<ScriptIndicator, "plots" | "marks" | "fills" | "paints" | "numbers" | "alerts">): string[] => [...drawnLabels(indicator), ...indicator.alerts.map((alert) => alert.label)];
