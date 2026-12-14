// @vitest-environment happy-dom
import { fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { DEFAULT_ORDER_SETTINGS } from "../../layout/windows/orderSettings";
import { applyDensity } from "../../persist/density";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useUiStore } from "../../stores/ui";
import { resetDomAfterEach } from "../../test/domSetup";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { GeneralMenuContent } from "./GeneralMenuContent";

resetDomAfterEach();

beforeEach(() => {
  applyDensity("compact");
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  stubFetch(() => ({ body: { menus: [] } }));
});

test("일반 메뉴에 7단계 목록 밀도 슬라이더와 조작부 없는 화면 배율 구역이 보인다", () => {
  renderWithProviders(<GeneralMenuContent />, { withToast: false });

  const densitySection = screen.getByRole("region", { name: "목록 밀도" });
  expect(densitySection.textContent).toContain("설정 창과 메뉴는 최대 밀집·초촘촘·촘촘·보통(여유 이상 동일) 4단계로 함께 조절되며, 위 막대와 창 머리는 바뀌지 않습니다");
  const slider = within(densitySection).getByRole<HTMLInputElement>("slider", { name: "목록 밀도" });
  expect(slider.min).toBe("1");
  expect(slider.max).toBe("7");
  expect(slider.step).toBe("1");
  expect(slider.value).toBe("3");
  expect(slider.getAttribute("aria-valuetext")).toBe("촘촘 · 목록 26px · 체결·호가 21px · 글자 13px");

  const ticks = within(densitySection).getByTestId("density-ticks").children;
  expect(ticks).toHaveLength(7);
  expect(ticks[2]?.hasAttribute("data-default")).toBe(true);
  expect(ticks[2]?.hasAttribute("data-current")).toBe(true);
  expect(ticks[0]?.hasAttribute("data-passed")).toBe(true);
  expect(ticks[3]?.hasAttribute("data-passed")).toBe(false);

  const readout = within(densitySection).getByTestId("density-readout");
  expect(readout.textContent).toContain("촘촘");
  expect(readout.textContent).toContain("목록 26px · 체결·호가 21px · 글자 13px");

  const preview = within(densitySection).getByTestId("density-preview");
  expect(preview.querySelector('[data-preview-kind="list"]')).toBeTruthy();
  expect(preview.querySelector('[data-preview-kind="ladder"]')).toBeTruthy();

  const resetButton = within(densitySection).getByRole<HTMLButtonElement>("button", { name: "기본값" });
  expect(resetButton.disabled).toBe(true);

  fireEvent.change(slider, { target: { value: "1" } });
  expect(document.documentElement.dataset.density).toBe("micro");
  expect(readout.textContent).toContain("최대 밀집");
  expect(readout.textContent).toContain("목록 20px · 체결·호가 16px · 글자 11px");
  expect(resetButton.disabled).toBe(false);

  fireEvent.change(slider, { target: { value: "7" } });
  expect(document.documentElement.dataset.density).toBe("max");
  expect(readout.textContent).toContain("최대 여유");
  expect(readout.textContent).toContain("목록 44px · 체결·호가 32px · 글자 14px");

  fireEvent.click(resetButton);
  expect(document.documentElement.dataset.density).toBe("compact");
  expect(slider.value).toBe("3");
  expect(resetButton.disabled).toBe(true);

  const zoomSection = screen.getByRole("region", { name: "화면 배율" });
  expect(zoomSection.textContent).toContain("전체 크기는 확대/축소로 바꿉니다. 목록 밀도와 곱해집니다");
  expect(zoomSection.querySelectorAll("button, input, [role='radio'], [role='radiogroup']")).toHaveLength(0);
  expect(zoomSection.querySelectorAll("kbd").length).toBeGreaterThanOrEqual(6);
});

test("목록 밀도 구역에 호가창 상태가 함께 보이고 따로 고정이면 미리보기 호가 줄이 고정 값을 그린다", () => {
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, orderSettings: { ...DEFAULT_ORDER_SETTINGS, ladderDensity: "normal" } }, {});
  renderWithProviders(<GeneralMenuContent />, { withToast: false });

  const densitySection = screen.getByRole("region", { name: "목록 밀도" });
  expect(densitySection.textContent).toContain("목록 밀도는 이 브라우저에, 호가창 설정은 계정에 저장됩니다");
  const ladder = within(densitySection).getByTestId("density-ladder");
  expect(within(ladder).getByRole("button", { name: "따로 고정" }).getAttribute("aria-pressed")).toBe("true");
  expect(ladder.textContent).toContain("보통 고정 · 목록 밀도와 무관하게 24px 줄 · 글자 13px입니다");
  const ladderPreview = within(densitySection).getByTestId("density-preview").querySelector<HTMLElement>('[data-preview-kind="ladder"]')!;
  expect(ladderPreview.dataset.ladderDensity).toBe("normal");

  fireEvent.change(within(densitySection).getByRole("slider", { name: "목록 밀도" }), { target: { value: "1" } });
  expect(ladderPreview.dataset.ladderDensity).toBe("normal");
  expect(within(densitySection).getByTestId("density-preview").style.getPropertyValue("--preview-ladder-h")).toBe("24px");

  fireEvent.click(within(ladder).getByRole("button", { name: "목록 밀도 따름" }));
  expect(useUiStore.getState().prefs.orderSettings.ladderDensity).toBe("auto");
  expect(ladderPreview.dataset.ladderDensity).toBe("micro");
  expect(within(densitySection).getByTestId("density-preview").style.getPropertyValue("--preview-ladder-h")).toBe("16px");
  expect(ladder.textContent).toContain("목록 밀도(최대 밀집)를 따라 16px 줄 · 글자 11px입니다");

  fireEvent.click(within(ladder).getByRole("button", { name: "따로 고정" }));
  expect(useUiStore.getState().prefs.orderSettings.ladderDensity).toBe("micro");
  fireEvent.change(within(ladder).getByRole("slider", { name: "호가 간격 단계" }), { target: { value: "7" } });
  expect(useUiStore.getState().prefs.orderSettings.ladderDensity).toBe("max");
  expect(ladderPreview.dataset.ladderDensity).toBe("max");
});
