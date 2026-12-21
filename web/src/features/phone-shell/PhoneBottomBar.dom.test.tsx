// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import {
  PhoneBottomBar,
  type PhoneBottomBarItem,
  type PhoneBottomBarItems,
} from "./PhoneBottomBar";

resetDomAfterEach();

function makeItem<T extends string>(id: T, label: string): PhoneBottomBarItem<T> {
  return { id, label, icon: <span data-testid={`icon-${id}`}>*</span> };
}

describe("PhoneBottomBar", () => {
  it.each([
    {
      count: 2,
      items: [makeItem("a", "지도"), makeItem("b", "목록")] as PhoneBottomBarItems<"a" | "b">,
      activeId: "a" as const,
    },
    {
      count: 3,
      items: [
        makeItem("a", "결과"),
        makeItem("b", "조건"),
        makeItem("c", "내 조건식"),
      ] as PhoneBottomBarItems<"a" | "b" | "c">,
      activeId: "b" as const,
    },
    {
      count: 4,
      items: [
        makeItem("a", "목록"),
        makeItem("b", "표"),
        makeItem("c", "지도"),
        makeItem("d", "편집"),
      ] as PhoneBottomBarItems<"a" | "b" | "c" | "d">,
      activeId: "c" as const,
    },
    {
      count: 5,
      items: [
        makeItem("a", "차트"),
        makeItem("b", "호가"),
        makeItem("c", "수급"),
        makeItem("d", "정보"),
        makeItem("e", "의견"),
      ] as PhoneBottomBarItems<"a" | "b" | "c" | "d" | "e">,
      activeId: "d" as const,
    },
  ])("$count개 칸을 균등 격자로 그리고 활성 칸과 클릭 콜백을 처리한다", ({ count, items, activeId }) => {
    installDomShims();
    const onSelect = vi.fn();

    render(
      <PhoneBottomBar
        label="화면 보기"
        items={items as PhoneBottomBarItems<string>}
        activeId={activeId}
        onSelect={onSelect}
        idPrefix="view"
      />,
    );

    const tablist = screen.getByRole("tablist", { name: "화면 보기" });
    expect(tablist.getAttribute("data-testid")).toBe("phone-bottom-bar");
    expect(tablist.style.gridTemplateColumns).toBe(`repeat(${count}, minmax(0, 1fr))`);

    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(count);
    for (const tab of tabs) {
      const id = tab.getAttribute("data-bottom-tab");
      const isSelected = id === activeId;
      expect(tab.getAttribute("aria-selected")).toBe(String(isSelected));
      expect(tab.getAttribute("tabindex")).toBe(isSelected ? "0" : "-1");
      expect(tab.id).toBe(`view-tab-${id}`);
      expect(tab.getAttribute("aria-controls")).toBe(`view-panel-${id}`);
    }

    fireEvent.click(tabs[0]!);
    expect(onSelect).toHaveBeenCalledWith(items[0].id);
  });

  it("ArrowLeft · ArrowRight · Home · End 키로 탭 초점과 선택을 순환 이동한다", () => {
    installDomShims();
    const onSelect = vi.fn();
    const items = [
      makeItem("chart", "차트"),
      makeItem("book", "호가"),
      makeItem("flow", "수급"),
      makeItem("info", "정보"),
      makeItem("talk", "의견"),
    ] as const satisfies PhoneBottomBarItems<"chart" | "book" | "flow" | "info" | "talk">;

    render(
      <PhoneBottomBar
        label="종목 보기"
        items={items}
        activeId="chart"
        onSelect={onSelect}
      />,
    );

    const tabs = screen.getAllByRole("tab");
    tabs[0]!.focus();

    fireEvent.keyDown(tabs[0]!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(tabs[1]);
    expect(onSelect).toHaveBeenLastCalledWith("book");

    fireEvent.keyDown(tabs[1]!, { key: "End" });
    expect(document.activeElement).toBe(tabs[4]);
    expect(onSelect).toHaveBeenLastCalledWith("talk");

    fireEvent.keyDown(tabs[4]!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(tabs[0]);
    expect(onSelect).toHaveBeenLastCalledWith("chart");

    fireEvent.keyDown(tabs[0]!, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(tabs[4]);
    expect(onSelect).toHaveBeenLastCalledWith("talk");

    fireEvent.keyDown(tabs[4]!, { key: "Home" });
    expect(document.activeElement).toBe(tabs[0]);
    expect(onSelect).toHaveBeenLastCalledWith("chart");
  });
});
