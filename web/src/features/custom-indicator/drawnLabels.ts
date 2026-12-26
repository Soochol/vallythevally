import type { ScriptIndicator } from "../../wasm/script/script";

export const drawnLabels = ({ plots, marks, fills, paints, numbers }: Pick<ScriptIndicator, "plots" | "marks" | "fills" | "paints" | "numbers">): string[] => [...plots, ...marks, ...fills, ...paints, ...numbers].map((drawn) => drawn.label);
