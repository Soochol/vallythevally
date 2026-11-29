// @vitest-environment happy-dom
import { screen, within } from "@testing-library/react";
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

test("일반 메뉴에 4단계 목록 밀도와 조작부 없는 화면 배율 구역이 보인다", () => {
  renderWithProviders(<GeneralMenuContent />, { withToast: false });

  const densitySection = screen.getByRole("region", { name: "목록 밀도" });
  const radios = within(densitySection).getAllByRole("radio");
  expect(radios.map((radio) => radio.textContent)).toEqual(["초촘촘", "촘촘", "보통", "여유"]);
  expect(within(densitySection).getByRole("radio", { name: "촘촘" }).getAttribute("aria-checked")).toBe("true");

  const zoomSection = screen.getByRole("region", { name: "화면 배율" });
  expect(zoomSection.textContent).toContain("글자와 화면 전체 크기는 확대/축소로 바꿉니다");
  expect(zoomSection.querySelectorAll("button, input, [role='radio'], [role='radiogroup']")).toHaveLength(0);
  expect(zoomSection.querySelectorAll("kbd").length).toBeGreaterThanOrEqual(6);
});
