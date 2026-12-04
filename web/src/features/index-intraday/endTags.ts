import type { IndexSeries } from "../../api/generated/IndexSeries";

export interface EndTagInput {
  readonly id: IndexSeries;
  readonly targetY: number;
}

export interface PlacedEndTag {
  readonly id: IndexSeries;
  readonly targetY: number;
  readonly y: number;
  readonly leader: boolean;
}

export function placeEndTags(
  items: readonly EndTagInput[],
  top: number,
  bottom: number,
  height: number,
  gap = 2,
): PlacedEndTag[] {
  if (items.length === 0) return [];
  const sorted = items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => (a.item.targetY !== b.item.targetY ? a.item.targetY - b.item.targetY : a.index - b.index));

  const step = height + gap;
  const half = height / 2;
  const minCenter = top + half;
  const maxCenter = Math.max(minCenter, bottom - half);

  const ys = sorted.map(({ item }) => Math.max(minCenter, Math.min(maxCenter, item.targetY)));

  for (let i = 1; i < ys.length; i++) {
    ys[i] = Math.max(ys[i]!, ys[i - 1]! + step);
  }

  if (ys[ys.length - 1]! > maxCenter) {
    ys[ys.length - 1] = maxCenter;
    for (let i = ys.length - 2; i >= 0; i--) {
      ys[i] = Math.min(ys[i]!, ys[i + 1]! - step);
    }
    if (ys[0]! < minCenter) {
      const span = maxCenter - minCenter;
      const evenStep = ys.length > 1 ? span / (ys.length - 1) : 0;
      for (let i = 0; i < ys.length; i++) {
        ys[i] = minCenter + evenStep * i;
      }
    }
  }

  return sorted.map(({ item }, i) => {
    const y = ys[i]!;
    return {
      id: item.id,
      targetY: item.targetY,
      y,
      leader: Math.abs(y - item.targetY) > 2,
    };
  });
}
