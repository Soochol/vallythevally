import { expect, test } from "vitest";
import { outerOf, parseStrategy, type Expr, type Statement } from "./strategyParse";

const only = (source: string) => {
  const statement = parseStrategy(source)![0]!;
  if (statement.kind !== "assign") throw new Error(statement.kind);
  return statement.value;
};

const slice = (source: string, expr: Expr) => source.slice(expr.start, expr.end);

test.each(["x = (a + b) > c", "x = a > (b + c)", "x = ((a) and (b or c)) or d", "x = not (a and b)", "x = -(a) * b", "x = (a)[1] + 1", "x = f((a), (b + 1)) > 2"])("괄호가 든 식의 원문 조각은 괄호 짝이 맞는다: %s", (source) => {
  const value = only(source);
  expect(slice(source, value)).toBe(source.slice(4));
});

test("괄호로 싼 식은 자기 범위를 그대로 두고 바깥 범위만 넓힌다", () => {
  const source = "x = ((a + b)) > c";
  const value = only(source);
  if (value.kind !== "compare") throw new Error(value.kind);
  expect(slice(source, value.left)).toBe("a + b");
  expect(source.slice(outerOf(value.left).start, outerOf(value.left).end)).toBe("((a + b))");
});

test.each(["a < b < c", "a if b else c", "(a if b else c)", "1 <= a < 3"])("옮길 수 없는 식은 그 식만 불투명해지고 문장은 읽힌다: %s", (text) => {
  const source = `x = ${text}`;
  const value = only(source);
  expect(value.kind).toBe("opaque");
  expect(source.slice(outerOf(value).start, outerOf(value).end)).toBe(text);
});

test("불투명한 식은 and의 한쪽일 때 다른 쪽을 가리지 않는다", () => {
  const value = only("x = close > open and (1 if close > open else 0)");
  expect(value.kind === "logic" && [value.left.kind, value.right.kind]).toEqual(["compare", "opaque"]);
});

const shape = (statement: Statement) => ({ kind: statement.kind, line: statement.line, endLine: statement.endLine, assigns: statement.kind === "unreadable" ? statement.assigns.sort() : undefined });

test("최상위 for·if 블록은 elif·else까지 한 덩어리의 읽지 못한 문장이고 그 안에서 정하는 이름을 모두 안다", () => {
  const statements = parseStrategy("score = 0\nfor k in range(1, 5):\n    score = score + 1\nif close > open:\n    a = 1\nelif close < open:\n    b = 2\nelse:\n    c = 3\nbuy(when=score > 1)\n")!;
  expect(statements.map(shape)).toEqual([
    { kind: "assign", line: 1, endLine: 1, assigns: undefined },
    { kind: "unreadable", line: 2, endLine: 3, assigns: ["k", "score"] },
    { kind: "unreadable", line: 4, endLine: 9, assigns: ["a", "b", "c"] },
    { kind: "call", line: 10, endLine: 10, assigns: undefined },
  ]);
});

test("반복 변수가 여럿이면 모두 정하는 이름이다", () => {
  expect(parseStrategy("for a, b in pairs:\n    c = a\n")!.map(shape)).toEqual([{ kind: "unreadable", line: 1, endLine: 2, assigns: ["a", "b", "c"] }]);
});

test("읽지 못하는 def는 그 이름만 몸이 없는 정의가 된다", () => {
  const statements = parseStrategy("def f(n=1):\n    return n\nbuy(when=close > f())\n")!;
  expect(statements[0]).toMatchObject({ kind: "define", name: "f", body: null, line: 1, endLine: 2 });
  expect(statements[1]!.kind).toBe("call");
});

test("괄호 짝이 맞지 않으면 읽지 않는다", () => {
  expect(parseStrategy("buy(when=close > open\n")).toBeNull();
});
