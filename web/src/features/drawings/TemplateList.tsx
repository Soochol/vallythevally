import { useState } from "react";
import { drawingColor } from "../../chart/drawings/DrawingLayer";
import type { DrawingTemplate } from "../../chart/drawings/prefs";
import type { DrawingBody } from "../../chart/drawings/types";
import { useUiStore } from "../../stores/ui";
import { CloseIcon } from "../../ui/icons";
import { PopGroup } from "../overlay/PopoverFrame";
import { applyTemplateStyle, buildTemplateFromDrawing, BUILTIN_TEMPLATES, matchesTemplate, upsertTemplate } from "./templates";

const DASH_PATTERN = { solid: undefined, dashed: "5 3", dotted: "1.5 2.5" } as const;

function TemplateSample({ template }: { template: DrawingTemplate }) {
  const color = drawingColor(template.color);
  const x1 = template.extend === "left" || template.extend === "both" ? 0 : 7;
  const x2 = template.extend === "right" || template.extend === "both" ? 40 : 33;
  return (
    <svg viewBox="0 0 40 14" width="40" height="14" aria-hidden="true" className="flex-none">
      {template.fillOn && <rect x={x1} y="2" width={x2 - x1} height="10" fill={drawingColor(template.fillColor ?? template.color)} opacity={template.fillOpacity} />}
      <line x1={x1} y1="7" x2={x2} y2="7" stroke={color} strokeOpacity={template.opacity} strokeWidth={template.width} strokeDasharray={DASH_PATTERN[template.dash]} />
      <circle cx="7" cy="7" r="2" fill={color} />
      <circle cx="33" cy="7" r="2" fill={color} />
    </svg>
  );
}

export function SaveTemplate({ drawing }: { drawing: DrawingBody }) {
  const [name, setName] = useState<string | null>(null);
  const saved = useUiStore((s) => s.prefs.drawing.styleTemplates);
  if (name === null) return <button type="button" className="win-text-btn" onClick={() => setName("")}>+ 지금 모양 저장</button>;
  const trimmed = name.trim();
  const overwrites = trimmed.length > 0 && saved.some((s) => s.name.trim() === trimmed);
  const save = () => {
    const template = buildTemplateFromDrawing(drawing, trimmed || `내 템플릿 ${saved.length + 1}`);
    if (template) useUiStore.getState().setDrawingPrefs({ styleTemplates: upsertTemplate(saved, template) });
    setName(null);
  };
  return (
    <div className="draw-tpl-save">
      <input autoFocus type="text" className="draw-input" aria-label="새 템플릿 이름" placeholder="템플릿 이름" value={name} onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); save(); } }} />
      <button type="button" className="win-text-btn" onClick={save}>{overwrites ? "덮어쓰기" : "저장"}</button>
    </div>
  );
}

export function TemplateList({ drawing, change }: { drawing: DrawingBody; change(update: (d: DrawingBody) => DrawingBody): void }) {
  const saved = useUiStore((s) => s.prefs.drawing.styleTemplates);
  return (
    <PopGroup label="템플릿">
      <div className="draw-tpl-list">
        {[...saved, ...BUILTIN_TEMPLATES].map((template) => (
          <div key={template.id} className="draw-tpl-row">
            <button type="button" className="draw-tpl-apply" aria-pressed={matchesTemplate(drawing, template)} onClick={() => change((d) => ({ ...d, style: applyTemplateStyle(d, template) }))}>
              <TemplateSample template={template} />
              <span className="draw-tpl-name">{template.name}</span>
            </button>
            {saved.some((s) => s.id === template.id) && (
              <button type="button" className="draw-tpl-remove" aria-label={`${template.name} 삭제`} onClick={() => useUiStore.getState().setDrawingPrefs({ styleTemplates: saved.filter((s) => s.id !== template.id) })}><CloseIcon size={12} /></button>
            )}
          </div>
        ))}
      </div>
      <SaveTemplate drawing={drawing} />
    </PopGroup>
  );
}
