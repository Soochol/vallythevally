// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { Menu, type MenuItem, type MenuSelectEvent } from "./Menu";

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

function MenuHarness({
  items,
  columns,
  withFilter = false,
  onClosed,
}: {
  items: readonly MenuItem[];
  columns?: number;
  withFilter?: boolean;
  onClosed?: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(true);
  const [query, setQuery] = useState("");
  return (
    <div ref={root}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((now) => !now)}>
        열기
      </button>
      {open && (
        <Menu
          label="시험 메뉴"
          root={root}
          items={items}
          columns={columns}
          filter={withFilter ? { label: "찾기", placeholder: "찾기", value: query, onChange: setQuery } : undefined}
          onClose={() => {
            setOpen(false);
            onClosed?.();
          }}
        />
      )}
    </div>
  );
}

describe("Menu 격자 이동과 onSelect(event)", () => {
  test("2열 묶음 메뉴에서 좌우는 같은 줄 옆 칸, 위아래는 같은 열로 이동하고 홀수 끝 줄과 비활성 칸을 처리한다", () => {
    const noop = () => {};
    const items: MenuItem[] = [
      {
        kind: "group",
        label: "첫 묶음",
        labelShown: true,
        items: [
          { kind: "action", label: "차트", onSelect: noop },
          { kind: "action", label: "지표", onSelect: noop },
          { kind: "action", label: "유사 패턴", disabled: true, onSelect: noop },
          { kind: "action", label: "지수 당일", onSelect: noop },
        ],
      },
      {
        kind: "group",
        label: "둘째 묶음",
        labelShown: true,
        items: [
          { kind: "action", label: "10호가", onSelect: noop },
          { kind: "action", label: "호가주문", onSelect: noop },
          { kind: "action", label: "체결", onSelect: noop },
        ],
      },
    ];

    render(<MenuHarness items={items} columns={2} />);
    const menu = screen.getByRole("menu", { name: "시험 메뉴" });
    const item = (name: string) => screen.getByRole("menuitem", { name });

    expect(document.activeElement).toBe(item("차트"));

    fireEvent.keyDown(menu, { key: "ArrowRight" });
    expect(document.activeElement).toBe(item("지표"));

    fireEvent.keyDown(menu, { key: "ArrowRight" });
    expect(document.activeElement).toBe(item("지표"));

    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(item("지수 당일"));

    fireEvent.keyDown(menu, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(item("지수 당일"));

    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(item("호가주문"));

    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(item("체결"));

    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(document.activeElement).toBe(item("10호가"));

    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(document.activeElement).toBe(item("지수 당일"));

    fireEvent.keyDown(menu, { key: "Home" });
    expect(document.activeElement).toBe(item("차트"));

    fireEvent.keyDown(menu, { key: "End" });
    expect(document.activeElement).toBe(item("체결"));
  });

  test("검색 입력란이 있는 2열 메뉴는 아래 화살표로 첫 칸, 맨 위에서 위 화살표로 입력란으로 돌아가고 입력란 좌우는 가로채지 않는다", () => {
    const selected: boolean[] = [];
    const items: MenuItem[] = [
      { kind: "action", label: "차트", onSelect: (event) => selected.push(Boolean(event?.shiftKey)) },
      { kind: "action", label: "지표", onSelect: (event) => selected.push(Boolean(event?.shiftKey)) },
      { kind: "action", label: "체결", onSelect: (event) => selected.push(Boolean(event?.shiftKey)) },
    ];

    render(<MenuHarness items={items} columns={2} withFilter />);
    const input = screen.getByRole("textbox", { name: "찾기" });
    const item = (name: string) => screen.getByRole("menuitem", { name });

    expect(document.activeElement).toBe(input);

    fireEvent.keyDown(input, { key: "ArrowRight" });
    expect(document.activeElement).toBe(input);

    const composingEnter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing: true });
    input.dispatchEvent(composingEnter);
    expect(selected).toEqual([]);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(document.activeElement).toBe(item("차트"));

    fireEvent.keyDown(item("차트"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(item("지표"));

    fireEvent.keyDown(item("지표"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(input);
  });

  test("onSelect에 클릭 이벤트를 넘기고 keepOpen 함수가 참이면 메뉴를 열어 둔다", () => {
    const events: { label: string; shiftKey: boolean }[] = [];
    let closedCount = 0;
    const record = (label: string) => (event?: MenuSelectEvent) => {
      events.push({ label, shiftKey: Boolean(event?.shiftKey) });
    };
    const items: MenuItem[] = [
      { kind: "action", label: "차트", keepOpen: (event) => event.shiftKey, onSelect: record("차트") },
      { kind: "action", label: "지표", keepOpen: (event) => event.shiftKey, onSelect: record("지표") },
    ];

    render(<MenuHarness items={items} columns={2} withFilter onClosed={() => { closedCount += 1; }} />);
    const input = screen.getByRole("textbox", { name: "찾기" });

    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(events).toEqual([{ label: "차트", shiftKey: true }]);
    expect(closedCount).toBe(0);
    expect(screen.getByRole("menu", { name: "시험 메뉴" })).toBeTruthy();

    fireEvent.click(screen.getByRole("menuitem", { name: "지표" }), { shiftKey: true });
    expect(events).toEqual([
      { label: "차트", shiftKey: true },
      { label: "지표", shiftKey: true },
    ]);
    expect(closedCount).toBe(0);
    expect(screen.getByRole("menu", { name: "시험 메뉴" })).toBeTruthy();

    const indicator = screen.getByRole("menuitem", { name: "지표" });
    indicator.focus();
    fireEvent.keyDown(indicator, { key: "Enter", shiftKey: true });
    expect(events).toHaveLength(3);
    expect(events[2]).toEqual({ label: "지표", shiftKey: true });
    expect(closedCount).toBe(0);

    fireEvent.click(screen.getByRole("menuitem", { name: "차트" }), { shiftKey: false });
    expect(events).toHaveLength(4);
    expect(events[3]).toEqual({ label: "차트", shiftKey: false });
    expect(closedCount).toBe(1);
    expect(screen.queryByRole("menu", { name: "시험 메뉴" })).toBeNull();
  });

  test("columns가 없으면 기존 1열 메뉴처럼 위아래 순환하고 좌우 화살표는 이동하지 않는다", () => {
    const noop = () => {};
    const items: MenuItem[] = [
      { kind: "action", label: "첫째", onSelect: noop },
      { kind: "action", label: "둘째", onSelect: noop },
    ];

    render(<MenuHarness items={items} />);
    const menu = screen.getByRole("menu", { name: "시험 메뉴" });
    const first = screen.getByRole("menuitem", { name: "첫째" });
    const second = screen.getByRole("menuitem", { name: "둘째" });

    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(menu, { key: "ArrowRight" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toBe(first);
  });
});
