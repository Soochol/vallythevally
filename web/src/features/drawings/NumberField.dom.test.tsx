// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { NumberField } from "./NumberField";

afterEach(() => { document.body.replaceChildren(); });

function field(props: { value: number; emptyValue?: number; onChange: (value: number) => void }) {
  render(<NumberField label="금액" min={0} step={10} {...props} />);
  return screen.getByLabelText<HTMLInputElement>("금액");
}
const press = (type: string, clientX: number) => new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, isPrimary: true, pointerId: 1, clientX });

test("글자 칸의 좌우 방향키는 커서를 옮기도록 막지 않는다", () => {
  const input = field({ value: 50, onChange: vi.fn() });
  expect(fireEvent.keyDown(input, { key: "ArrowLeft" })).toBe(true);
  expect(fireEvent.keyDown(input, { key: "ArrowRight" })).toBe(true);
});

test("칸 위에서 끌면 놓을 때 한 번만 값을 알린다", () => {
  const onChange = vi.fn();
  const input = field({ value: 50, onChange });
  fireEvent(input, press("pointerdown", 100));
  input.focus();
  fireEvent(window, press("pointermove", 112));
  fireEvent(window, press("pointermove", 118));
  expect(onChange).not.toHaveBeenCalled();
  fireEvent(window, press("pointerup", 118));
  expect(onChange.mock.calls).toEqual([[80]]);
});

test("입력하던 칸을 끌면 글자 고르기로 두고 값은 바꾸지 않는다", () => {
  const onChange = vi.fn();
  const input = field({ value: 50, onChange });
  input.focus();
  fireEvent(input, press("pointerdown", 100));
  fireEvent(window, press("pointermove", 130));
  fireEvent(window, press("pointerup", 130));
  expect(onChange).not.toHaveBeenCalled();
});

test("비우면 정해 둔 빈 값을 알리고, 정하지 않은 칸은 이전 값을 지킨다", () => {
  const cleared = vi.fn();
  fireEvent.change(field({ value: 50, emptyValue: 0, onChange: cleared }), { target: { value: "" } });
  expect(cleared.mock.calls).toEqual([[0]]);
  document.body.replaceChildren();
  const kept = vi.fn();
  fireEvent.change(field({ value: 50, onChange: kept }), { target: { value: "" } });
  expect(kept).not.toHaveBeenCalled();
});
