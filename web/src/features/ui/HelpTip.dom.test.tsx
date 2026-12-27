// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { HelpTip } from "./HelpTip";

resetDomAfterEach();

beforeEach(() => {
  installDomShims();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

const HELP = { lead: "볼 수 있는 범위입니다.", terms: [["닫힘", "차트를 볼 수 없음"]], note: "1~100" } as const;

const mount = (onInputKey = vi.fn()) => {
  render(
    <div>
      <input aria-label="상한" onKeyDown={(event) => onInputKey(event.key)} />
      <HelpTip name="방문자 공개" help={HELP} />
      <p>바깥</p>
    </div>,
  );
  return { button: screen.getByRole("button", { name: "방문자 공개 설명" }), onInputKey };
};

const bubble = () => screen.queryByRole("tooltip", { hidden: true });
const elapse = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

test("누르면 고정해 열고 설명을 단추에 잇고 다시 누르면 닫는다", () => {
  const { button } = mount();
  expect(button.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(bubble()?.id).toBe(button.getAttribute("aria-describedby"));
  expect(bubble()?.textContent).toBe("볼 수 있는 범위입니다.닫힘차트를 볼 수 없음1~100");
  fireEvent.pointerLeave(button);
  expect(bubble()).not.toBeNull();
  fireEvent.click(button);
  expect(bubble()).toBeNull();
});

test("마우스는 잠깐 머물러야 열리고 벗어나면 닫힌다", () => {
  const { button } = mount();
  fireEvent.pointerEnter(button, { pointerType: "mouse" });
  elapse(199);
  expect(bubble()).toBeNull();
  elapse(1);
  expect(bubble()).not.toBeNull();
  fireEvent.pointerLeave(button);
  expect(bubble()).toBeNull();
});

test("터치로 스치는 것만으로는 열리지 않는다", () => {
  const { button } = mount();
  fireEvent.pointerEnter(button, { pointerType: "touch" });
  elapse(1000);
  expect(bubble()).toBeNull();
});

test("입력하는 중의 Esc는 풍선만 닫고 다음 Esc가 입력 칸에 닿는다", () => {
  const { button, onInputKey } = mount();
  const input = screen.getByRole("textbox", { name: "상한" });
  input.focus();
  fireEvent.pointerEnter(button, { pointerType: "mouse" });
  elapse(200);
  fireEvent.keyDown(input, { key: "Escape" });
  expect(bubble()).toBeNull();
  expect(onInputKey).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(onInputKey).toHaveBeenCalledWith("Escape");
});

test("바깥을 누르거나 초점이 옮겨 가면 닫힌다", () => {
  const { button } = mount();
  fireEvent.click(button);
  const outside = screen.getByText("바깥");
  expect(fireEvent.pointerDown(outside)).toBe(true);
  expect(bubble()).toBeNull();
  fireEvent.click(button);
  fireEvent.blur(button);
  expect(bubble()).toBeNull();
});
