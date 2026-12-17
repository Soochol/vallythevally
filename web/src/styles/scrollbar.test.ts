import { expect, test } from "vitest";

const BASE_SHEET = "index.css";
const sheets = import.meta.glob<string>("../**/*.css", { query: "?raw", import: "default", eager: true });
const OTHERS = Object.entries(sheets).map(([path, source]) => ({ name: path.replace(/^(\.\.?\/)+/, ""), source })).filter(({ name }) => name !== BASE_SHEET);

const STYLED_WIDTH = /scrollbar-width\s*:(?!\s*none\b)[^;}]+/g;
const STYLED_COLOR = /scrollbar-color\s*:[^;}]+/g;
const STYLED_PART = /::-webkit-scrollbar[\w-]*\s*\{(?!\s*display\s*:\s*none;?\s*\})[^}]*\}/g;

const ownScrollbars = (source: string): string[] => [STYLED_WIDTH, STYLED_COLOR, STYLED_PART].flatMap((pattern) => source.match(pattern) ?? []);

test("스크롤바를 따로 꾸미면 잡고 숨기는 것은 통과시킨다", () => {
  expect(ownScrollbars(".a { scrollbar-width: thin; }")).toHaveLength(1);
  expect(ownScrollbars(".a { scrollbar-color: red blue; }")).toHaveLength(1);
  expect(ownScrollbars(".a::-webkit-scrollbar { width: 4px; }")).toHaveLength(1);
  expect(ownScrollbars(".a::-webkit-scrollbar-thumb { background: var(--text); }")).toHaveLength(1);
  expect(ownScrollbars(".a { scrollbar-width: none; } .a::-webkit-scrollbar { display: none; }")).toEqual([]);
});

test("스크롤바 모양은 index.css 한 곳에만 있다", () => {
  expect(sheets["./index.css"]).toContain("::-webkit-scrollbar-thumb");
  expect(OTHERS.filter(({ source }) => ownScrollbars(source).length > 0).map(({ name }) => name)).toEqual([]);
});
