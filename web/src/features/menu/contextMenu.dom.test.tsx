// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { chooseContextMenuLook, CONTEXT_MENU_LOOK_KEY, parseContextMenuLook } from "../../persist/contextMenuLook";
import { ContextMenuSection } from "../system-settings/ContextMenuSection";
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
  chooseContextMenuLook("invert");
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

test("고르지 않았거나 모르는 값이면 돋보기다", () => {
  expect(parseContextMenuLook(null)).toBe("magnify");
  expect(parseContextMenuLook("glow")).toBe("magnify");
  expect(parseContextMenuLook("invert")).toBe("invert");
});

test("반전 우클릭 메뉴는 모든 줄에 아이콘을 두고 머리 줄을 틀의 머리로 올린다", () => {
  const menu = openMenu({ left: 10, top: 10 });
  expect(menu.dataset.contextLook).toBe("invert");
  expect(menu.querySelectorAll("[data-menu-icon] svg")).toHaveLength(4);
  expect(menu.querySelector(".pop-frame-title")?.textContent).toBe("삼성전자");
  expect(menu.textContent).not.toContain("005930");
  expect(menu.querySelectorAll("[data-menu-check]")).toHaveLength(1);
});

test("가리킨 줄과 이웃 줄을 표시하고 못 누르는 줄과 메뉴 밖에서는 지운다", () => {
  const menu = openMenu({ left: 10, top: 10 });
  fireEvent.pointerOver(row(menu, "빼기"));
  expect(row(menu, "빼기").hasAttribute("data-row-on")).toBe(true);
  expect(row(menu, "숨기기").hasAttribute("data-row-near")).toBe(true);
  expect(menu.querySelector("[data-row-plate]")!.hasAttribute("data-danger")).toBe(true);
  fireEvent.pointerOver(row(menu, "옮기기"));
  expect(menu.querySelector("[data-row-on], [data-row-near]")).toBeNull();
  fireEvent.pointerOver(row(menu, "맨 위로"));
  fireEvent.pointerLeave(menu);
  expect(menu.hasAttribute("data-row-picked")).toBe(false);
});

test("현재 모양과 일반 드롭다운과 휴대폰은 아이콘 없는 원래 메뉴다", () => {
  const plain = (menu: HTMLElement) => {
    expect(menu.dataset.contextLook).toBeUndefined();
    expect(menu.textContent).toContain("삼성전자 005930");
    expect(menu.querySelector("[data-row-plate], .pop-frame-title")).toBeNull();
    cleanup();
  };
  plain(openMenu());
  media.desktop = false;
  plain(openMenu({ left: 10, top: 10 }));
  media.desktop = true;
  chooseContextMenuLook("current");
  plain(openMenu({ left: 10, top: 10 }));
});

test("시스템 설정에서 고르면 저장하고 바로 바뀐다", () => {
  render(<ContextMenuSection />);
  const group = screen.getByRole("radiogroup", { name: "우클릭 메뉴" });
  expect(within(group).getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["현재", "반전", "돋보기"]);
  expect(within(group).getByRole("radio", { name: "반전" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(within(group).getByRole("radio", { name: "돋보기" }));
  expect(localStorage.getItem(CONTEXT_MENU_LOOK_KEY)).toBe("magnify");
  expect(openMenu({ left: 10, top: 10 }).dataset.contextLook).toBe("magnify");
});
