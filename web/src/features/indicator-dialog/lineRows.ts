import { applyPrimaryColor, colorLine, firstUnusedColor, hasLineWidth, initialColorsFor, isBarLine, partColor, setPartColor, shownColor, specLines, type IndicatorColor, type IndicatorSpec, type PlotLineId } from "../../chart/indicators/kinds";
import { isLineHidden, lineDashOf, lineGroupsOf, lineWidthOf, lineWidthStep, primaryLineOf, withLineLook, type LineDash, type LineGroup } from "../../chart/indicators/lineLook";
import { DEFAULT_ICHIMOKU_STYLE, type IchimokuStyle, type IndicatorConfig, type LineWidth } from "../../chart/settings";
import { draftSpecShape, draftStyle, type Draft } from "./indicatorForm";

export interface LinePaint {
  readonly color: IndicatorColor;
  readonly width: LineWidth;
  readonly dash: LineDash;
}

export interface LineRow extends LineGroup {
  readonly on: boolean;
  readonly locked: boolean;
  readonly paint: LinePaint | null;
}

const ICHIMOKU_SWITCH = {
  conversion: "showConversion",
  base: "showBase",
  spanA: "showSpanA",
  spanB: "showSpanB",
  lagging: "showLagging",
} as const satisfies Partial<Record<PlotLineId, keyof IchimokuStyle>>;

const CVD_SWITCH = {
  cvdWhale: "showWhale",
  cvdLarge: "showLarge",
  cvdMid: "showMid",
  cvdRetail: "showRetail",
} as const satisfies Partial<Record<PlotLineId, string>>;

const LINE_SWITCH_FIELDS: ReadonlySet<string> = new Set([...Object.values(CVD_SWITCH), "showBands"]);

export const isLineSwitchField = (key: string): boolean => LINE_SWITCH_FIELDS.has(key);

const styled = (draft: Draft): Pick<IndicatorConfig, "spec" | "style"> => ({ spec: draftSpecShape(draft.form), style: draftStyle(draft, draft.colors) });

const isIchimokuLine = (id: PlotLineId): id is keyof typeof ICHIMOKU_SWITCH => id in ICHIMOKU_SWITCH;
const isCvdLine = (id: PlotLineId): id is keyof typeof CVD_SWITCH => id in CVD_SWITCH;

function isLineOn(draft: Draft, spec: IndicatorSpec, id: PlotLineId): boolean {
  if (draft.form.kind === "ichimoku" && isIchimokuLine(id)) return (draft.ichimoku ?? DEFAULT_ICHIMOKU_STYLE)[ICHIMOKU_SWITCH[id]];
  return specLines(spec).includes(id) && !isLineHidden({ spec, style: draftStyle(draft, draft.colors) }, id);
}

export function lineRowsOf(draft: Draft): LineRow[] {
  const shown = styled(draft);
  const rows = lineGroupsOf(draft.form.kind).map((group) => ({ ...group, on: isLineOn(draft, shown.spec, group.parts[0]) }));
  const onlyOne = rows.filter((row) => row.on).length === 1 && draft.ichimoku?.showCloud !== true;
  return rows.map((row) => {
    const [id] = row.parts;
    return {
      ...row,
      locked: row.on && onlyOne,
      paint: isBarLine(id) ? null : {
        color: partColor(shown.spec, shown.style.colors, id),
        width: lineWidthStep(lineWidthOf(shown, id)),
        dash: lineDashOf(shown, id),
      },
    };
  });
}

const withText = (draft: Draft, key: string, value: string): Draft => ({ ...draft, form: { ...draft.form, text: { ...draft.form.text, [key]: value } } });
const withHidden = (draft: Draft, parts: readonly PlotLineId[], hidden: boolean): Draft => ({ ...draft, lines: withLineLook(draft.lines, parts, { hidden: hidden ? true : undefined }) });

function withCvdLine(draft: Draft, id: keyof typeof CVD_SWITCH): Draft {
  const before = draftSpecShape(draft.form);
  const next = withText(draft, CVD_SWITCH[id], "true");
  const kept = specLines(before).map((line) => partColor(before, draft.colors, line));
  const colors = specLines(draftSpecShape(next.form)).map((line) => kept[specLines(before).indexOf(line)] ?? firstUnusedColor(kept));
  return { ...next, colors };
}

export function switchLine(draft: Draft, { parts }: LineGroup, on: boolean): Draft {
  const [id] = parts;
  const { kind } = draft.form;
  if (kind === "ichimoku" && isIchimokuLine(id)) return { ...draft, ichimoku: { ...(draft.ichimoku ?? DEFAULT_ICHIMOKU_STYLE), [ICHIMOKU_SWITCH[id]]: on } };
  if (kind === "rsi" && id === "signal") return { ...draft, form: { ...draft.form, enabled: { ...draft.form.enabled, signal: on } } };
  const spec = draftSpecShape(draft.form);
  if (!on || specLines(spec).includes(id)) return withHidden(draft, parts, !on);
  const shown = withHidden(draft, parts, false);
  if (isCvdLine(id)) return withCvdLine(shown, id);
  if (kind !== "anchoredVwap") return shown;
  const otherBand = lineGroupsOf(kind).flatMap((group) => (group.parts.length > 1 && group.parts[0] !== id ? group.parts : []));
  return withHidden(withText(shown, "showBands", "true"), otherBand, true);
}

function pinnedDash(before: Draft, recolored: Draft, id: PlotLineId, chosen: LineDash | undefined): { dash?: LineDash } {
  if (chosen !== undefined) return { dash: chosen };
  const dash = lineDashOf(styled(before), id);
  return lineDashOf(styled(recolored), id) === dash ? {} : { dash };
}

export function paintLine(draft: Draft, { parts }: Pick<LineGroup, "parts">, patch: Partial<LinePaint>): Draft {
  const { spec } = styled(draft);
  const colors = patch.color === undefined ? draft.colors : parts.reduce<IndicatorColor[]>((held, id) => {
    const next = setPartColor(spec, held, id, patch.color!);
    return [...next, ...held.slice(next.length)];
  }, draft.colors);
  const recolored = { ...draft, colors };
  return {
    ...recolored,
    lines: withLineLook(draft.lines, parts, {
      ...(patch.width === undefined ? {} : { width: patch.width }),
      ...pinnedDash(draft, recolored, parts[0], patch.dash),
    }),
  };
}

export interface MainLook {
  readonly color: IndicatorColor | null;
  readonly width?: LineWidth;
  readonly dash?: LineDash;
}

export function mainLookOf(draft: Draft): MainLook | null {
  const shown = styled(draft);
  const { spec } = shown;
  const primary = primaryLineOf(spec);
  if (primary === undefined && !hasLineWidth(spec)) return null;
  return {
    color: colorLine(spec) === null ? null : shownColor(spec, draft.colors),
    ...(hasLineWidth(spec) ? { width: draft.width } : {}),
    ...(primary === undefined ? {} : { dash: lineDashOf(shown, primary) }),
  };
}

export function paintMain(draft: Draft, { color, width, dash }: Partial<LinePaint>): Draft {
  const { spec } = styled(draft);
  const primary = primaryLineOf(spec);
  const painted = { ...draft, ...(width === undefined ? {} : { width }), ...(color === undefined ? {} : { colors: applyPrimaryColor(spec, draft.colors, color) }) };
  if (primary === undefined) return painted;
  return { ...painted, lines: withLineLook(draft.lines, [primary], pinnedDash(draft, painted, primary, dash)) };
}

export function startColorsOf(draft: Draft, base: IndicatorColor): IndicatorColor[] {
  return initialColorsFor(draftSpecShape(draft.form), base);
}

export const paintAllLines = (draft: Draft, patch: Partial<LinePaint>): Draft =>
  lineRowsOf(draft).reduce((held, row) => (row.paint === null ? held : paintLine(held, row, patch)), draft);
