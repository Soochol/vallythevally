import { resolvePanel, type DrawingTarget, type PanelResolution } from "../../chart/drawings/panelTarget";
import type { DrawingBody } from "../../chart/drawings/types";
import { formatPrice } from "../../lib/format";

export type ObjectTreeStatus = "지표 숨김" | "패널 접힘";

export interface ObjectTreeItem {
  readonly drawing: DrawingBody;
  readonly resolution: PanelResolution;
  readonly valueText: string | null;
  readonly statusLabel: ObjectTreeStatus | null;
}

export interface ObjectTreeSection {
  readonly key: string;
  readonly title: string | null;
  readonly items: readonly ObjectTreeItem[];
}

export interface ObjectTreeGroup {
  readonly key: string;
  readonly title: string;
  readonly missing: boolean;
  readonly sections: readonly ObjectTreeSection[];
}

function statusOf(resolution: PanelResolution): ObjectTreeStatus | null {
  if (resolution.kind !== "hidden") return null;
  return resolution.reason === "indicatorHidden" ? "지표 숨김" : "패널 접힘";
}

function valueTextOf(drawing: DrawingBody, resolution: PanelResolution, isIndex: boolean): string | null {
  const first = drawing.points[0];
  if (!first) return null;
  if (resolution.kind === "shown" || resolution.kind === "hidden") {
    return resolution.target.format(first.price);
  }
  return drawing.panel === undefined ? formatPrice(first.price, isIndex) : first.price.toFixed(2);
}

export function groupObjectTreeDrawings(
  drawings: readonly DrawingBody[],
  targets: readonly DrawingTarget[],
  isIndex: boolean,
): ObjectTreeGroup[] {
  const byTarget = new Map<DrawingTarget["key"], ObjectTreeItem[]>();
  const missingItems: ObjectTreeItem[] = [];

  for (const drawing of drawings) {
    const resolution = resolvePanel(drawing.panel, targets);
    const item: ObjectTreeItem = {
      drawing,
      resolution,
      valueText: valueTextOf(drawing, resolution, isIndex),
      statusLabel: statusOf(resolution),
    };
    if (resolution.kind === "missing") {
      missingItems.push(item);
      continue;
    }
    const list = byTarget.get(resolution.target.key);
    if (list) list.push(item);
    else byTarget.set(resolution.target.key, [item]);
  }

  const groups: ObjectTreeGroup[] = [];

  const priceItems = byTarget.get("price");
  if (priceItems && priceItems.length > 0) {
    groups.push({
      key: "price",
      title: "가격",
      missing: false,
      sections: [{ key: "price", title: null, items: priceItems }],
    });
  }

  for (const target of targets) {
    if (target.paneIndex !== 0 || target.key === "price") continue;
    const items = byTarget.get(target.key);
    if (!items || items.length === 0) continue;
    groups.push({
      key: target.key,
      title: target.label,
      missing: false,
      sections: [{ key: target.key, title: null, items }],
    });
  }

  const paneTargetsByIndex = new Map<number, DrawingTarget[]>();
  for (const target of targets) {
    if (target.paneIndex <= 0) continue;
    const list = paneTargetsByIndex.get(target.paneIndex);
    if (list) list.push(target);
    else paneTargetsByIndex.set(target.paneIndex, [target]);
  }

  const paneIndices = [...paneTargetsByIndex.keys()].sort((a, b) => a - b);
  for (const paneIndex of paneIndices) {
    const paneTargets = paneTargetsByIndex.get(paneIndex) ?? [];
    const merged = paneTargets.length > 1;
    const sections: ObjectTreeSection[] = [];
    for (const target of paneTargets) {
      const items = byTarget.get(target.key);
      if (!items || items.length === 0) continue;
      sections.push({
        key: target.key,
        title: merged ? target.label : null,
        items,
      });
    }
    if (sections.length === 0) continue;
    groups.push({
      key: `pane-${paneIndex}`,
      title: paneTargets.map((target) => target.label).join(" + "),
      missing: false,
      sections,
    });
  }

  if (missingItems.length > 0) {
    groups.push({
      key: "missing",
      title: "이 칸에 없는 패널",
      missing: true,
      sections: [{ key: "missing", title: null, items: missingItems }],
    });
  }

  return groups;
}
