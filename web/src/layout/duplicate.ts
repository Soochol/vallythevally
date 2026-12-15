import { MAX_WINDOWS, WINDOW_KINDS, type WindowKind } from "./kinds";

export type DuplicateRefusal = { kind: "single"; windowKind: WindowKind } | { kind: "kind-full"; windowKind: WindowKind } | { kind: "window-limit" };

export function duplicateRefusal(windows: readonly { kind: WindowKind }[], source: { kind: WindowKind }): DuplicateRefusal | null {
  const spec = WINDOW_KINDS[source.kind];
  if (spec.maxCount === 1) return { kind: "single", windowKind: source.kind };
  if (windows.filter((window) => window.kind === source.kind).length >= spec.maxCount) return { kind: "kind-full", windowKind: source.kind };
  return windows.length >= MAX_WINDOWS ? { kind: "window-limit" } : null;
}
