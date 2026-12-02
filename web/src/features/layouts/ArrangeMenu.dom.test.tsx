// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ArrangeMenu } from "./ArrangeMenu";

beforeEach(() => {
  if (!HTMLElement.prototype.showPopover) {
    HTMLElement.prototype.showPopover = function () {
      this.setAttribute("data-popover-open", "");
    };
  }
  if (!HTMLElement.prototype.hidePopover) {
    HTMLElement.prototype.hidePopover = function () {
      this.removeAttribute("data-popover-open");
    };
  }
});

afterEach(cleanup);

test("배치 메뉴의 도킹·캔버스 버튼은 Tab 순환과 ArrowUp 복귀가 동작하고 메뉴 바깥으로 이탈하지 않는다", () => {
  render(
    <div>
      <ArrangeMenu />
      <button type="button">바깥 버튼</button>
    </div>,
  );
  fireEvent.click(screen.getByRole("button", { name: "배치" }));
  const menu = screen.getByRole("menu", { name: "배치" });
  const firstItem = screen.getAllByRole("menuitem")[0]!;
  const dock = screen.getByRole("button", { name: "도킹" });
  const canvas = screen.getByRole("button", { name: "캔버스" });
  expect(document.activeElement).toBe(firstItem);

  fireEvent.keyDown(firstItem, { key: "Tab" });
  expect(document.activeElement).toBe(dock);
  fireEvent.keyDown(dock, { key: "Tab" });
  expect(document.activeElement).toBe(canvas);
  fireEvent.keyDown(canvas, { key: "Tab" });
  expect(document.activeElement).toBe(firstItem);
  expect(menu.contains(document.activeElement)).toBe(true);

  fireEvent.keyDown(firstItem, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(canvas);
  fireEvent.keyDown(canvas, { key: "ArrowUp" });
  expect(menu.contains(document.activeElement)).toBe(true);
  expect(document.activeElement?.getAttribute("role")).toBe("menuitem");
});
