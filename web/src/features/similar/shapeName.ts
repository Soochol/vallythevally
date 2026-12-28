import type { SearchSession } from "../../stores/similar";

export function shapeNameOf({ libName, reference }: SearchSession): string {
  return libName ?? `${reference.name ?? reference.code ?? "저장한 모양"} ${reference.barCount}봉`;
}
