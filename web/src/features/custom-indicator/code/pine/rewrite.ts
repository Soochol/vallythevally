import { LEVEL, parseExpression, OURS, type Expr, type ExprToken } from "../expression";
import { applyChanges } from "../change";
import { codeLines, isCode, lineAt, type CodeLine, type CodeToken } from "../lexer";
import { noted, operand, PineRefusal, price, isPrice, wrap, type Note, type Operand } from "./operand";
import { PINE_PAIRS, type PinePair } from "./pairs";
import { addNotes, bindCall, pairNotes, translate, type OwnEnv } from "./translate";

export interface PineRewrite {
  readonly ours: string;
  readonly source: string;
}

interface Found {
  readonly name: string;
  readonly pair: PinePair;
  readonly line: CodeLine;
  readonly tokens: readonly CodeToken[];
  readonly first: number;
  readonly last: number;
}

const BEFORE_WHOLE = new Set(["(", "[", ",", "=", "+=", "-=", "*=", "/=", "return"]);
const AFTER_WHOLE = new Set([")", "]", ","]);

function closingOf(tokens: readonly CodeToken[], open: number): number {
  let depth = 0;
  for (let index = open; index < tokens.length; index += 1) {
    const { text } = tokens[index]!;
    depth += text === "(" || text === "[" ? 1 : text === ")" || text === "]" ? -1 : 0;
    if (depth === 0) return index;
  }
  return -1;
}

function found(source: string, offset: number, dotted: boolean): Found | null {
  const lines = codeLines(source);
  const line = lines[lineAt(lines, offset)]!;
  const tokens = line.tokens.filter(isCode);
  const at = tokens.findIndex((token) => token.from === offset);
  if (at < 0) return null;
  const first = dotted ? at - 2 : at;
  if (first < 0 || (dotted && (tokens[at - 1]!.text !== "." || tokens[first - 1]?.text === "."))) return null;
  const name = dotted ? `${tokens[first]!.text}.${tokens[at]!.text}` : tokens[at]!.text;
  const pair = PINE_PAIRS.get(name);
  if (!pair) return null;
  const called = tokens[at + 1]?.text === "(";
  const last = called ? closingOf(tokens, at + 1) : pair.variable ? at : -1;
  return last < 0 ? null : { name, pair, line, tokens, first, last };
}

function writer(source: string, tokens: readonly CodeToken[]) {
  return (node: Expr) => {
    const inside = tokens.filter((token) => token.from >= node.from && token.to <= node.to);
    const own = node.paren ? inside.slice(1, -1) : inside;
    return own.map((token, i) => {
      const gap = i === 0 ? "" : source.slice(own[i - 1]!.to, token.from);
      return `${/^[^\S\n]*$/.test(gap) ? gap : " "}${source.slice(token.from, token.to)}`;
    }).join("");
  };
}

function ownEnv(source: string, tokens: readonly CodeToken[]): OwnEnv {
  return {
    strict: false,
    name(name) {
      if (isPrice(name)) return price(name);
      const pair = PINE_PAIRS.get(name);
      return pair?.variable ? addNotes(pair.variable(), ...pairNotes(pair)) : operand(name, { type: "unknown", blank: "some", varies: true });
    },
    written: writer(source, tokens),
  };
}

interface Written {
  readonly code: string;
  readonly notes: readonly Note[];
}

function unpacked({ name, pair, tokens, first, last }: Found, source: string, node: Expr & { kind: "call" }): { from: number; lines: readonly Written[] } | null {
  const before = tokens.slice(0, first);
  const listed = before.length >= 2 && before.at(-1)!.text === "=" && before.slice(0, -1).every((token, i) => (i % 2 === 0 ? token.kind === "name" : token.text === ","));
  if (!listed || last !== tokens.length - 1 || !pair.outputs) return null;
  const targets = before.slice(0, -1).filter((_, i) => i % 2 === 0).map((token) => token.text);
  const made = pair.outputs(bindCall(pair, name, node.args, ownEnv(source, tokens)));
  if (targets.length !== made.single.length) return null;
  const notesOf = (value: Operand) => addNotes(value, ...pairNotes(pair)).notes;
  const from = before[0]!.from;
  const used = targets.map((target, i) => ({ target, value: made.single[i]! })).filter((one) => one.target !== "_");
  if (used.length === 0 || new Set(used.map((one) => one.target)).size !== used.length) return null;
  if (made.bundle && used.length === targets.length) {
    return { from, lines: [{ code: `${made.bundle.order.map((i) => targets[i]!).join(", ")} = ${made.bundle.value.text}`, notes: notesOf(made.bundle.value) }] };
  }
  const read = new Set(tokens.slice(first).filter((token) => token.kind === "name").map((token) => token.text));
  if (used.length > 1 && used.some((one) => read.has(one.target))) return null;
  return { from, lines: used.map((one) => ({ code: `${one.target} = ${wrap(one.value, LEVEL.conditional)}`, notes: notesOf(one.value) })) };
}

function inPlace(at: Found, source: string, node: Expr): { from: number; lines: readonly Written[] } {
  const value = translate(node, ownEnv(source, at.tokens));
  const before = at.tokens[at.first - 1]?.text;
  const after = at.tokens[at.last + 1]?.text;
  const whole = (before === undefined || BEFORE_WHOLE.has(before)) && (after === undefined || AFTER_WHOLE.has(after));
  return { from: at.tokens[at.first]!.from, lines: [{ code: whole ? value.text : wrap(value, LEVEL.atom), notes: value.notes }] };
}

function rewritten(source: string, at: Found): string | null {
  const span = at.tokens.slice(at.first, at.last + 1);
  const node = parseExpression(span as readonly ExprToken[], OURS);
  if (!node) return null;
  const tuple = at.pair.outputs !== undefined && !at.pair.emit;
  const made = tuple ? (node.kind === "call" ? unpacked(at, source, node) : null) : inPlace(at, source, node);
  if (!made) return null;
  const end = span.at(-1)!.to;
  const comments = at.line.tokens.filter((token) => token.kind === "comment");
  const trailing = at.line.tokens.at(-1)?.kind === "comment" ? at.line.tokens.at(-1)! : null;
  const swallowed = comments.filter((comment) => comment.from > made.from && comment.from < end);
  const lineEnd = at.line.tokens.at(-1)!.to;
  const indent = /^[^\S\n]*/.exec(source.slice(source.lastIndexOf("\n", made.from) + 1, made.from))![0];
  const carried = swallowed.map((comment) => comment.text.replace(/^#\s*/, "")).join(" ");
  const closing = (note: string, comment: CodeToken | null) => {
    if (note === "") return "";
    return comment ? ` · ${note}` : ` # ${note}`;
  };

  if (made.lines.length === 1) {
    const [only] = made.lines;
    const note = noted(carried, only!.notes);
    return applyChanges(source, [{ from: made.from, to: end, insert: only!.code }, { from: lineEnd, to: lineEnd, insert: closing(note, trailing) }]);
  }
  const old = trailing && trailing.from >= end ? trailing.text.replace(/^#\s*/, "") : "";
  const lines = made.lines.map((line, i) => {
    const note = noted(i === made.lines.length - 1 ? [old, carried].filter(Boolean).join(" ") : "", line.notes);
    return `${line.code}${note === "" ? "" : ` # ${note}`}`;
  });
  return applyChanges(source, [{ from: made.from, to: lineEnd, insert: lines.join(`\n${indent}`) }]);
}

export function pineRewrite(source: string, offset: number, dotted: boolean): PineRewrite | null {
  const at = found(source, offset, dotted);
  if (!at) return null;
  try {
    const next = rewritten(source, at);
    return next === null ? null : { ours: at.pair.ours, source: next };
  } catch (error) {
    if (error instanceof PineRefusal) return null;
    throw error;
  }
}
