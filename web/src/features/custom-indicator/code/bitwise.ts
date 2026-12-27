import { childrenOf, LEVEL, levelOf, OURS, parseExpression, type Expr, type ExprToken } from "./expression";
import { applyChanges, type CodeChange } from "./change";
import { codeLines, isCode, lineAt, type CodeToken } from "./lexer";

export const BITWISE_WORDS: Readonly<Record<string, string>> = { "&": "and", "|": "or", "~": "not" };

const WORD_LEVELS: Readonly<Record<string, number>> = { "&": LEVEL.and, "|": LEVEL.or, "~": LEVEL.not };
const LEADING = new Set(["if", "elif", "else", "while", "return"]);
const SEPARATORS = new Set(["=", "+=", "-=", "*=", "/=", ",", ":", ";"]);

const opOf = (node: Expr) => (node.kind === "binary" || node.kind === "unary" ? node.op : "");
const newLevel = (node: Expr) => WORD_LEVELS[opOf(node)] ?? levelOf(node);

function required(node: Expr): readonly number[] {
  switch (node.kind) {
    case "binary": {
      if (node.op === "**") return [LEVEL.atom, LEVEL.unary];
      const level = newLevel(node);
      return [level, level + 1];
    }
    case "unary":
      return [newLevel(node)];
    case "compare":
      return childrenOf(node).map(() => LEVEL.bitor);
    case "conditional":
      return [LEVEL.or, LEVEL.or, LEVEL.conditional];
    case "call":
      return [LEVEL.atom, ...node.args.map(() => LEVEL.conditional)];
    case "subscript":
      return [LEVEL.atom, LEVEL.conditional];
    case "member":
      return [LEVEL.atom];
    default:
      return childrenOf(node).map(() => LEVEL.conditional);
  }
}

function spaced(source: string, from: number, to: number, op: string): CodeChange {
  const before = source[from - 1] ?? "";
  const after = source[to] ?? "";
  const glued = op === "~" ? /[\p{L}\p{N}_)\]'"]/u : /\S/;
  return { from, to, insert: `${glued.test(before) ? " " : ""}${BITWISE_WORDS[op]}${/\S/.test(after) ? " " : ""}` };
}

function changesOf(source: string, node: Expr): CodeChange[] {
  const own = (node.kind === "binary" || node.kind === "unary") && Object.hasOwn(BITWISE_WORDS, node.op) ? [spaced(source, node.opFrom, node.opTo, node.op)] : [];
  const needs = required(node);
  return [
    ...own,
    ...childrenOf(node).flatMap((child, i) => {
      const wrapped = !child.paren && newLevel(child) < needs[i]!;
      return [...(wrapped ? [{ from: child.from, to: child.from, insert: "(" }, { from: child.to, to: child.to, insert: ")" }] : []), ...changesOf(source, child)];
    }),
  ];
}

function segments(tokens: readonly CodeToken[]): CodeToken[][] {
  const out: CodeToken[][] = [[]];
  let depth = 0;
  for (const token of LEADING.has(tokens[0]?.text ?? "") ? tokens.slice(1) : tokens) {
    const { text } = token;
    depth += text === "(" || text === "[" ? 1 : text === ")" || text === "]" ? -1 : 0;
    if (depth === 0 && SEPARATORS.has(text)) out.push([]);
    else out.at(-1)!.push(token);
  }
  return out.filter((segment) => segment.length > 0);
}

export function withoutBitwise(source: string, offset: number): string | null {
  const lines = codeLines(source);
  const tokens = lines[lineAt(lines, offset)]!.tokens.filter(isCode);
  const changes: CodeChange[] = [];
  for (const segment of segments(tokens)) {
    if (!segment.some((token) => Object.hasOwn(BITWISE_WORDS, token.text))) continue;
    const node = parseExpression(segment as readonly ExprToken[], OURS);
    if (!node) return null;
    changes.push(...changesOf(source, node));
  }
  return changes.length === 0 ? null : applyChanges(source, changes);
}
