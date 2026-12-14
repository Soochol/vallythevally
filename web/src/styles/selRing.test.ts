import { expect, test } from "vitest";
import tokens from "./tokens.css?raw";

const sheets = import.meta.glob<string>(["../**/*.css", "../**/*.tsx"], { query: "?raw", import: "default", eager: true });
const SOURCES = Object.entries(sheets).map(([path, source]) => ({ name: path.replace("../", ""), source }));
const LEFT_EDGE = /inset\s+(?:2px|3px|var\(--size-2\))\s+0\s+0|inset_2px_0_0|border-left\s*:\s*[23]px\s+solid/;

test("고른 상태는 면으로만 나타내고 밑줄·왼쪽 선 토큰이 없다", () => {
  expect(tokens).not.toMatch(/--sel-ring/);
  const users = SOURCES.filter(({ source }) => source.includes("--sel-ring")).map(({ name }) => name);
  expect(users).toEqual([]);
});

test("왼쪽 가장자리 강조 띠를 쓰지 않는다", () => {
  const edged = SOURCES.filter(({ source }) => LEFT_EDGE.test(source)).map(({ name }) => name);
  expect(edged).toEqual([]);
});
