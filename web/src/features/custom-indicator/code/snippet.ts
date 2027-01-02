import { ENTRIES, findEntry } from "../dictionary/dictionary";
import type { DictionaryEntry } from "../dictionary/types";
import type { Accepts } from "./accepts";
import { applyChanges, type CodeChange } from "./change";
import { ASSIGN_OPS, blockEnd, codeCalls, codeLines, continuesBlock, definedNames, isBlankLine, isCode, isStatement, lineAt, targetsOf, tokenize, userNames } from "./lexer";
import { freshName } from "./names";
import { alertCalls, drawCalls, labelChange, plotCalls, quoted, type PlotCall } from "./plots";

export interface CodeSelection {
  readonly from: number;
  readonly to: number;
}

export interface DropSpot {
  readonly offset: number;
  readonly onText: boolean;
}

export interface SnippetPlan {
  readonly kind: "line" | "inline" | "replace" | "wrap" | "same";
  readonly changes: readonly CodeChange[];
  readonly source: string;
  readonly caret: number;
  readonly label: string;
}

export type LineOf = (entry: DictionaryEntry) => string;

const HOLE_WORDS = new Set(["and", "or", "not", "if", "else", "return"]);
const HOLE_OPS = new Set(["(", "[", ",", ...ASSIGN_OPS, "+", "-", "*", "/", "//", "%", "**", "<", ">", "<=", ">=", "==", "!="]);
const KEYWORDS = new Set(["def", "return", "if", "elif", "else", "for", "in", "and", "or", "not", "True", "False"]);

function planned(source: string, kind: SnippetPlan["kind"], changes: readonly CodeChange[], label: string): SnippetPlan {
  const [first] = changes;
  const caret = first ? first.from + first.insert.length : 0;
  return { kind, changes, source: applyChanges(source, changes), caret, label };
}

const targetStarts = (source: string): Set<number> => new Set(codeLines(source).flatMap((line) => targetsOf(line).map((token) => token.from)));

function relabelledBy(callsOf: (code: string) => PlotCall[], snippet: string, source: string): string {
  const taken = new Set(callsOf(source).map((drawn) => drawn.label));
  const labels = callsOf(snippet).flatMap((plot) => {
    const label = freshName(plot.label, taken);
    taken.add(label);
    return label === plot.label ? [] : [labelChange(plot, label)];
  });
  return applyChanges(snippet, labels);
}

const relabelled = (snippet: string, source: string) => relabelledBy(alertCalls, relabelledBy(drawCalls, snippet, source), source);

function barLoopNames(source: string): ReadonlySet<string> {
  return new Set(codeLines(source).flatMap((line) => {
    const [head, name, within, over] = line.tokens.filter(isCode);
    return head?.text === "for" && name && within?.text === "in" && over?.text === "bars" ? [name.text] : [];
  }));
}

function renamedVariables(snippet: string, source: string): string {
  const tokens = tokenize(snippet).filter(isCode);
  const taken = definedNames(source);
  const loopNames = barLoopNames(snippet);
  const renames = new Map([...definedNames(snippet)].filter((name) => taken.has(name) && !loopNames.has(name)).map((name) => [name, freshName(name, taken, "")]));
  const targets = targetStarts(snippet);
  const changes = tokens.flatMap((token, index) => {
    const name = token.kind === "name" ? renames.get(token.text) : undefined;
    const keyword = tokens[index + 1]?.text === "=" && !targets.has(token.from);
    return name && !keyword ? [{ from: token.from, to: token.to, insert: name }] : [];
  });
  return applyChanges(snippet, changes);
}

const fitted = (snippet: string, source: string) => relabelled(renamedVariables(snippet, source), source);

function plotLine(expression: string, ko: string, condition: boolean): string {
  return `plot(${condition ? `1 if ${expression} else 0` : expression}, ${quoted(ko)})`;
}

const DRAWS: ReadonlySet<string> = new Set(["plot", "mark", "fill", "background", "bar_color", "number", "alert"]);

function lineSnippet(entry: DictionaryEntry): string {
  if (entry.kind === "recipe") return entry.insert;
  if (entry.kind === "syntax") return DRAWS.has(entry.name) ? entry.insert : entry.example;
  return isStatement(entry.insert) ? entry.example : plotLine(entry.insert, entry.ko, entry.condition);
}

interface Expression {
  readonly text: string;
  readonly compound: boolean;
}

function expressionOf(entry: DictionaryEntry): Expression | null {
  if (entry.name === "param") return { text: entry.insert.slice(entry.insert.indexOf("param(")), compound: false };
  if (entry.kind === "recipe" || DRAWS.has(entry.name) || isStatement(entry.insert)) return null;
  return { text: entry.insert, compound: entry.kind === "syntax" && !entry.insert.endsWith("]") };
}

function atEndOfBlock(source: string, offset: number, text: string): CodeChange {
  if (source.trim() === "") return { from: 0, to: source.length, insert: text };
  const lines = codeLines(source);
  const index = lineAt(lines, offset);
  const line = lines[index]!;
  const following = lines.slice(index + 1).find((one) => !isBlankLine(one));
  const followedByBlock = following !== undefined && continuesBlock(following);
  if (isBlankLine(line) && !followedByBlock) return { from: line.from, to: line.to, insert: text };
  let end = blockEnd(lines, index);
  if (offset >= source.length) end = source.replace(/\s+$/, "").length;
  return { from: end, to: end, insert: `\n${text}` };
}

function lineChanges(source: string, offset: number, entry: DictionaryEntry): CodeChange[] {
  if (entry.name === "param") {
    if (plotCalls(source).length === 0 && source.trim() === "") return [{ from: 0, to: source.length, insert: entry.example }];
    const declaration = renamedVariables(entry.insert, source);
    return [{ from: 0, to: 0, insert: `${declaration}\n` }];
  }
  return [atEndOfBlock(source, offset, fitted(lineSnippet(entry), source))];
}

function holeAt(source: string, offset: number): boolean {
  const before = tokenize(source.slice(0, offset)).filter(isCode).at(-1);
  if (!before) return false;
  const continues = before.text === "(" || before.text === ",";
  if (!continues && source.slice(before.to, offset).includes("\n")) return false;
  return before.kind === "op" ? HOLE_OPS.has(before.text) : before.kind === "name" && HOLE_WORDS.has(before.text);
}

function inlineChange(source: string, selection: CodeSelection, expression: Expression): CodeChange {
  const bare = /[(\[,=]\s*$/.test(source.slice(0, selection.from));
  return { from: selection.from, to: selection.to, insert: expression.compound && !bare ? `(${expression.text})` : expression.text };
}

interface Target {
  readonly from: number;
  readonly to: number;
  readonly call: boolean;
  readonly name: string;
}

function targetAt(source: string, offset: number): Target | null {
  const tokens = tokenize(source).filter(isCode);
  const index = tokens.findIndex((token) => token.kind === "name" && token.from <= offset && offset <= token.to);
  const token = tokens[index];
  if (!token || KEYWORDS.has(token.text) || targetStarts(source).has(token.from) || tokens[index + 1]?.text === "=" || tokens[index - 1]?.text === "def") return null;
  if (tokens[index + 1]?.text !== "(") return { from: token.from, to: token.to, call: false, name: token.text };
  const call = codeCalls(source).find((one) => one.from === token.from);
  if (!call?.closed || call.name === "plot" || call.name === "param") return null;
  return { from: call.from, to: call.to, call: true, name: call.name };
}

function wrapped(entry: DictionaryEntry, inner: string): string | null {
  const first = entry.args[0]?.name;
  if (entry.kind !== "function" || entry.condition || isStatement(entry.insert) || (first !== "x" && first !== "a")) return null;
  const argument = codeCalls(entry.insert)[0]?.args[0];
  return argument ? applyChanges(entry.insert, [{ from: argument.from, to: argument.to, insert: inner }]) : null;
}

function targetPlan(source: string, target: Target, entry: DictionaryEntry): SnippetPlan | null {
  const old = source.slice(target.from, target.to);
  const known = userNames(source).at(target.from).has(target.name) ? undefined : findEntry(target.name);
  const named = known?.ko ?? target.name;
  if (entry.kind === "material" && !target.call) {
    if (known?.name === entry.name) return planned(source, "same", [], `이미 ${entry.ko}입니다`);
    return planned(source, "replace", [{ from: target.from, to: target.to, insert: entry.insert }], `${named} 대신 ${entry.ko}`);
  }
  if (!target.call && known?.kind === "function") return null;
  const insert = wrapped(entry, old);
  if (insert === null) return null;
  return planned(source, "wrap", [{ from: target.from, to: target.to, insert }], `${target.call ? "이 계산" : named}에 ${entry.ko} 씌우기`);
}

function firstAccepted(source: string, accepts: Accepts, candidates: readonly (() => SnippetPlan | null)[]): SnippetPlan | null {
  const checked = accepts(source);
  for (const candidate of candidates) {
    const plan = candidate();
    if (plan && (!checked || plan.kind === "same" || accepts(plan.source))) return plan;
  }
  return null;
}

const newLineLabel = (entry: DictionaryEntry) => (entry.kind === "recipe" ? `새 줄: ${entry.ko}` : `새 줄: ${entry.ko} 그리기`);
const ownLineCandidate = (source: string, offset: number, entry: DictionaryEntry, lineOf: LineOf) => () => planned(source, "line", [atEndOfBlock(source, offset, fitted(lineOf(entry), source))], newLineLabel(entry));
const lineCandidate = (source: string, offset: number, entry: DictionaryEntry, label: string) => () => planned(source, "line", lineChanges(source, offset, entry), label);

function inlineCandidate(source: string, selection: CodeSelection, entry: DictionaryEntry): () => SnippetPlan | null {
  return () => {
    const expression = expressionOf(entry);
    if (!expression || (selection.from === selection.to && !holeAt(source, selection.from))) return null;
    return planned(source, "inline", [inlineChange(source, selection, expression)], entry.ko);
  };
}

export function planInsert(source: string, selection: CodeSelection, entry: DictionaryEntry, accepts: Accepts, lineOf?: LineOf): SnippetPlan | null {
  const line = lineOf ? ownLineCandidate(source, selection.to, entry, lineOf) : lineCandidate(source, selection.to, entry, newLineLabel(entry));
  return firstAccepted(source, accepts, [inlineCandidate(source, selection, entry), line]);
}

export function planDrop(source: string, spot: DropSpot, entry: DictionaryEntry, accepts: Accepts): SnippetPlan | null {
  const at = { from: spot.offset, to: spot.offset };
  return firstAccepted(source, accepts, [
    () => {
      const target = spot.onText ? targetAt(source, spot.offset) : null;
      return target ? targetPlan(source, target, entry) : null;
    },
    inlineCandidate(source, at, entry),
    lineCandidate(source, spot.offset, entry, newLineLabel(entry)),
  ]);
}

export function planChartDrop(source: string, entry: DictionaryEntry, accepts: Accepts): SnippetPlan | null {
  const label = entry.kind === "recipe" ? entry.ko : entry.name === "param" ? "조절값 만들기" : `${entry.ko} 그리기`;
  return firstAccepted(source, accepts, [lineCandidate(source, source.length, entry, label)]);
}

export function entryOfSnippet(snippet: string): DictionaryEntry | null {
  return ENTRIES.find((entry) => entry.insert === snippet) ?? null;
}
