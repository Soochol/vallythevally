export const LEVEL = { conditional: 1, or: 2, and: 3, not: 4, equality: 4, compare: 5, bitor: 6, bitxor: 7, bitand: 8, shift: 9, sum: 10, term: 11, unary: 12, power: 13, atom: 14 } as const;

export const MAX_DEPTH = 200;

export interface ExprToken {
  readonly kind: "name" | "number" | "string" | "color" | "op" | "comment" | "newline";
  readonly text: string;
  readonly from: number;
  readonly to: number;
}

export interface ExprArg {
  readonly name: string | null;
  readonly value: Expr;
}

interface Span {
  readonly from: number;
  readonly to: number;
  readonly paren: boolean;
  readonly depth: number;
}

export type ExprShape =
  | { readonly kind: "number" | "string" | "color"; readonly text: string }
  | { readonly kind: "name"; readonly name: string }
  | { readonly kind: "member"; readonly value: Expr; readonly name: string }
  | { readonly kind: "unary"; readonly op: string; readonly operand: Expr; readonly opFrom: number; readonly opTo: number }
  | { readonly kind: "binary"; readonly op: string; readonly left: Expr; readonly right: Expr; readonly opFrom: number; readonly opTo: number }
  | { readonly kind: "compare"; readonly first: Expr; readonly rest: readonly { readonly op: string; readonly operand: Expr }[] }
  | { readonly kind: "conditional"; readonly test: Expr; readonly then: Expr; readonly otherwise: Expr }
  | { readonly kind: "call"; readonly callee: Expr; readonly args: readonly ExprArg[] }
  | { readonly kind: "subscript"; readonly value: Expr; readonly index: Expr }
  | { readonly kind: "list"; readonly items: readonly Expr[] };

export type Expr = Span & ExprShape;

interface Infix {
  readonly level: number;
  readonly shape: "binary" | "compare";
  readonly right: number;
}

export interface Grammar {
  readonly infix: ReadonlyMap<string, Infix>;
  readonly prefix: ReadonlyMap<string, number>;
  readonly conditional: "if" | "?";
  readonly chains: boolean;
  readonly lists: boolean;
}

const left = (level: number, ...ops: string[]) => ops.map((op): [string, Infix] => [op, { level, shape: "binary", right: level + 1 }]);
const compares = (level: number, ...ops: string[]) => ops.map((op): [string, Infix] => [op, { level, shape: "compare", right: level + 1 }]);

export const OURS: Grammar = {
  infix: new Map([
    ...left(LEVEL.or, "or"),
    ...left(LEVEL.and, "and"),
    ...compares(LEVEL.compare, "==", "!=", "<", ">", "<=", ">="),
    ...left(LEVEL.bitor, "|"),
    ...left(LEVEL.bitxor, "^"),
    ...left(LEVEL.bitand, "&"),
    ...left(LEVEL.shift, "<<", ">>"),
    ...left(LEVEL.sum, "+", "-"),
    ...left(LEVEL.term, "*", "/", "//", "%"),
    ["**", { level: LEVEL.power, shape: "binary", right: LEVEL.unary }],
  ]),
  prefix: new Map([["not", LEVEL.not], ["-", LEVEL.unary], ["+", LEVEL.unary], ["~", LEVEL.unary]]),
  conditional: "if",
  chains: true,
  lists: false,
};

export const PINE: Grammar = {
  infix: new Map([
    ...left(LEVEL.or, "or"),
    ...left(LEVEL.and, "and"),
    ...compares(LEVEL.equality, "==", "!="),
    ...compares(LEVEL.compare, "<", ">", "<=", ">="),
    ...left(LEVEL.sum, "+", "-"),
    ...left(LEVEL.term, "*", "/", "%"),
  ]),
  prefix: new Map([["not", LEVEL.unary], ["-", LEVEL.unary], ["+", LEVEL.unary]]),
  conditional: "?",
  chains: false,
  lists: true,
};

export function levelOf(node: Expr): number {
  if (node.kind === "conditional") return LEVEL.conditional;
  if (node.kind === "compare") return LEVEL.compare;
  if (node.kind === "binary") return OURS.infix.get(node.op)!.level;
  if (node.kind === "unary") return node.op === "not" ? LEVEL.not : LEVEL.unary;
  return LEVEL.atom;
}

export function childrenOf(node: Expr): readonly Expr[] {
  switch (node.kind) {
    case "member":
      return [node.value];
    case "unary":
      return [node.operand];
    case "binary":
      return [node.left, node.right];
    case "compare":
      return [node.first, ...node.rest.map((part) => part.operand)];
    case "conditional":
      return [node.then, node.test, node.otherwise];
    case "call":
      return [node.callee, ...node.args.map((arg) => arg.value)];
    case "subscript":
      return [node.value, node.index];
    case "list":
      return node.items;
    default:
      return [];
  }
}

export function namesIn(node: Expr): string[] {
  return node.kind === "name" ? [node.name] : childrenOf(node).flatMap(namesIn);
}

function joinShifts(tokens: readonly ExprToken[]): ExprToken[] {
  const out: ExprToken[] = [];
  for (const token of tokens) {
    const last = out.at(-1);
    if (last && (token.text === "<" || token.text === ">") && last.text === token.text && last.to === token.from) {
      out[out.length - 1] = { ...last, text: token.text + token.text, to: token.to };
    } else {
      out.push(token);
    }
  }
  return out;
}

class Unparsed extends Error {}

export function parseExpression(source: readonly ExprToken[], grammar: Grammar): Expr | null {
  const tokens = joinShifts(source);
  let at = 0;
  let nesting = 0;

  const fail = (): never => {
    throw new Unparsed();
  };
  const peek = (ahead = 0) => tokens[at + ahead];
  const word = (ahead = 0) => {
    const token = peek(ahead);
    return token && (token.kind === "op" || token.kind === "name") ? token.text : null;
  };
  const take = () => tokens[at++] ?? fail();
  const expect = (text: string) => (word() === text ? take() : fail());

  const make = (shape: ExprShape, from: number, to: number, children: readonly Expr[]): Expr => {
    const depth = children.reduce((most, child) => Math.max(most, child.depth), 0) + 1;
    if (depth > MAX_DEPTH) fail();
    return { ...shape, from, to, paren: false, depth } as Expr;
  };

  const items = (close: string, item: () => void) => {
    while (word() !== close) {
      item();
      if (word() !== ",") break;
      take();
    }
    return expect(close);
  };

  function atom(): Expr {
    const token = take();
    if (token.kind === "number" || token.kind === "string" || token.kind === "color") return make({ kind: token.kind, text: token.text }, token.from, token.to, []);
    if (token.kind === "name") {
      if (grammar.infix.has(token.text) || grammar.prefix.has(token.text) || token.text === "if" || token.text === "else") fail();
      return make({ kind: "name", name: token.text }, token.from, token.to, []);
    }
    if (token.text === "(") {
      const inner = expression(LEVEL.conditional);
      const close = expect(")");
      return { ...inner, from: token.from, to: close.to, paren: true };
    }
    if (token.text === "[" && grammar.lists) {
      const list: Expr[] = [];
      const close = items("]", () => list.push(expression(LEVEL.conditional)));
      return make({ kind: "list", items: list }, token.from, close.to, list);
    }
    return fail();
  }

  function primary(): Expr {
    let node = atom();
    for (;;) {
      if (word() === "(") {
        take();
        const args: ExprArg[] = [];
        const close = items(")", () => {
          const named = peek()?.kind === "name" && word(1) === "=" && word(2) !== "=";
          const name = named ? take().text : null;
          if (named) take();
          args.push({ name, value: expression(LEVEL.conditional) });
        });
        node = make({ kind: "call", callee: node, args }, node.from, close.to, [node, ...args.map((arg) => arg.value)]);
      } else if (word() === "[") {
        take();
        const index = expression(LEVEL.conditional);
        const close = expect("]");
        node = make({ kind: "subscript", value: node, index }, node.from, close.to, [node, index]);
      } else if (word() === ".") {
        take();
        const name = take();
        if (name.kind !== "name") fail();
        node = node.kind === "name" && !node.paren
          ? make({ kind: "name", name: `${node.name}.${name.text}` }, node.from, name.to, [])
          : make({ kind: "member", value: node, name: name.text }, node.from, name.to, [node]);
      } else {
        return node;
      }
    }
  }

  function unary(min: number): Expr {
    const op = word();
    const level = op === null ? undefined : grammar.prefix.get(op);
    if (op === null || level === undefined) return primary();
    const loosest = op === "not" && level === LEVEL.not ? LEVEL.not : LEVEL.power;
    if (min > loosest) fail();
    const token = take();
    const operand = expression(level);
    return make({ kind: "unary", op, operand, opFrom: token.from, opTo: token.to }, token.from, operand.to, [operand]);
  }

  function infix(min: number): Expr {
    let node = unary(min);
    for (;;) {
      const op = word();
      const found = op === null ? undefined : grammar.infix.get(op);
      if (op === null || !found || found.level < min) return node;
      const token = take();
      if (found.shape === "compare") {
        const rest = [{ op, operand: expression(found.right) }];
        while (grammar.chains) {
          const next = word();
          if (next === null || grammar.infix.get(next)?.shape !== "compare") break;
          take();
          rest.push({ op: next, operand: expression(found.right) });
        }
        node = make({ kind: "compare", first: node, rest }, node.from, rest.at(-1)!.operand.to, [node, ...rest.map((part) => part.operand)]);
      } else {
        const rightSide = expression(found.right);
        node = make({ kind: "binary", op, left: node, right: rightSide, opFrom: token.from, opTo: token.to }, node.from, rightSide.to, [node, rightSide]);
      }
    }
  }

  function expression(min: number): Expr {
    nesting += 1;
    if (nesting > MAX_DEPTH) fail();
    let node = infix(min);
    if (min <= LEVEL.conditional && word() === grammar.conditional) {
      take();
      if (grammar.conditional === "if") {
        const test = expression(LEVEL.or);
        expect("else");
        const otherwise = expression(LEVEL.conditional);
        node = make({ kind: "conditional", test, then: node, otherwise }, node.from, otherwise.to, [node, test, otherwise]);
      } else {
        const then = expression(LEVEL.conditional);
        expect(":");
        const otherwise = expression(LEVEL.conditional);
        node = make({ kind: "conditional", test: node, then, otherwise }, node.from, otherwise.to, [node, then, otherwise]);
      }
    }
    nesting -= 1;
    return node;
  }

  try {
    const node = expression(LEVEL.conditional);
    return at === tokens.length ? node : null;
  } catch (error) {
    if (error instanceof Unparsed) return null;
    throw error;
  }
}
