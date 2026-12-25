import { type ReactNode, useRef } from "react";
import { TEXT_SIZE } from "../../chart/drawings/styleKit";
import type { StyleField } from "../../chart/drawings/toolSpec";
import type { TextStyle } from "../../chart/drawings/types";
import { ColorPicker } from "../color/ColorPicker";
import { Select } from "../menu/Select";
import { PopGroup, PopRow, PopSwitchRow, PopToggle, PopToggles } from "../overlay/PopoverFrame";
import { Segmented } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import { INPUT } from "./fieldClass";
import { LevelsEditor } from "./LevelsEditor";
import { LineButton, type LineLook } from "./LineButton";
import { NumberField } from "./NumberField";

type Field = StyleField<unknown>;
type LineField = Extract<Field, { kind: "color" | "width" | "dash" }>;
type ToggleField = Extract<Field, { kind: "toggle" }>;
type SelectField = Extract<Field, { kind: "select" }>;
type FieldRun =
  | { readonly kind: "selectPair"; readonly fields: readonly [SelectField, SelectField] }
  | { readonly kind: "line"; readonly label: string; readonly fields: readonly LineField[] }
  | { readonly kind: "toggles"; readonly fields: readonly ToggleField[] }
  | { readonly kind: "single"; readonly field: Exclude<Field, LineField | ToggleField> };

export interface LevelPrices {
  readonly prices: readonly number[] | null;
  readonly format: (price: number) => string;
}

const LINE_PART_LABEL = / (색|굵기|모양)$/;
const SEGMENTED_OPTION_LIMIT = 4;
const HALF_WIDTH_OPTION_LIMIT = 2;

const isHalfWidth = (field: SelectField): boolean => field.options.length <= HALF_WIDTH_OPTION_LIMIT;

export function fieldRuns(fields: readonly Field[]): FieldRun[] {
  const runs: FieldRun[] = [];
  for (const field of fields) {
    const last = runs.at(-1);
    if (field.kind === "toggle") {
      if (last?.kind === "toggles") runs[runs.length - 1] = { ...last, fields: [...last.fields, field] };
      else runs.push({ kind: "toggles", fields: [field] });
    } else if (field.kind === "color" || field.kind === "width" || field.kind === "dash") {
      const label = field.label.replace(LINE_PART_LABEL, "");
      if (last?.kind === "line" && last.label === label && last.fields.every((item) => item.kind !== field.kind)) runs[runs.length - 1] = { ...last, fields: [...last.fields, field] };
      else runs.push({ kind: "line", label, fields: [field] });
    } else if (field.kind === "select" && last?.kind === "single" && last.field.kind === "select" && isHalfWidth(field) && isHalfWidth(last.field)) {
      runs[runs.length - 1] = { kind: "selectPair", fields: [last.field, field] };
    } else runs.push({ kind: "single", field });
  }
  return runs;
}

export function ColorInput({ label, value, compact = false, onChange }: { label: string; value: string; compact?: boolean; onChange(v: string): void }) {
  const snapshot = useRef(value);
  return <ColorPicker label={label} value={value} compact={compact} onOpen={() => { snapshot.current = value; }} onChange={onChange} onRevert={() => onChange(snapshot.current)} />;
}

function lookOf(fields: readonly LineField[], style: unknown): LineLook {
  return fields.reduce<LineLook>((look, field) => {
    switch (field.kind) {
      case "color": return { ...look, color: field.lens.get(style) };
      case "width": return { ...look, width: field.lens.get(style) };
      case "dash": return { ...look, dash: field.lens.get(style) };
    }
  }, {});
}

function withLook(fields: readonly LineField[], style: unknown, look: LineLook): unknown {
  return fields.reduce((next, field) => {
    if (field.kind === "color") return look.color === undefined ? next : field.lens.set(next, look.color);
    if (field.kind === "width") return look.width === undefined ? next : field.lens.set(next, look.width);
    return look.dash === undefined ? next : field.lens.set(next, look.dash);
  }, style);
}

function TextAppearance({ value, change }: { value: TextStyle; change(v: TextStyle): void }) {
  return (
    <>
      <PopRow label="글자 색"><ColorInput compact label="글자 색" value={value.color} onChange={(color) => change({ ...value, color })} /></PopRow>
      <PopRow label="크기"><NumberField label="크기" unit="px" min={TEXT_SIZE.min} max={TEXT_SIZE.max} value={value.size} onChange={(size) => change({ ...value, size })} /></PopRow>
      <PopToggles>
        <PopToggle label="굵게" checked={value.bold} onChange={(bold) => change({ ...value, bold })} />
        <PopToggle label="기울임" checked={value.italic} onChange={(italic) => change({ ...value, italic })} />
      </PopToggles>
    </>
  );
}

export function StyleFields({ fields, style, text, levelPrices, change, setText }: { fields: readonly Field[]; style: unknown; text: string | null; levelPrices?: LevelPrices; change(v: unknown): void; setText(v: string): void }) {
  const set = <V,>(lens: { set(s: unknown, value: V): unknown }, value: V) => change(lens.set(style, value));
  const single = (field: Extract<FieldRun, { kind: "single" }>["field"]): ReactNode => {
    switch (field.kind) {
      case "number": return <PopRow key={field.label} label={field.label}><NumberField label={field.label} min={field.min} max={field.max} step={field.step} unit={field.unit} value={field.lens.get(style)} onChange={(v) => set(field.lens, v)} /></PopRow>;
      case "select": return field.options.length > SEGMENTED_OPTION_LIMIT
        ? <PopRow key={field.label} label={field.label}><Select label={field.label} className={INPUT} value={field.lens.get(style)} onChange={(value) => set(field.lens, value)} options={field.options} /></PopRow>
        : <div className="draw-choice" key={field.label}><span className="pop-row-label">{field.label}</span><Segmented variant="plain" mode="pressed" className="pop-seg-full" label={field.label} options={field.options} value={field.lens.get(style)} onChange={(value) => set(field.lens, value)} /></div>;
      case "text": return field.multiline
        ? <textarea key={field.label} aria-label={field.label} placeholder={field.label} className={INPUT} value={text ?? ""} onChange={(e) => setText(e.target.value)} rows={2} />
        : <input key={field.label} aria-label={field.label} placeholder={field.label} className={INPUT} value={text ?? ""} onChange={(e) => setText(e.target.value)} />;
      case "textStyle": return <TextAppearance key={field.label} value={field.lens.get(style)} change={(v) => set(field.lens, v)} />;
      case "stroke": {
        const { color, width, dash } = field.lens.get(style);
        const patch = (look: LineLook) => set(field.lens, { ...field.lens.get(style), ...look });
        return <PopRow key={field.label} label={field.label}><LineButton label={field.label} look={{ color, width, dash }} onChange={patch} capture={() => () => patch({ color, width, dash })} /></PopRow>;
      }
      case "fill": {
        const v = field.lens.get(style);
        return (
          <PopRow key={field.label} label={field.label} className="draw-fill-row">
            <input aria-label={`${field.label} 불투명도`} type="range" min={0} max={1} step={0.01} value={v.opacity} onChange={(e) => set(field.lens, { ...v, opacity: Number(e.target.value) })} />
            <output className="draw-mono">{Math.round(v.opacity * 100)}%</output>
            <ColorInput compact label={`${field.label} 색`} value={v.color} onChange={(color) => set(field.lens, { ...v, color })} />
            <Switch size="sm" ariaLabel={`${field.label} 켜기`} checked={v.on} onChange={(on) => set(field.lens, { ...v, on })} />
          </PopRow>
        );
      }
      case "levels": return <PopGroup key={field.label} label={field.label}><LevelsEditor levels={field.lens.get(style)} max={field.max} prices={levelPrices?.prices} formatPrice={levelPrices?.format} onChange={(levels) => set(field.lens, levels)} /></PopGroup>;
    }
  };
  return <>{fieldRuns(fields).map((run) => {
    if (run.kind === "single") return single(run.field);
    if (run.kind === "selectPair") return <div className="draw-choice-pair" key={run.fields[0].label}>{run.fields.map(single)}</div>;
    if (run.kind === "line") {
      const patch = (look: LineLook) => change(withLook(run.fields, style, look));
      const look = lookOf(run.fields, style);
      return <PopRow key={run.fields[0]?.label} label={run.label}><LineButton label={run.label} look={look} onChange={patch} capture={() => () => patch(look)} /></PopRow>;
    }
    const [only] = run.fields;
    if (run.fields.length === 1 && only) return <PopSwitchRow key={only.label} label={only.label} checked={only.lens.get(style)} onChange={(v) => set(only.lens, v)} />;
    return <PopToggles key={only?.label}>{run.fields.map((field) => <PopToggle key={field.label} label={field.label} checked={field.lens.get(style)} onChange={(v) => set(field.lens, v)} />)}</PopToggles>;
  })}</>;
}
