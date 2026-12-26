import type { ScriptIndicator } from "../../wasm/script/script";

export const drawnLabels = ({ plots, marks, fills }: Pick<ScriptIndicator, "plots" | "marks" | "fills">): string[] => [...plots, ...marks, ...fills].map((drawn) => drawn.label);
