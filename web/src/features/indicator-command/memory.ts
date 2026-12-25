import type { IndicatorKind, IndicatorSpec } from "../../chart/indicators/kinds";
import type { IndicatorConfig, PeriodProfile } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";

export type MemoryKey = IndicatorKind | `custom:${string}`;

const remembered = new Map<string, IndicatorConfig[]>();

export const memoryKeyOf = (spec: IndicatorSpec): MemoryKey => spec.kind === "custom" ? `custom:${spec.indicatorId}` : spec.kind;

const keyOf = (cellId: WindowId, profile: PeriodProfile, memory: MemoryKey): string => `${cellId}:${profile}:${memory}`;

export function rememberRemoved(cellId: WindowId, profile: PeriodProfile, configs: readonly IndicatorConfig[]): void {
  const byKind = new Map<MemoryKey, IndicatorConfig[]>();
  for (const config of configs) {
    const memory = memoryKeyOf(config.spec);
    const list = byKind.get(memory);
    if (list) list.push(structuredClone(config));
    else byKind.set(memory, [structuredClone(config)]);
  }
  for (const [memory, list] of byKind) remembered.set(keyOf(cellId, profile, memory), list);
}

export function rememberedOf(cellId: WindowId, profile: PeriodProfile, memory: MemoryKey): readonly IndicatorConfig[] {
  return remembered.get(keyOf(cellId, profile, memory)) ?? [];
}

export function forgetRemembered(cellId: WindowId, profile: PeriodProfile, memory: MemoryKey): void {
  remembered.delete(keyOf(cellId, profile, memory));
}

export function clearIndicatorMemory(): void {
  remembered.clear();
}
