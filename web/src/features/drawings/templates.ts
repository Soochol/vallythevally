import type { DrawingTemplate } from "../../chart/drawings/prefs";
import { toolOf } from "../../chart/drawings/tools";
import type { DrawingBody } from "../../chart/drawings/types";

export const BUILTIN_TEMPLATES: readonly DrawingTemplate[] = [
  { id: "builtin-trend", name: "핵심 추세선", color: "$draw", width: 2, dash: "solid", extend: "right", opacity: 1 },
  { id: "builtin-resist", name: "주봉 저항선", color: "$up", width: 3, dash: "dashed", extend: "both", opacity: 1 },
  { id: "builtin-breakout", name: "단타 돌파선", color: "$accent", width: 2, dash: "solid", extend: "right", opacity: 1 },
  { id: "builtin-support", name: "지지선", color: "$accent", width: 2, dash: "solid", extend: "both", opacity: 1 },
  { id: "builtin-zone", name: "지지 매물대", color: "$down", width: 1, dash: "dotted", extend: "none", opacity: 0.85, fillOn: true, fillColor: "$down", fillOpacity: 0.14 },
];

export const isSemanticToken = (color: string): boolean => color.startsWith("$");

export function applyTemplateStyle(d: DrawingBody, tpl: DrawingTemplate): unknown {
  const bar = toolOf(d.tool)?.bar;
  if (!bar) return d.style;
  let style = d.style;
  if (bar.lineColor) style = bar.lineColor.set(style, tpl.color);
  if (bar.lineOpacity && tpl.opacity !== undefined) style = bar.lineOpacity.set(style, tpl.opacity);
  if (bar.width) style = bar.width.set(style, tpl.width);
  if (bar.dash) style = bar.dash.set(style, tpl.dash);
  if (bar.extend && tpl.extend) style = bar.extend.set(style, tpl.extend);
  if (bar.fill && tpl.fillColor) {
    style = bar.fill.set(style, {
      ...bar.fill.get(style),
      color: tpl.fillColor,
      ...(tpl.fillOn === undefined ? {} : { on: tpl.fillOn }),
      ...(tpl.fillOpacity === undefined ? {} : { opacity: tpl.fillOpacity }),
    });
  }
  return style;
}

export function buildTemplateFromDrawing(d: DrawingBody, name: string): DrawingTemplate | null {
  const bar = toolOf(d.tool)?.bar;
  if (!bar) return null;
  const fill = bar.fill?.get(d.style);
  return {
    id: `tpl-${Date.now()}`,
    name,
    color: bar.lineColor ? bar.lineColor.get(d.style) : "$draw",
    width: bar.width ? bar.width.get(d.style) : 2,
    dash: bar.dash ? bar.dash.get(d.style) : "solid",
    ...(bar.lineOpacity ? { opacity: bar.lineOpacity.get(d.style) } : {}),
    ...(bar.extend ? { extend: bar.extend.get(d.style) } : {}),
    ...(fill ? { fillOn: fill.on, fillColor: fill.color, fillOpacity: fill.opacity } : {}),
  };
}

export function matchesTemplate(d: DrawingBody, tpl: DrawingTemplate): boolean {
  const bar = toolOf(d.tool)?.bar;
  if (!bar) return false;
  if (bar.lineColor && bar.lineColor.get(d.style) !== tpl.color) return false;
  if (bar.width && bar.width.get(d.style) !== tpl.width) return false;
  if (bar.dash && bar.dash.get(d.style) !== tpl.dash) return false;
  if (bar.extend && tpl.extend !== undefined && bar.extend.get(d.style) !== tpl.extend) return false;
  if (bar.fill && tpl.fillColor !== undefined) {
    const fill = bar.fill.get(d.style);
    if (tpl.fillOn !== undefined && fill.on !== tpl.fillOn) return false;
    if (fill.color !== tpl.fillColor) return false;
  }
  return true;
}

export function upsertTemplate(saved: readonly DrawingTemplate[], next: DrawingTemplate): DrawingTemplate[] {
  const target = next.name.trim();
  const existing = saved.find((item) => item.name.trim() === target);
  const entry = existing ? { ...next, id: existing.id } : next;
  return [entry, ...saved.filter((item) => item.name.trim() !== target)].slice(0, 20);
}
