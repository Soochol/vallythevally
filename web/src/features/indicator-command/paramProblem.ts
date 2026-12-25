import { fitParam, paramGrid } from "../../chart/indicators/custom";
import type { ScriptParamSpec } from "../../wasm/script/script.js";

export function paramProblem(param: ScriptParamSpec, text: string): string | null {
  const { low, high } = param;
  const value = Number(text);
  if (text.trim() === "" || !(value >= low && value <= high)) return `${low}~${high} 사이여야 합니다.`;
  if (fitParam(param, value) === value) return null;
  const step = paramGrid(param);
  return step === 1 && Number.isInteger(low) ? `${low}~${high} 사이의 정수여야 합니다.` : `${low}부터 ${step} 간격이어야 합니다.`;
}
