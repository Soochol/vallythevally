import { WINDOW_KINDS, type WindowRef } from "../../layout/kinds";
import type { DockNode } from "../../layout/placement";
import { listGroups } from "../../layout/dock/tree";

export type Point = { x: number; y: number };
export type SideSize = { name: string | null; px: number };

export function sideName(node: DockNode, windows: readonly WindowRef[]): string | null {
  if (node.kind !== "group" || listGroups(node).length !== 1) return null;
  const shown = windows.find((window) => window.id === node.active);
  return shown ? WINDOW_KINDS[shown.kind].name : null;
}

export const sharePercent = (lead: number, second: number): number => (lead + second > 0 ? Math.round((100 * lead) / (lead + second)) : 0);

export function speakSize({ name, px }: SideSize, percent: number): string {
  const size = `${px}픽셀, ${percent}퍼센트`;
  return name ? `${name} ${size}` : size;
}
