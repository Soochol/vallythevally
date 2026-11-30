// @vitest-environment happy-dom
import { fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { applyDensity } from "../../persist/density";
import { resetDomAfterEach } from "../../test/domSetup";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { GeneralMenuContent } from "./GeneralMenuContent";

resetDomAfterEach();

beforeEach(() => {
  applyDensity("compact");
  stubFetch(() => ({ body: { menus: [] } }));
});

test("일반 메뉴에 7단계 목록 밀도 슬라이더와 조작부 없는 화면 배율 구역이 보인다", () => {
  renderWithProviders(<GeneralMenuContent />, { withToast: false });

  const densitySection = screen.getByRole("region", { name: "목록 밀도" });
  const slider = within(densitySection).getByRole<HTMLInputElement>("slider", { name: "목록 밀도" });
  expect(slider.min).toBe("1");
  expect(slider.max).toBe("7");
  expect(slider.step).toBe("1");
  expect(slider.value).toBe("3");
  expect(slider.getAttribute("aria-valuetext")).toBe("촘촘 · 목록 28px · 글자 13px · 호가 20px");

  const ticks = within(densitySection).getByTestId("density-ticks").children;
  expect(ticks).toHaveLength(7);
  expect(ticks[2]?.hasAttribute("data-default")).toBe(true);
  expect(ticks[2]?.hasAttribute("data-current")).toBe(true);
  expect(ticks[0]?.hasAttribute("data-passed")).toBe(true);
  expect(ticks[3]?.hasAttribute("data-passed")).toBe(false);

  const readout = within(densitySection).getByTestId("density-readout");
  expect(readout.textContent).toContain("촘촘");
  expect(readout.textContent).toContain("목록 28px · 글자 13px · 호가 20px");

  const preview = within(densitySection).getByTestId("density-preview");
  expect(preview.querySelector('[data-preview-kind="list"]')).toBeTruthy();
  expect(preview.querySelector('[data-preview-kind="ladder"]')).toBeTruthy();

  const resetButton = within(densitySection).getByRole<HTMLButtonElement>("button", { name: "기본값" });
  expect(resetButton.disabled).toBe(true);

  fireEvent.change(slider, { target: { value: "1" } });
  expect(document.documentElement.dataset.density).toBe("micro");
  expect(readout.textContent).toContain("최대 밀집");
  expect(readout.textContent).toContain("목록 20px · 글자 11px · 호가 14px");
  expect(resetButton.disabled).toBe(false);

  fireEvent.change(slider, { target: { value: "7" } });
  expect(document.documentElement.dataset.density).toBe("max");
  expect(readout.textContent).toContain("최대 여유");
  expect(readout.textContent).toContain("목록 44px · 글자 14px · 호가 34px");

  fireEvent.click(resetButton);
  expect(document.documentElement.dataset.density).toBe("compact");
  expect(slider.value).toBe("3");
  expect(resetButton.disabled).toBe(true);

  const zoomSection = screen.getByRole("region", { name: "화면 배율" });
  expect(zoomSection.textContent).toContain("전체 크기는 확대/축소로 바꿉니다. 목록 밀도와 곱해집니다");
  expect(zoomSection.querySelectorAll("button, input, [role='radio'], [role='radiogroup']")).toHaveLength(0);
  expect(zoomSection.querySelectorAll("kbd").length).toBeGreaterThanOrEqual(6);
});
