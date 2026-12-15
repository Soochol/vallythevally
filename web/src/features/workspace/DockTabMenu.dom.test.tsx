// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { listGroups } from "../../layout/dock/tree";
import { MAX_WINDOWS, windowId, type WindowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, fittedDock, useLayoutStore } from "../../stores/layout";
import { DockTabMenu } from "./DockTabMenu";
import { CHART_LIMIT_REASON, WINDOW_LIMIT_REASON } from "./manage";

const state = () => useLayoutStore.getState();
const room = { area: { w: 1256, h: 684 }, gap: 6 };

beforeEach(() => {
  HTMLElement.prototype.showPopover ??= function () { this.setAttribute("data-popover-open", ""); };
  HTMLElement.prototype.hidePopover ??= function () { this.removeAttribute("data-popover-open"); };
  useLayoutStore.setState({ layout: structuredClone(DEFAULT_LAYOUT), revision: 0, steps: [], redos: [], canvasArea: null, lastUsedLink: null, groupSymbols: {}, lockedWindows: [] });
});

afterEach(cleanup);

function renderMenu(window: WindowId, maximized: string | null = null) {
  const dock = fittedDock(state().layout);
  const interaction = { menu: { window, x: 10, y: 10 }, setMenu: vi.fn(), canDetach: () => true, detach: vi.fn(), duplicate: vi.fn() };
  render(<DockTabMenu interaction={interaction} dock={dock} root={{ current: document.body }} maximized={maximized} onToggleMaximize={vi.fn()} />);
  return { interaction, dock, menu: screen.getByRole("menu", { name: "창 배치" }) };
}

const duplicateItem = (menu: HTMLElement) => within(menu).getByRole("menuitem", { name: /^복제/ }) as HTMLButtonElement;
const reasonOf = (item: HTMLElement) => item.getAttribute("aria-describedby") ? document.getElementById(item.getAttribute("aria-describedby")!)?.textContent : null;

test("묶음이 둘이고 탭이 여럿이어도 메뉴 항목은 크게 보기·띄우기·복제·닫기 네 개뿐이다", () => {
  state().openWindow("trades", listGroups(fittedDock(state().layout).root)[0]!.id);
  const { dock, menu } = renderMenu(firstChartId());
  expect(listGroups(dock.root).length).toBeGreaterThanOrEqual(2);
  expect(listGroups(dock.root).some((group) => group.tabs.length >= 2)).toBe(true);
  expect(within(menu).getAllByRole("menuitem").map((item) => item.querySelector("[data-menu-label]")?.textContent)).toEqual(["크게 보기", "띄우기", "복제", "닫기"]);
});

test("크게 본 묶음의 첫 항목은 원래 크기로다", () => {
  const { menu } = renderMenu(firstChartId(), listGroups(fittedDock(state().layout).root).find((group) => group.tabs.includes(firstChartId()))!.id);
  expect(within(menu).getAllByRole("menuitem")[0]?.querySelector("[data-menu-label]")?.textContent).toBe("원래 크기로");
});

test("복제는 가능한 창에서는 켜져 있고 누르면 그 창을 복제한다", () => {
  const { interaction, menu } = renderMenu(firstChartId());
  const item = duplicateItem(menu);
  expect(item.disabled).toBe(false);
  item.click();
  expect(interaction.duplicate).toHaveBeenCalledWith(firstChartId());
});

test("차트가 8개면 복제가 꺼지고 차트 한도 이유가 보인다", () => {
  for (let count = 1; count < 8; count += 1) expect(state().addChart(firstChartId(), room)).not.toBeNull();
  const { menu } = renderMenu(firstChartId());
  expect(duplicateItem(menu).disabled).toBe(true);
  expect(reasonOf(duplicateItem(menu))).toBe(CHART_LIMIT_REASON);
});

test("창이 50개면 복제가 꺼지고 창 한도 이유가 보인다", () => {
  state().openWindow("trades");
  while (state().layout.windows.length < MAX_WINDOWS) expect(state().openWindow("trades")).not.toBeNull();
  const { menu } = renderMenu(windowId("trades"));
  expect(duplicateItem(menu).disabled).toBe(true);
  expect(reasonOf(duplicateItem(menu))).toBe(WINDOW_LIMIT_REASON);
});

test("하나만 둘 수 있는 지표와 계좌 모아보기는 복제가 꺼지고 그 이유가 보인다", () => {
  state().showWindow("indicators");
  state().showWindow("portfolio");
  for (const [id, reason] of [["indicators", "지표 창은 하나만 둘 수 있습니다"], ["portfolio", "계좌 모아보기 창은 하나만 둘 수 있습니다"]] as const) {
    const { menu } = renderMenu(windowId(id));
    expect(duplicateItem(menu).disabled).toBe(true);
    expect(reasonOf(duplicateItem(menu))).toBe(reason);
    cleanup();
  }
});

function firstChartId(): WindowId {
  return state().layout.windows.find((window) => window.kind === "chart")!.id;
}
