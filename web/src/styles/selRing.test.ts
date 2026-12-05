import { expect, test } from "vitest";

const sheets = import.meta.glob<string>("./*.css", { query: "?raw", import: "default", eager: true });
const SOURCES = Object.entries(sheets).map(([path, css]) => ({ name: path.replace("./", ""), css }));
const INSET_EDGE_SHADOW = /box-shadow\s*:\s*inset[^;}]*var\(--sel-edge\)/;
const OWNERS = new Set(["themes.css", "tokens.css"]);

test("고른 상태의 가장자리 표기는 --sel-ring·--sel-ring-start 토큰 하나에서만 정한다", () => {
  const handWritten = SOURCES.filter(({ name, css }) => !OWNERS.has(name) && INSET_EDGE_SHADOW.test(css)).map(({ name }) => name);
  expect(handWritten).toEqual([]);
});

test("소프트 카드는 아래선·왼쪽선 토큰을 모두 테두리 고리로 바꾼다", () => {
  const tokens = SOURCES.find(({ name }) => name === "tokens.css")!.css;
  const themes = SOURCES.find(({ name }) => name === "themes.css")!.css;
  expect(tokens).toMatch(/--sel-ring:\s*inset 0 calc\(-1 \* var\(--size-2\)\) 0 var\(--sel-edge\)/);
  expect(tokens).toMatch(/--sel-ring-start:\s*inset var\(--size-2\) 0 0 var\(--sel-edge\)/);
  expect(themes).toMatch(/\[data-style="bento"\]\s*{[^}]*--sel-ring:\s*inset 0 0 0 var\(--size-2\) var\(--sel-edge\)[^}]*--sel-ring-start:\s*var\(--sel-ring\)/);
});
