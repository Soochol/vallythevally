import { expect, test } from "vitest";

const sheets = import.meta.glob<string>("./*.css", { query: "?raw", import: "default", eager: true });
const SOURCES = Object.entries(sheets).map(([path, css]) => ({ name: path.replace("./", ""), css }));
const INSET_EDGE_SHADOW = /box-shadow\s*:\s*inset[^;}]*var\(--sel-edge\)/;

test("고른 상태의 가장자리 표기는 --sel-ring·--sel-ring-start 토큰 하나에서만 정한다", () => {
  const handWritten = SOURCES.filter(({ name, css }) => name !== "tokens.css" && INSET_EDGE_SHADOW.test(css)).map(({ name }) => name);
  expect(handWritten).toEqual([]);
});

test("고른 상태는 아래선·왼쪽선 토큰으로 가린다", () => {
  const tokens = SOURCES.find(({ name }) => name === "tokens.css")!.css;
  expect(tokens).toMatch(/--sel-ring:\s*inset 0 calc\(-1 \* var\(--size-2\)\) 0 var\(--sel-edge\)/);
  expect(tokens).toMatch(/--sel-ring-start:\s*inset var\(--size-2\) 0 0 var\(--sel-edge\)/);
});
