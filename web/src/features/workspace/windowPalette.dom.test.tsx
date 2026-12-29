// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { listGroups } from "../../layout/dock/tree";
import { MAX_WINDOWS, windowId } from "../../layout/kinds";
import { DEFAULT_LAYOUT, fittedDock, useLayoutStore } from "../../stores/layout";
import { AddWindowMenu } from "./AddWindowMenu";
import { CHART_LIMIT_REASON, WINDOW_LIMIT_REASON } from "./manage";

vi.mock("../../lib/media", async (importOriginal) => ({ ...await importOriginal<typeof import("../../lib/media")>(), useMediaQuery: () => true }));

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
  useLayoutStore.setState({ layout: structuredClone(DEFAULT_LAYOUT), revision: 0, steps: [], canvasArea: null, lastUsedLink: null });
});

afterEach(cleanup);

function Palette({ targetGroup }: { targetGroup: string }) {
  const [open, setOpen] = useState(false);
  return <AddWindowMenu targetGroup={targetGroup} open={open} onOpenChange={setOpen} />;
}

describe("AddWindowMenu 묶음 + 팔레트", () => {
  test("targetGroup 트리거는 같은 두 열 팔레트를 열고 Shift 연속 추가와 일반 추가를 처리한다", () => {
    const initialDock = fittedDock(useLayoutStore.getState().layout);
    const firstGroup = listGroups(initialDock.root)[0];
    expect(firstGroup).toBeDefined();
    if (!firstGroup) return;

    render(<Palette targetGroup={firstGroup.id} />);
    const trigger = screen.getByRole("button", { name: "이 묶음에 창 더하기" });
    expect(trigger.className).toContain("dock-add");

    fireEvent.click(trigger);
    const menu = screen.getByRole("menu", { name: "창 더하기" });
    expect(menu.className).toContain("window-palette");
    expect(menu.textContent).not.toContain("에 탭으로 더하기");
    expect(menu.querySelector(".window-palette-link")).toBeNull();
    expect(menu.textContent).not.toContain("↙");
    expect(menu.textContent).not.toContain("↗");
    expect(menu.textContent).not.toContain("연동 그룹");
    expect(menu.textContent).not.toContain("종목을 따름");
    expect(menu.textContent).not.toContain("종목을 보냄");

    const grids = [...menu.querySelectorAll<HTMLElement>("[data-menu-grid]")];
    expect(grids.length).toBeGreaterThan(0);
    for (const grid of grids) {
      expect(grid.style.gridTemplateColumns).toBe("repeat(2, minmax(0, 1fr))");
    }

    for (const label of ["차트·분석", "호가·체결", "수급", "종목 찾기"]) {
      expect(within(menu).getByRole("group", { name: label })).toBeTruthy();
    }

    const filter = within(menu).getByRole("textbox", { name: "창 종류 찾기" });
    expect(document.activeElement).toBe(filter);

    fireEvent.change(filter, { target: { value: "ㅊㄱ" } });
    const trades = within(menu).getByRole("menuitem", { name: /^체결/ });
    fireEvent.click(trades, { shiftKey: true });

    expect(screen.getByRole("menu", { name: "창 더하기" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "체결 열린 창 1" })).toBeTruthy();
    expect(menu.querySelector("[data-menu-hint]")).toBeNull();
    expect(useLayoutStore.getState().layout.windows.filter((window) => window.kind === "trades")).toHaveLength(1);

    fireEvent.click(within(menu).getByRole("menuitem", { name: /^체결/ }), { shiftKey: false });
    expect(screen.queryByRole("menu", { name: "창 더하기" })).toBeNull();

    const updatedDock = fittedDock(useLayoutStore.getState().layout);
    const updatedGroup = listGroups(updatedDock.root).find((group) => group.id === firstGroup.id);
    const addedTrades = useLayoutStore.getState().layout.windows.filter((window) => window.kind === "trades");
    expect(addedTrades).toHaveLength(2);
    for (const window of addedTrades) {
      expect(updatedGroup?.tabs).toContain(window.id);
    }
  });

  test("별칭 수급을 입력하면 일별 투자자 항목을 보인다", () => {
    render(<Palette targetGroup="g1" />);
    fireEvent.click(screen.getByRole("button", { name: "이 묶음에 창 더하기" }));
    const menu = screen.getByRole("menu", { name: "창 더하기" });
    const filter = within(menu).getByRole("textbox", { name: "창 종류 찾기" });

    fireEvent.change(filter, { target: { value: "수급" } });
    expect(within(menu).getByRole("menuitem", { name: /^일별 투자자/ })).toBeTruthy();
  });

  test("창 전체 한도에 차면 바닥에 한도 안내를 한 번 보이고 비활성 항목은 aria-describedby를 유지한다", () => {
    const base = structuredClone(DEFAULT_LAYOUT);
    while (base.windows.length < MAX_WINDOWS) {
      base.windows.push({ id: windowId(`trades-${base.windows.length}`), kind: "trades", link: null });
    }
    useLayoutStore.setState({ layout: base });

    render(<Palette targetGroup="g1" />);
    fireEvent.click(screen.getByRole("button", { name: "이 묶음에 창 더하기" }));
    const menu = screen.getByRole("menu", { name: "창 더하기" });

    const limitNotice = menu.querySelector(".window-palette-limit");
    expect(limitNotice?.textContent).toBe(WINDOW_LIMIT_REASON);

    const tradesItem = within(menu).getByRole("menuitem", { name: /^체결/ }) as HTMLButtonElement;
    expect(tradesItem.disabled).toBe(true);
    expect(tradesItem.getAttribute("title")).toBe(WINDOW_LIMIT_REASON);
    expect(tradesItem.querySelector("[data-menu-icon]")).not.toBeNull();
    expect(tradesItem.querySelector("[data-menu-body]")).not.toBeNull();
    expect(tradesItem.querySelector("[data-menu-label]")?.textContent).toBe("체결");
    const describedBy = tradesItem.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const reasonEl = document.getElementById(describedBy!);
    expect(reasonEl).toBe(limitNotice);
    expect(reasonEl?.textContent).toBe(WINDOW_LIMIT_REASON);
    expect(tradesItem.querySelector(".ui-menu-reason")).toBeNull();
    expect(menu.querySelector(".window-palette-link")).toBeNull();
    expect(menu.textContent).not.toContain("↙");
    expect(menu.textContent).not.toContain("↗");
    expect(menu.textContent).not.toContain("연동 그룹");
    expect(menu.textContent).not.toContain("종목을 따름");
    expect(menu.textContent).not.toContain("종목을 보냄");
    expect(menu.textContent).not.toContain("누른 채 고르면 열어 둠");
  });

  test("차트 8개 한도에 차면 전체 한도 미만이라도 바닥에 사유를 보인다", () => {
    const base = structuredClone(DEFAULT_LAYOUT);
    const chartTemplate = base.windows.find((window) => window.kind === "chart")!;
    for (let i = 1; i < 8; i += 1) {
      base.windows.push({ ...chartTemplate, id: windowId(`cell-${i}`) });
    }
    useLayoutStore.setState({ layout: base });

    render(<Palette targetGroup="g1" />);
    fireEvent.click(screen.getByRole("button", { name: "이 묶음에 창 더하기" }));
    const menu = screen.getByRole("menu", { name: "창 더하기" });

    const chartItem = within(menu).getByRole("menuitem", { name: /^차트/ }) as HTMLButtonElement;
    expect(chartItem.disabled).toBe(true);
    const describedBy = chartItem.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const reasonEl = document.getElementById(describedBy!);
    expect(reasonEl?.textContent).toBe(CHART_LIMIT_REASON);
    expect(reasonEl?.className).toBe("window-palette-limit");
    expect((within(menu).getByRole("menuitem", { name: /^체결/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("찾는 동안 첫 창이 고른 줄이 되어 ＋에 이름이 보이고 지우면 사라진다", () => {
    render(<Palette targetGroup="g1" />);
    const trigger = screen.getByRole("button", { name: "이 묶음에 창 더하기" });
    fireEvent.click(trigger);
    const menu = screen.getByRole("menu", { name: "창 더하기" });
    const filter = within(menu).getByRole("textbox", { name: "창 종류 찾기" });
    expect(trigger.textContent).toBe("");

    fireEvent.change(filter, { target: { value: "ㅎㄱㅈㅁ" } });
    const order = within(menu).getByRole("menuitem", { name: "호가주문" });
    expect(order.hasAttribute("data-row-on")).toBe(true);
    expect(order.querySelector("mark")?.textContent).toBe("호가주문");
    expect(trigger.textContent).toBe("호가주문");

    fireEvent.change(filter, { target: { value: "" } });
    expect(menu.querySelector("[data-row-on]")).toBeNull();
    expect(trigger.textContent).toBe("");
  });

  test("targetGroup 팔레트도 상단 막대 아래 minTop을 지킨다", () => {
    const initialDock = fittedDock(useLayoutStore.getState().layout);
    const firstGroup = listGroups(initialDock.root)[0]!;
    const topbar = document.createElement("div");
    topbar.className = "desktop-topbar";
    topbar.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1024, bottom: 48, width: 1024, height: 48, x: 0, y: 0, toJSON: () => ({}) });
    document.body.appendChild(topbar);
    try {
      render(<Palette targetGroup={firstGroup.id} />);
      fireEvent.click(screen.getByRole("button", { name: "이 묶음에 창 더하기" }));
      const menu = screen.getByRole("menu", { name: "창 더하기" });
      expect(Number.parseFloat(menu.style.top)).toBeGreaterThanOrEqual(56);
    } finally {
      topbar.remove();
    }
  });
});