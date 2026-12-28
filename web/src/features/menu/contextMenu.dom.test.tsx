// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Menu, type MenuItem } from "./Menu";

const media = vi.hoisted(() => ({ desktop: true }));
vi.mock("../../lib/media", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../lib/media")>();
  return { ...original, useMediaQuery: () => media.desktop };
});

beforeEach(() => {
  media.desktop = true;
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
afterEach(cleanup);

const ITEMS: readonly MenuItem[] = [
  { kind: "heading", label: "삼성전자 005930" },
  { kind: "action", label: "맨 위로", glyph: "toTop", onSelect: () => {} },
  { kind: "action", label: "옮기기", glyph: "moveOut", disabled: true, onSelect: () => {} },
  { kind: "check", label: "숨기기", glyph: "eye", checked: true, onSelect: () => {} },
  { kind: "action", label: "빼기", glyph: "close", danger: true, onSelect: () => {} },
];

const openMenu = (style?: { left: number; top: number }) => {
  render(<Menu label="행 동작" items={ITEMS} root={createRef()} style={style} contextHead={{ title: "삼성전자" }} onClose={() => {}} />);
  return screen.getByRole("menu", { name: "행 동작", hidden: true });
};
const row = (menu: HTMLElement, name: string) => within(menu).getByText(name).closest<HTMLElement>("[data-menu-item]")!;

test("데스크톱 우클릭 메뉴는 모든 줄에 아이콘을 두고 머리 줄을 틀의 머리로 올린다", () => {
  const menu = openMenu({ left: 10, top: 10 });
  expect(menu.dataset.contextMenu).toBe("");
  expect(menu.querySelectorAll("[data-menu-icon] svg")).toHaveLength(4);
  expect(menu.querySelector(".pop-frame-title")?.textContent).toBe("삼성전자");
  expect(menu.textContent).not.toContain("005930");
  expect(menu.querySelectorAll("[data-menu-check]")).toHaveLength(1);
});

test("가리킨 줄을 표시하고 못 누르는 줄과 메뉴 밖에서는 지운다", () => {
  const menu = openMenu({ left: 10, top: 10 });
  fireEvent.pointerOver(row(menu, "빼기"));
  expect(row(menu, "빼기").hasAttribute("data-row-on")).toBe(true);
  expect(menu.querySelector("[data-row-plate]")!.hasAttribute("data-danger")).toBe(true);
  fireEvent.pointerOver(row(menu, "옮기기"));
  expect(menu.querySelector("[data-row-on]")).toBeNull();
  fireEvent.pointerOver(row(menu, "맨 위로"));
  fireEvent.pointerLeave(menu);
  expect(menu.hasAttribute("data-row-picked")).toBe(false);
});

test("데스크톱 펼침 메뉴도 우클릭 메뉴와 같은 모양이다", () => {
  const menu = openMenu();
  expect(menu.dataset.contextMenu).toBe("");
  expect(menu.querySelector("[data-row-plate]")).not.toBeNull();
});

test("휴대폰은 아이콘 없는 원래 메뉴다", () => {
  const plain = (menu: HTMLElement) => {
    expect(menu.dataset.contextMenu).toBeUndefined();
    expect(menu.textContent).toContain("삼성전자 005930");
    expect(menu.querySelector("[data-row-plate], .pop-frame-title")).toBeNull();
    cleanup();
  };
  media.desktop = false;
  plain(openMenu());
  plain(openMenu({ left: 10, top: 10 }));
});

