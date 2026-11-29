import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { DIRECTION_TEXT, RateBadge } from "../list/listRow";
import { parseDurationMs } from "./QuoteCells";

test("토큰 길이는 ms와 s 모두 밀리초로 읽는다", () => {
  expect(parseDurationMs("140ms")).toBe(140);
  expect(parseDurationMs(" .14s ")).toBeCloseTo(140);
  expect(parseDurationMs("0.22s")).toBeCloseTo(220);
  expect(parseDurationMs("")).toBe(0);
  expect(parseDurationMs("fast")).toBe(0);
});

test("보합 줄의 등락 글자와 등락률 배지가 모두 text-text-2를 쓴다", () => {
  expect(DIRECTION_TEXT.flat).toBe("text-text-2");
  const badge = renderToStaticMarkup(h(RateBadge, { direction: "flat", children: "0.00%" }));
  expect(badge).toContain("text-text-2");
  expect(badge).not.toContain("text-text-3");
});
