import type { ScrubField } from "../../../chart/indicators/scrubValue";
import { FUNCTIONS } from "../dictionary/functions";
import { keptValid, type Accepts } from "./accepts";
import { applyChanges, type CodeChange } from "./change";
import { blockEnd, codeCalls, codeLines, lineAt, targetsOf, userNames, type CodeArg, type CodeCall, type CodeToken } from "./lexer";
import { freshName } from "./names";

export const MAX_PLOTS = 16;
export const MAX_ALERTS = 16;
const LABEL_AT: Readonly<Record<string, number>> = { plot: 1, mark: 1, fill: 2, background: 1, bar_color: 1, number: 2 };
const NEXT_PERIODS = [10, 20, 60, 120, 200, 240, 300];
const SERIES_ARGS = new Set(["x", "a", "b", "c"]);
const PERIOD_STEP = 10;

export interface PlotCall {
  readonly call: CodeCall;
  readonly label: string;
  readonly labelSlot: { readonly from: number; readonly to: number; readonly prefix: string };
}

export interface CodeNumber {
  readonly from: number;
  readonly to: number;
  readonly value: number;
  readonly field: ScrubField;
  readonly of: string;
  readonly plot: string | null;
  readonly variable: string | null;
}

const READ_ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t", "\\": "\\", "'": "'", '"': '"' };
const WRITE_ESCAPES: Readonly<Record<string, string>> = { "\n": "\\n", "\t": "\\t", "\\": "\\\\", '"': '\\"' };

export const quoted = (text: string) => `"${text.replace(/[\n\t\\"]/g, (char) => WRITE_ESCAPES[char]!)}"`;
const unquoted = (text: string) => text.slice(1, -1).replace(/\\(.)/g, (written, char: string) => READ_ESCAPES[char] ?? written);

function loneName(tokens: readonly CodeToken[]): string | null {
  let inner = tokens;
  while (inner[0]?.text === "(" && inner.at(-1)?.text === ")") inner = inner.slice(1, -1);
  const [token] = inner;
  return inner.length === 1 && token?.kind === "name" && token.text !== "True" && token.text !== "False" ? token.text : null;
}

function namedByValue(call: CodeCall, value: CodeArg | undefined): PlotCall[] {
  const label = value ? loneName(value.tokens) : null;
  if (!value || label === null) return [];
  return [{ call, label, labelSlot: { from: value.to, to: value.to, prefix: value.keyword === null ? ", " : ", label=" } }];
}

export const alertCalls = (source: string): PlotCall[] => labelledCalls(source, { alert: 1 });

export const drawCalls = (source: string): PlotCall[] => labelledCalls(source, LABEL_AT);

function labelledCalls(source: string, labelAt: Readonly<Record<string, number>>): PlotCall[] {
  const own = userNames(source);
  return codeCalls(source).flatMap((call): PlotCall[] => {
    const at = Object.hasOwn(labelAt, call.name) && !own.at(call.from).has(call.name) ? labelAt[call.name]! : null;
    if (at === null) return [];
    const positional = call.args.filter((arg) => arg.keyword === null);
    const labelArg = call.args.find((arg) => arg.keyword === "label") ?? positional[at];
    if (!labelArg) return call.name === "plot" ? namedByValue(call, call.args.find((arg) => arg.keyword === "x") ?? positional[0]) : [];
    const token = labelArg.tokens[0];
    return token?.kind === "string" ? [{ call, label: unquoted(token.text), labelSlot: { from: labelArg.from, to: labelArg.to, prefix: "" } }] : [];
  });
}

export const labelChange = ({ labelSlot: { from, to, prefix } }: PlotCall, label: string): CodeChange => ({ from, to, insert: `${prefix}${quoted(label)}` });

export const plotCalls = (source: string): PlotCall[] => drawCalls(source).filter((drawn) => drawn.call.name === "plot");

const drawLabels = (calls: readonly PlotCall[]): Set<string> => new Set(calls.map((drawn) => drawn.label));

export function codeNumbers(source: string): CodeNumber[] {
  const plots = plotCalls(source);
  const lines = codeLines(source);
  const own = userNames(source);
  return codeCalls(source).flatMap((call) => {
    const entry = own.at(call.from).has(call.name) ? undefined : FUNCTIONS.find((one) => one.name === call.name);
    if (!entry) return [];
    return call.args.flatMap((arg, index) => {
      const spec = arg.keyword === null ? entry.args[index] : entry.args.find((one) => one.name === arg.keyword);
      const token = arg.tokens.length === 1 ? arg.tokens[0] : undefined;
      if (!spec || SERIES_ARGS.has(spec.name) || token?.kind !== "number") return [];
      const type = token.text.includes(".") || spec.step !== undefined ? "float" : "int";
      const [target, ...others] = targetsOf(lines[lineAt(lines, token.from)]!);
      return [{
        from: token.from,
        to: token.to,
        value: Number(token.text.replaceAll("_", "")),
        field: { key: spec.name, label: spec.label, type, ...(spec.step === undefined ? {} : { step: spec.step }) } satisfies ScrubField,
        of: entry.ko,
        plot: plots.find((plot) => plot.call.from <= token.from && token.to <= plot.call.to)?.label ?? null,
        variable: target && others.length === 0 ? target.text : null,
      }];
    });
  }).sort((a, b) => a.from - b.from);
}

export function ownNumber(numbers: readonly CodeNumber[], label: string): CodeNumber | null {
  const own = numbers.filter((number) => number.plot === label);
  return own.length === 1 ? own[0]! : null;
}

export interface Renamed {
  readonly from: string;
  readonly to: string;
}

export interface NumberEdit {
  readonly source: string;
  readonly renamed: Renamed | null;
}

export function renamePlot(source: string, from: string, to: string): NumberEdit {
  const drawn = drawCalls(source);
  const plot = drawn.find((one) => one.label === from);
  if (!plot || to.trim() === "" || to === from) return { source, renamed: null };
  const name = freshName(to, drawLabels(drawn.filter((one) => one !== plot)));
  return { source: applyChanges(source, [labelChange(plot, name)]), renamed: { from, to: name } };
}

const numberInLabel = (value: number) => new RegExp(`(?<![\\d.])${String(value).replace(".", "\\.")}(?![\\d.])`);

export function relabelForNumber(source: string, label: string, from: number, to: number): NumberEdit {
  const written = drawCalls(source).find((one) => one.label === label)?.labelSlot.prefix === "";
  if (!written || !numberInLabel(from).test(label)) return { source, renamed: null };
  return renamePlot(source, label, label.replace(numberInLabel(from), String(to)));
}

export const isOwnNumber = (source: string, at: CodeNumber) => at.plot !== null && ownNumber(codeNumbers(source), at.plot)?.from === at.from;

function statementOf(source: string, plot: PlotCall): { from: number; to: number } {
  const lines = codeLines(source);
  const first = lines[lineAt(lines, plot.call.from)]!;
  return { from: first.from, to: lines[lineAt(lines, plot.call.to)]!.to };
}

export function removeDrawn(source: string, label: string, accepts: Accepts): string {
  const plot = drawCalls(source).find((one) => one.label === label);
  if (!plot) return source;
  const { from, to } = statementOf(source, plot);
  const change: CodeChange = to < source.length ? { from, to: to + 1, insert: "" } : { from: Math.max(0, from - 1), to, insert: "" };
  const next = applyChanges(source, [change]);
  const stillDraws = codeCalls(next).some((call) => call.name === "alert" || Object.hasOwn(LABEL_AT, call.name));
  return stillDraws && keptValid(source, next, accepts) ? next : source;
}

export interface AddedPlot {
  readonly source: string;
  readonly label: string;
  readonly copiedFrom: string;
}

export function addPlotLine(source: string, accepts: Accepts): AddedPlot | null {
  const plots = plotCalls(source);
  const numbers = codeNumbers(source);
  const base = plots.map((plot) => ({ plot, number: ownNumber(numbers, plot.label) })).filter((one) => one.number?.field.type === "int").at(-1);
  const drawn = drawCalls(source);
  if (!base?.number || drawn.length >= MAX_PLOTS) return null;
  const { plot, number } = base;
  const used = new Set(numbers.map((one) => one.value));
  const value = NEXT_PERIODS.find((period) => period > number.value && !used.has(period)) ?? number.value + PERIOD_STEP;
  const wanted = numberInLabel(number.value).test(plot.label) ? plot.label.replace(numberInLabel(number.value), String(value)) : `${plot.label} ${value}`;
  const label = freshName(wanted, drawLabels(drawn));
  const { from, to } = statementOf(source, plot);
  const named = labelChange(plot, label);
  const copy = applyChanges(source.slice(from, to), [
    { from: number.from - from, to: number.to - from, insert: String(value) },
    { ...named, from: named.from - from, to: named.to - from },
  ]);
  const lines = codeLines(source);
  const end = blockEnd(lines, lineAt(lines, to));
  const next = applyChanges(source, [{ from: end, to: end, insert: `\n${copy}` }]);
  return keptValid(source, next, accepts) ? { source: next, label, copiedFrom: plot.label } : null;
}
