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

test("배치 메뉴는 도킹 전환과 도킹 전용 항목을 숨기고 캔버스 정리·되돌리기만 보인다", () => {
  render(
    <div>
      <ArrangeMenu />
      <button type="button">바깥 버튼</button>
    </div>,
  );
  fireEvent.click(screen.getByRole("button", { name: "배치" }));
  const menu = screen.getByRole("menu", { name: "배치" });
  const items = screen.getAllByRole("menuitem");
  expect(items).toHaveLength(3);
  expect(screen.getByRole("menuitem", { name: /^가지런히/ })).toBe(items[0]);
  expect(screen.getByRole("menuitem", { name: /^배치 되돌리기/ })).toBe(items[1]);
  expect(screen.getByRole("menuitem", { name: /^배치 다시 하기/ })).toBe(items[2]);
  expect(screen.queryByRole("group", { name: "창 배치 방식" })).toBeNull();
  expect(screen.queryByRole("button", { name: "도킹" })).toBeNull();
  expect(screen.queryByRole("button", { name: "캔버스" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "크기 모두 고르게" })).toBeNull();
  expect(document.activeElement).toBe(items[0]);
  expect(menu.contains(document.activeElement)).toBe(true);
});
