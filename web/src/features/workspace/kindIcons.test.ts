import { expect, test } from "vitest";
import { WINDOW_KIND_LIST } from "../../layout/kinds";
import { KIND_ICONS } from "./kindIcons";

test("모든 창 종류가 서로 다른 아이콘 컴포넌트를 가진다", () => {
  const icons = WINDOW_KIND_LIST.map((kind) => KIND_ICONS[kind]);
  expect(icons).toHaveLength(19);
  expect(new Set(icons).size).toBe(WINDOW_KIND_LIST.length);
});
