// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test } from "vitest";
import { resetDomAfterEach } from "../../test/domSetup";
import { splitTabs, Tabs } from "./Tabs";

resetDomAfterEach();

beforeEach(() => {
  HTMLElement.prototype.showPopover ??= function () {};
  HTMLElement.prototype.hidePopover ??= function () {};
});

const ITEMS = ["a", "b", "c", "d", "e", "f", "g"].map((id) => ({ id, label: id.toUpperCase() }));

function Host({ count }: { count: number }) {
  const [value, setValue] = useState("a");
  return <Tabs label="보기" idPrefix="t" items={ITEMS.slice(0, count)} value={value} onChange={setValue} />;
}

const names = () => within(screen.getByRole("tablist")).getAllByRole("tab").map((tab) => tab.textContent);
const selected = () => screen.getByRole("tab", { selected: true }).textContent;

test("탭 5개까지는 모두 보이고 더 보기가 없다", () => {
  render(<Host count={5} />);
  expect(names()).toEqual(["A", "B", "C", "D", "E"]);
  expect(screen.queryByRole("button", { name: "더 보기" })).toBeNull();
});

test("탭이 5개를 넘으면 나머지는 더 보기에서 고르고 고른 탭은 다섯째 자리에 보인다", () => {
  render(<Host count={7} />);
  expect(names()).toEqual(["A", "B", "C", "D", "E"]);
  fireEvent.click(screen.getByRole("button", { name: "더 보기" }));
  expect(screen.getByRole("menu").closest(".ui-tabs")).toBeNull();
  fireEvent.click(screen.getByRole("menuitemradio", { name: "G" }));
  expect(selected()).toBe("G");
  expect(names()).toEqual(["A", "B", "C", "D", "G"]);
});

test("End 키는 숨은 마지막 탭을 고르고 초점을 옮긴다", () => {
  render(<Host count={7} />);
  const first = screen.getByRole("tab", { name: "A" });
  first.focus();
  fireEvent.keyDown(first, { key: "End" });
  expect(selected()).toBe("G");
  expect(document.activeElement?.textContent).toBe("G");
});

test("나누기는 탭을 잃거나 겹치지 않는다", () => {
  for (const value of ITEMS.map((item) => item.id)) {
    const { shown, hidden } = splitTabs(ITEMS, value);
    expect(shown).toHaveLength(5);
    expect(shown.some((item) => item.id === value)).toBe(true);
    expect([...shown, ...hidden].map((item) => item.id).sort()).toEqual(ITEMS.map((item) => item.id));
  }
});
