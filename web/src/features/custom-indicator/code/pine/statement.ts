import { parseExpression, PINE, type Expr, type ExprToken } from "../expression";
import { parseBranch, type Branch } from "./block";
import { BLOCK, COLOR, headReason, OWN_FUNCTION, TEXT, UNREADABLE, UNUSED } from "./reasons";
import type { PineStatement } from "./source";

export type CallNode = Expr & { kind: "call" };

export type Parsed =
  | { readonly kind: "refused"; readonly reason: string; readonly row: number | null; readonly color: Expr | null }
  | { readonly kind: "declare"; readonly target: string; readonly op: string; readonly persists: boolean; readonly types: readonly string[]; readonly value: Expr }
  | { readonly kind: "unpack"; readonly targets: readonly string[]; readonly value: Expr }
  | Branch
  | { readonly kind: "call"; readonly name: string; readonly call: CallNode };

export interface Assigned {
  readonly name: string;
  readonly op: string;
}

const ASSIGN = new Set(["=", ":=", "+=", "-=", "*=", "/=", "%="]);
const QUALIFIERS = new Set(["const", "simple", "series", "input", "float", "int", "bool"]);
const TYPE_REASONS = new Map([
  ["string", TEXT], ["color", COLOR],
  ["line", "선·상자·글자를 직접 그리는 함수는 옮길 수 없습니다"], ["label", "선·상자·글자를 직접 그리는 함수는 옮길 수 없습니다"], ["box", "선·상자·글자를 직접 그리는 함수는 옮길 수 없습니다"], ["table", "선·상자·글자를 직접 그리는 함수는 옮길 수 없습니다"],
  ["array", "배열·행렬·맵은 옮길 수 없습니다"], ["matrix", "배열·행렬·맵은 옮길 수 없습니다"], ["map", "배열·행렬·맵은 옮길 수 없습니다"],
]);

const step = (token: ExprToken) => (token.kind !== "op" ? 0 : "([{".includes(token.text) ? 1 : ")]}".includes(token.text) ? -1 : 0);

function openings(tokens: readonly ExprToken[]): ReadonlyMap<number, number> {
  const pairs = new Map<number, number>();
  const open: number[] = [];
  tokens.forEach((token, index) => {
    if (step(token) > 0) open.push(index);
    else if (step(token) < 0 && open.length > 0) pairs.set(index, open.pop()!);
  });
  return pairs;
}

function depths(tokens: readonly ExprToken[]): number[] {
  const closes = openings(tokens);
  const opens = new Set(closes.values());
  let depth = 0;
  return tokens.map((token, index) => {
    if (closes.has(index)) depth -= 1;
    const at = depth;
    if (opens.has(index) && token.kind === "op") depth += 1;
    return at;
  });
}

const refused = (reason: string, color: Expr | null = null): Parsed => ({ kind: "refused", reason, row: null, color });

export function parseStatement({ tokens, block, rows }: PineStatement): Parsed {
  return tokens[0]!.text === "if" && !ASSIGN.has(tokens[1]?.text ?? "") ? parseBranch(rows, parseLine) : parseLine({ tokens, block });
}

function parseLine({ tokens, block }: Pick<PineStatement, "tokens" | "block">): Parsed {
  const head = tokens[0]!.text;
  const byHead = tokens[1] && ASSIGN.has(tokens[1].text) ? undefined : headReason(head);
  if (byHead) return refused(byHead);
  if (tokens.some((token) => token.text === "=>")) return refused(block && tokens.some((token) => token.text === "switch") ? BLOCK : OWN_FUNCTION);
  if (block) return refused(headReason(tokens.find((token) => ["if", "switch", "for", "while"].includes(token.text))?.text ?? "") ?? BLOCK);
  const level = depths(tokens);
  if (tokens.some((token, i) => level[i] === 0 && token.text === ",")) return refused("한 줄에 여러 문장을 쓴 줄은 옮길 수 없습니다");
  const at = tokens.findIndex((token, i) => level[i] === 0 && ASSIGN.has(token.text));
  if (at < 0) {
    const value = parseExpression(tokens, PINE);
    if (value?.kind === "call" && value.callee.kind === "name") return { kind: "call", name: value.callee.name, call: value };
    return refused(value ? UNUSED : UNREADABLE);
  }
  const value = parseExpression(tokens.slice(at + 1), PINE);
  const op = tokens[at]!.text;
  const before = tokens.slice(0, at);
  if (before[0]?.text === "[" && before.at(-1)?.text === "]") {
    const inner = before.slice(1, -1);
    const listed = inner.every((token, i) => (i % 2 === 0 ? token.kind === "name" : token.text === ","));
    if (op !== "=" || !listed || !value) return refused(UNREADABLE);
    return { kind: "unpack", targets: inner.filter((_, i) => i % 2 === 0).map((token) => token.text), value };
  }
  const persists = before.length > 1 && head === "var";
  const target = before.at(-1);
  if (!target || target.kind !== "name" || before.at(-2)?.text === ".") return refused("이름 하나에 담는 줄만 옮길 수 있습니다");
  const types = before.slice(persists ? 1 : 0, -1).map((token) => token.text);
  const foreign = types.find((type) => !QUALIFIERS.has(type));
  if (foreign !== undefined) return refused(TYPE_REASONS.get(types.find((type) => TYPE_REASONS.has(type)) ?? "") ?? "이 자료형은 옮길 수 없습니다", foreign === "color" && types.at(-1) === "color" ? value : null);
  return value ? { kind: "declare", target: target.text, op, persists, types, value } : refused(UNREADABLE);
}

function rootName(tokens: readonly ExprToken[], at: number): string | null {
  let index = at;
  while (tokens[index - 1]?.text === "." && tokens[index - 2]?.kind === "name") index -= 2;
  return tokens[index]?.kind === "name" ? tokens[index]!.text : null;
}

export function assignedNames({ tokens }: PineStatement): Assigned[] {
  const level = depths(tokens);
  const opening = openings(tokens);
  const out: Assigned[] = [];
  const add = (name: string | null | undefined, op: string) => {
    if (name && name !== "_") out.push({ name, op });
  };
  for (const [i, token] of tokens.entries()) {
    const previous = tokens[i - 1];
    if (ASSIGN.has(token.text) && level[i] === 0) {
      if (previous?.text === "]") {
        const open = opening.get(i - 1) ?? i - 1;
        if (tokens[open - 1]?.kind === "name") add(rootName(tokens, open - 1), token.text);
        else tokens.slice(open + 1, i - 1).filter((part) => part.kind === "name").forEach((part) => add(part.text, token.text));
      } else {
        add(rootName(tokens, i - 1), token.text);
      }
    } else if (token.text === "=>" && previous?.text === ")") {
      add(rootName(tokens, (opening.get(i - 1) ?? 0) - 1), "=");
    } else if (level[i] === 0 && (previous?.text === "type" || previous?.text === "enum" || previous?.text === "as")) {
      add(token.kind === "name" ? token.text : null, "=");
    } else if (token.text === "for" && tokens[i + 1]?.text === "[") {
      const close = tokens.findIndex((part, at) => at > i && part.text === "]");
      tokens.slice(i + 2, close).filter((part) => part.kind === "name").forEach((part) => add(part.text, "="));
    } else if (token.text === "in" && previous?.kind === "name" && tokens[i - 2]?.text === "for") {
      add(previous.text, "=");
    }
  }
  return out;
}
