import type { IndicatorKind } from "../../chart/indicators/kinds";
import type { IndicatorConfig, PeriodProfile } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";

const remembered = new Map<string, IndicatorConfig[]>();

const keyOf = (cellId: WindowId, profile: PeriodProfile, kind: IndicatorKind): string => `${cellId}:${profile}:${kind}`;

export function rememberRemoved(cellId: WindowId, profile: PeriodProfile, configs: readonly IndicatorConfig[]): void {
  const byKind = new Map<IndicatorKind, IndicatorConfig[]>();
  for (const config of configs) {
    const list = byKind.get(config.spec.kind);
    if (list) list.push(structuredClone(config));
    else byKind.set(config.spec.kind, [structuredClone(config)]);
  }
  for (const [kind, list] of byKind) remembered.set(keyOf(cellId, profile, kind), list);
}

export function rememberedOf(cellId: WindowId, profile: PeriodProfile, kind: IndicatorKind): readonly IndicatorConfig[] {
  return remembered.get(keyOf(cellId, profile, kind)) ?? [];
}

export function forgetRemembered(cellId: WindowId, profile: PeriodProfile, kind: IndicatorKind): void {
  remembered.delete(keyOf(cellId, profile, kind));
}

export function clearIndicatorMemory(): void {
  remembered.clear();
}
