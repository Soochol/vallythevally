// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { applyDensity } from "../../persist/density";
import { resetDomAfterEach } from "../../test/domSetup";
import { LadderSpacingField } from "./LadderSpacingField";

resetDomAfterEach();

beforeEach(() => {
  applyDensity("compact");
});

test("목록 밀도 따름이면 단계 슬라이더 없이 전역 7단계 밀도에 맞춘 안내를 aria-describedby로 잇고 따로 고정을 누르면 지금 값으로 고정한다", () => {
  const onChange = vi.fn();
  const { container } = render(<LadderSpacingField value="auto" onChange={onChange} />);

  const group = container.querySelector<HTMLElement>('[role="group"][aria-label="호가 간격"]')!;
  expect([...group.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["목록 밀도 따름", "따로 고정"]);
  expect(screen.getByRole("button", { name: "목록 밀도 따름" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("slider")).toBeNull();

  const note = document.getElementById(group.getAttribute("aria-describedby")!);
  expect(note?.textContent).toBe("목록 밀도(촘촘)를 따라 20px 줄 · 글자 13px입니다");

  act(() => applyDensity("micro"));
  expect(note?.textContent).toBe("목록 밀도(최대 밀집)를 따라 14px 줄 · 글자 11px입니다");

  act(() => applyDensity("ultra"));
  expect(note?.textContent).toBe("목록 밀도(초촘촘)를 따라 16px 줄 · 글자 12px입니다");

  act(() => applyDensity("normal"));
  expect(note?.textContent).toBe("목록 밀도(보통)를 따라 24px 줄 · 글자 13px입니다");

  act(() => applyDensity("spacious"));
  expect(note?.textContent).toBe("목록 밀도(여유)를 따라 30px 줄 · 글자 14px입니다");

  act(() => applyDensity("relaxed"));
  expect(note?.textContent).toBe("목록 밀도(더 여유)를 따라 32px 줄 · 글자 14px입니다");

  act(() => applyDensity("max"));
  expect(note?.textContent).toBe("목록 밀도(최대 여유)를 따라 34px 줄 · 글자 14px입니다");

  fireEvent.click(screen.getByRole("button", { name: "따로 고정" }));
  expect(onChange).toHaveBeenCalledWith("max");
});

test("따로 고정이면 전역과 같은 7단계 슬라이더로 고르고 목록 밀도와 무관한 줄 높이를 안내하며 따름을 누르면 auto로 돌아간다", () => {
  applyDensity("spacious");
  const onChange = vi.fn();
  const { container } = render(<LadderSpacingField value="ultra" onChange={onChange} />);

  expect(screen.getByRole("button", { name: "따로 고정" }).getAttribute("aria-pressed")).toBe("true");
  const slider = screen.getByRole<HTMLInputElement>("slider", { name: "호가 간격 단계" });
  expect([slider.min, slider.max, slider.step, slider.value]).toEqual(["1", "7", "1", "2"]);
  expect(slider.getAttribute("aria-valuetext")).toBe("초촘촘 · 16px 줄 · 글자 12px");

  const group = container.querySelector<HTMLElement>('[role="group"][aria-label="호가 간격"]')!;
  const note = document.getElementById(group.getAttribute("aria-describedby")!);
  expect(note?.textContent).toBe("초촘촘 고정 · 목록 밀도와 무관하게 16px 줄 · 글자 12px입니다");

  fireEvent.change(slider, { target: { value: "1" } });
  expect(onChange).toHaveBeenLastCalledWith("micro");
  fireEvent.change(slider, { target: { value: "6" } });
  expect(onChange).toHaveBeenLastCalledWith("relaxed");
  fireEvent.change(slider, { target: { value: "7" } });
  expect(onChange).toHaveBeenLastCalledWith("max");

  fireEvent.click(screen.getByRole("button", { name: "목록 밀도 따름" }));
  expect(onChange).toHaveBeenLastCalledWith("auto");
});
