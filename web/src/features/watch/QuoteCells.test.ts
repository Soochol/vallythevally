import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { DIRECTION_TEXT, RateBadge } from "../list/listRow";

test("보합 줄의 등락 글자와 등락률 배지가 모두 text-text-2를 쓴다", () => {
  expect(DIRECTION_TEXT.flat).toBe("text-text-2");
  const badge = renderToStaticMarkup(h(RateBadge, { direction: "flat", children: "0.00%" }));
  expect(badge).toContain("text-text-2");
  expect(badge).not.toContain("text-text-3");
});
