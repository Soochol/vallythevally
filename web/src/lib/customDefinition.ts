import type { ScriptAlertSpec, ScriptChoice, ScriptFillSpec, ScriptMarkSpec, ScriptNumberSpec, ScriptPaintSpec, ScriptParamSpec, ScriptPlotSpec } from "../wasm/script/script.js";

export interface CustomDefinition {
  name: string;
  source: string;
  params: ScriptParamSpec[];
  plots: ScriptPlotSpec[];
  marks: ScriptMarkSpec[];
  fills: ScriptFillSpec[];
  paints: ScriptPaintSpec[];
  numbers: ScriptNumberSpec[];
  alerts: ScriptAlertSpec[];
  series: string[];
  frames: string[];
  symbols: string[];
  place: "price" | "own";
  cloud: [number, number] | null;
  choices: ScriptChoice[];
  unscreenable: string | null;
  dayOnly?: string | null;
}

export type DefineCustomIndicator = (name: string, source: string) => CustomDefinition | null;

let nameOfIndicator: (id: string) => string | undefined = () => undefined;

export function setCustomNameSource(source: (id: string) => string | undefined): void {
  nameOfIndicator = source;
}

export const customNameOf = (id: string): string | undefined => nameOfIndicator(id);

export function customParamKey(param: ScriptParamSpec): string {
  return param.name ?? `#${param.id}`;
}
