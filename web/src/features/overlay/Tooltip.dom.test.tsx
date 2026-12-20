// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { TooltipHost } from "./Tooltip";

const SHOW_DELAY_MS = 400;

resetDomAfterEach();

beforeEach(() => {
  installDomShims();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function advanceTooltipDelay() {
  act(() => {
    vi.advanceTimersByTime(SHOW_DELAY_MS);
  });
}

test("hovering A then focusing B keeps A title suppressed and leaving A keeps B focus tooltip open", () => {
  render(
    <>
      <TooltipHost />
      <button type="button" title="첫 번째 동작">A</button>
      <button type="button" title="두 번째 동작">B</button>
    </>,
  );

  const btnA = screen.getByRole("button", { name: "A" });
  const btnB = screen.getByRole("button", { name: "B" });

  fireEvent.pointerOver(btnA);
  expect(btnA.hasAttribute("title")).toBe(false);
  expect(screen.queryByRole("tooltip")).toBeNull();

  fireEvent.focusIn(btnB);
  advanceTooltipDelay();
  expect(btnA.hasAttribute("title")).toBe(false);
  expect(screen.getByRole("tooltip").textContent).toBe("두 번째 동작");

  fireEvent.pointerOut(btnA, { relatedTarget: document.body });
  expect(btnA.getAttribute("title")).toBe("첫 번째 동작");
  expect(screen.getByRole("tooltip").textContent).toBe("두 번째 동작");
});

test("focusing A then hovering and leaving B keeps A focus tooltip open throughout", () => {
  render(
    <>
      <TooltipHost />
      <button type="button" title="첫 번째 동작">A</button>
      <button type="button" title="두 번째 동작">B</button>
    </>,
  );

  const btnA = screen.getByRole("button", { name: "A" });
  const btnB = screen.getByRole("button", { name: "B" });

  fireEvent.focusIn(btnA);
  advanceTooltipDelay();
  expect(screen.getByRole("tooltip").textContent).toBe("첫 번째 동작");

  fireEvent.pointerOver(btnB);
  expect(btnB.hasAttribute("title")).toBe(false);
  expect(screen.getByRole("tooltip").textContent).toBe("첫 번째 동작");

  fireEvent.pointerOut(btnB, { relatedTarget: document.body });
  expect(btnB.getAttribute("title")).toBe("두 번째 동작");
  expect(screen.getByRole("tooltip").textContent).toBe("첫 번째 동작");
});

test("hovering inner titled child then focusing outer titled parent opens parent tooltip with live title text", async () => {
  render(
    <>
      <TooltipHost />
      <button type="button" title="바깥 설명">
        <span>바깥</span>
        <span data-testid="inner" title="안쪽 설명">안쪽</span>
      </button>
    </>,
  );

  const outer = screen.getByRole("button");
  const inner = screen.getByTestId("inner");

  fireEvent.pointerOver(inner);
  expect(inner.hasAttribute("title")).toBe(false);
  expect(outer.hasAttribute("title")).toBe(false);

  fireEvent.focusIn(outer);
  advanceTooltipDelay();
  expect(screen.getByRole("tooltip").textContent).toBe("바깥 설명");

  act(() => {
    outer.setAttribute("title", "바뀐 바깥 설명");
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(outer.hasAttribute("title")).toBe(false);
  expect(screen.getByRole("tooltip").textContent).toBe("바뀐 바깥 설명");

  fireEvent.pointerOut(inner, { relatedTarget: document.body });
  expect(inner.getAttribute("title")).toBe("안쪽 설명");
  expect(outer.getAttribute("title")).toBe("바뀐 바깥 설명");
});

test("hovering A then focusing A without leaving opens focus tooltip while keeping A title suppressed", () => {
  render(
    <>
      <TooltipHost />
      <button type="button" title="저장하기">저장</button>
    </>,
  );

  const btnA = screen.getByRole("button", { name: "저장" });

  fireEvent.pointerOver(btnA);
  expect(btnA.hasAttribute("title")).toBe(false);
  expect(screen.queryByRole("tooltip")).toBeNull();

  fireEvent.focusIn(btnA);
  advanceTooltipDelay();
  expect(btnA.hasAttribute("title")).toBe(false);
  expect(screen.getByRole("tooltip").textContent).toBe("저장하기");
});

test("mouse click focus on input does not open tooltip while subsequent keyboard focus does", () => {
  render(
    <>
      <TooltipHost />
      <input type="text" aria-label="종목" title="종목 코드 입력" />
    </>,
  );

  const input = screen.getByRole("textbox", { name: "종목" });

  fireEvent.pointerDown(input);
  fireEvent.focusIn(input);
  advanceTooltipDelay();
  expect(screen.queryByRole("tooltip")).toBeNull();

  fireEvent.focusOut(input);
  fireEvent.focusIn(input);
  advanceTooltipDelay();
  expect(screen.getByRole("tooltip").textContent).toBe("종목 코드 입력");
});

test("touch tap focus after pointerup and compatibility mousedown does not open tooltip while keyboard focus does", () => {
  render(
    <>
      <TooltipHost />
      <input type="text" aria-label="종목" title="종목 코드 입력" />
    </>,
  );

  const input = screen.getByRole("textbox", { name: "종목" });

  fireEvent.pointerDown(input);
  fireEvent.pointerUp(input);
  fireEvent.mouseDown(input);
  fireEvent.focusIn(input);
  fireEvent.mouseUp(input);
  advanceTooltipDelay();
  expect(screen.queryByRole("tooltip")).toBeNull();

  fireEvent.focusOut(input);
  fireEvent.focusIn(input);
  advanceTooltipDelay();
  expect(screen.getByRole("tooltip").textContent).toBe("종목 코드 입력");
});

test("data-own-tooltip suppresses title on hover and restores on leave without opening TooltipHost on focus", () => {
  render(
    <>
      <TooltipHost />
      <button type="button" data-own-tooltip="" title="자체 툴팁">날짜</button>
    </>,
  );

  const btn = screen.getByRole("button", { name: "날짜" });

  fireEvent.pointerOver(btn);
  expect(btn.hasAttribute("title")).toBe(false);

  fireEvent.pointerOut(btn, { relatedTarget: document.body });
  expect(btn.getAttribute("title")).toBe("자체 툴팁");

  fireEvent.focusIn(btn);
  advanceTooltipDelay();
  expect(screen.queryByRole("tooltip")).toBeNull();
});

test("pointer click inside stopPropagation ancestor does not open tooltip", () => {
  render(
    <>
      <TooltipHost />
      <div onPointerDown={(e) => e.stopPropagation()}>
        <button type="button" title="전 거래일">이전</button>
      </div>
    </>,
  );

  const btn = screen.getByRole("button", { name: "이전" });

  fireEvent.pointerDown(btn);
  fireEvent.focusIn(btn);
  advanceTooltipDelay();
  expect(screen.queryByRole("tooltip")).toBeNull();

  fireEvent.pointerUp(btn);
  fireEvent.focusOut(btn);
  fireEvent.focusIn(btn);
  advanceTooltipDelay();
  expect(screen.getByRole("tooltip").textContent).toBe("전 거래일");
});

test("removing title from hovered inner child falls back to outer titled ancestor on focus", () => {
  render(
    <>
      <TooltipHost />
      <div data-testid="outer" title="바깥 설명">
        <button type="button" title="안쪽 설명">안쪽</button>
      </div>
    </>,
  );

  const outer = screen.getByTestId("outer");
  const inner = screen.getByRole("button", { name: "안쪽" });

  fireEvent.pointerOver(inner);
  expect(inner.hasAttribute("title")).toBe(false);
  expect(outer.hasAttribute("title")).toBe(false);

  act(() => {
    inner.removeAttribute("title");
  });

  fireEvent.focusIn(inner);
  advanceTooltipDelay();
  expect(screen.getByRole("tooltip").textContent).toBe("바깥 설명");

  fireEvent.pointerOut(inner, { relatedTarget: document.body });
  expect(inner.hasAttribute("title")).toBe(false);
  expect(outer.getAttribute("title")).toBe("바깥 설명");
});
