// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import { applyDensity } from "../../persist/density";
import { resetDomAfterEach } from "../../test/domSetup";
import { LadderSpacingModes, LadderSpacingSteps } from "./LadderSpacingField";

resetDomAfterEach();

const Spacing = (props: ComponentProps<typeof LadderSpacingModes>) => <><LadderSpacingModes {...props} /><LadderSpacingSteps {...props} /></>;

beforeEach(() => {
  applyDensity("compact");
});

test("목록 밀도 따름이면 단계 슬라이더와 설명 문구 없이 따로 고정을 누르면 현재 전역 밀도로 고정한다", () => {
  const onChange = vi.fn();
  const { container } = render(<Spacing value="auto" onChange={onChange} />);

  const group = container.querySelector<HTMLElement>('[role="group"][aria-label="호가 간격"]')!;
  expect([...group.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["목록 밀도 따름", "따로 고정"]);
  expect(screen.getByRole("button", { name: "목록 밀도 따름" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("slider")).toBeNull();
  expect(group.getAttribute("aria-describedby")).toBeNull();
  expect(container.querySelector(".od-settings-note")).toBeNull();

  act(() => applyDensity("spacious"));
  fireEvent.click(screen.getByRole("button", { name: "따로 고정" }));
  expect(onChange).toHaveBeenCalledWith("spacious");
});

test("따로 고정이면 전역과 같은 6단계 슬라이더로 고르고 설명 문구 없이 따름을 누르면 auto로 돌아간다", () => {
  applyDensity("spacious");
  const onChange = vi.fn();
  const { container } = render(<Spacing value="ultra" onChange={onChange} />);

  expect(screen.getByRole("button", { name: "따로 고정" }).getAttribute("aria-pressed")).toBe("true");
  const slider = screen.getByRole<HTMLInputElement>("slider", { name: "호가 간격 단계" });
  expect([slider.min, slider.max, slider.step, slider.value]).toEqual(["1", "6", "1", "3"]);
  expect(slider.getAttribute("aria-valuetext")).toBe("초촘촘 · 18px 줄 · 글자 13px");

  const group = container.querySelector<HTMLElement>('[role="group"][aria-label="호가 간격"]')!;
  expect(group.getAttribute("aria-describedby")).toBeNull();
  expect(container.querySelector(".od-settings-note")).toBeNull();

  fireEvent.change(slider, { target: { value: "1" } });
  expect(onChange).toHaveBeenLastCalledWith("nano");
  fireEvent.change(slider, { target: { value: "6" } });
  expect(onChange).toHaveBeenLastCalledWith("spacious");

  fireEvent.click(screen.getByRole("button", { name: "목록 밀도 따름" }));
  expect(onChange).toHaveBeenLastCalledWith("auto");
});
