import type { ScriptParamSpec, ScriptPlotSpec } from "../wasm/script/script.js";

export interface CustomDefinition {
  name: string;
  source: string;
  params: ScriptParamSpec[];
  plots: ScriptPlotSpec[];
  series: string[];
  place: "price" | "own";
  cloud: [number, number] | null;
}

export type DefineCustomIndicator = (name: string, source: string) => CustomDefinition | null;

let nameOfIndicator: (id: string) => string | undefined = () => undefined;

export function setCustomNameSource(source: (id: string) => string | undefined): void {
  nameOfIndicator = source;
}

export const customNameOf = (id: string): string | undefined => nameOfIndicator(id);
