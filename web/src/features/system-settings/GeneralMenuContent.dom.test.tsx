// @vitest-environment happy-dom
import { fireEvent, renderHook, screen, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { appliedDensity, applyDensity, DENSITY_STORAGE_KEY } from "../../persist/density";
import { THEME_STORAGE_KEY } from "../../persist/theme";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useShownLadderDensity, useUiStore } from "../../stores/ui";
import { resetDomAfterEach } from "../../test/domSetup";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { GeneralMenuContent } from "./GeneralMenuContent";
import { ScreenTab } from "./ScreenTab";

resetDomAfterEach();

beforeEach(() => {
  applyDensity("compact");
  document.documentElement.dataset.theme = "dark";
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  stubFetch(() => ({ body: { menus: [] } }));
});

test("화면 탭에 6단계 목록 밀도 슬라이더와 양 끝 이름, 조작부 없는 화면 배율 구역이 보인다", () => {
  renderWithProviders(<GeneralMenuContent />, { withToast: false });

  const densitySection = screen.getByRole("region", { name: "목록 밀도" });
  const slider = within(densitySection).getByRole<HTMLInputElement>("slider", { name: "목록 밀도" });
  expect(slider.min).toBe("1");
  expect(slider.max).toBe("6");
  expect(slider.step).toBe("1");
  expect(slider.value).toBe("4");
  expect(slider.getAttribute("aria-valuetext")).toBe("촘촘 · 목록 26px · 체결·호가 21px · 글자 14px");
  expect(densitySection.textContent).toContain("최대 밀집");
  expect(densitySection.querySelector(".sys-den-ends")?.textContent).toBe("최대 밀집여유");

  const ticks = within(densitySection).getByTestId("density-ticks").children;
  expect(ticks).toHaveLength(6);
  expect(ticks[3]?.hasAttribute("data-default")).toBe(true);
  expect(ticks[3]?.hasAttribute("data-current")).toBe(true);
  expect(ticks[0]?.hasAttribute("data-passed")).toBe(true);
  expect(ticks[4]?.hasAttribute("data-passed")).toBe(false);

  const readout = within(densitySection).getByTestId("density-readout");
  expect(readout.textContent).toBe("촘촘");
  expect(within(densitySection).queryByRole("button", { name: "처음 값" })).toBeNull();

  fireEvent.change(slider, { target: { value: "1" } });
  expect(document.documentElement.dataset.density).toBe("nano");
  expect(readout.textContent).toBe("최대 밀집");
  const resetButton = within(densitySection).getByRole("button", { name: "처음 값" });

  fireEvent.change(slider, { target: { value: "6" } });
  expect(document.documentElement.dataset.density).toBe("spacious");
  expect(readout.textContent).toBe("여유");

  fireEvent.click(resetButton);
  expect(document.documentElement.dataset.density).toBe("compact");
  expect(slider.value).toBe("4");
  expect(within(densitySection).queryByRole("button", { name: "처음 값" })).toBeNull();

  const zoomSection = screen.getByRole("region", { name: "화면 배율" });
  expect(zoomSection.textContent).toContain("전체 크기는 확대/축소로 바꿉니다. 목록 밀도와 곱해집니다");
  expect(zoomSection.querySelectorAll("button, input, [role='radio'], [role='radiogroup']")).toHaveLength(0);
  expect(zoomSection.querySelectorAll("kbd").length).toBeGreaterThanOrEqual(6);
  expect(screen.getByText("밀도와 색상 모드는 이 브라우저에, 호가 간격은 계정에 저장합니다")).toBeTruthy();
});

test("밀도와 호가 간격 막대는 가리키기만 하면 바뀌지 않고 눌러야 바뀐다", () => {
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, orderSettings: { ...DEFAULT_UI_PREFS.orderSettings, ladderDensity: "micro" } }, {});
  renderWithProviders(<ScreenTab />, { withToast: false });
  const list = screen.getByRole<HTMLInputElement>("slider", { name: "목록 밀도" });
  const ladder = screen.getByRole<HTMLInputElement>("slider", { name: "호가 간격 단계" });
  const shownLadder = renderHook(() => useShownLadderDensity()).result;

  for (const slider of [list, ladder]) {
    slider.getBoundingClientRect = () => new DOMRect(0, 0, 600, 40);
    fireEvent.pointerMove(slider, { clientX: 590, pointerType: "mouse" });
  }
  expect(appliedDensity()).toBe("compact");
  expect(shownLadder.current).toBe("micro");
  expect(screen.getByTestId("density-readout").textContent).toBe("촘촘");

  fireEvent.change(list, { target: { value: "6" } });
  fireEvent.change(ladder, { target: { value: "1" } });
  expect(appliedDensity()).toBe("spacious");
  expect(globalThis.localStorage.getItem(DENSITY_STORAGE_KEY)).toBe("spacious");
  expect(shownLadder.current).toBe("nano");
});

test("호가 간격은 밀도 따름과 따로 정하기 가운데 고르고 따로 정할 때만 단계를 고른다", () => {
  renderWithProviders(<ScreenTab />, { withToast: false });
  const ladder = screen.getByTestId("density-ladder");
  const basis = (name: string) => within(ladder).getByRole("radio", { name });
  expect(basis("밀도 따름").getAttribute("aria-checked")).toBe("true");
  expect(within(ladder).queryByRole("slider")).toBeNull();

  fireEvent.change(screen.getByRole("slider", { name: "목록 밀도" }), { target: { value: "1" } });
  fireEvent.click(basis("따로 정하기"));
  expect(useUiStore.getState().prefs.orderSettings.ladderDensity).toBe("nano");
  const steps = within(ladder).getByRole<HTMLInputElement>("slider", { name: "호가 간격 단계" });
  fireEvent.change(steps, { target: { value: "5" } });
  expect(useUiStore.getState().prefs.orderSettings.ladderDensity).toBe("normal");
  expect(steps.getAttribute("aria-valuetext")).toBe("보통 · 24px 줄 · 글자 14px");

  fireEvent.click(basis("밀도 따름"));
  expect(useUiStore.getState().prefs.orderSettings.ladderDensity).toBe("auto");
  expect(within(ladder).queryByRole("slider")).toBeNull();
});

test("색상 모드는 다크·화이트 중 하나를 눌러 고르고 방향키로도 고르며 고른 것만 탭 순서에 든다", () => {
  renderWithProviders(<ScreenTab />, { withToast: false });
  const group = screen.getByRole("radiogroup", { name: "색상 모드" });
  const dark = within(group).getByRole<HTMLButtonElement>("radio", { name: "다크" });
  const light = within(group).getByRole<HTMLButtonElement>("radio", { name: "화이트" });
  expect([dark.tabIndex, light.tabIndex]).toEqual([0, -1]);

  dark.focus();
  fireEvent.keyDown(dark, { key: "ArrowRight" });
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(document.activeElement).toBe(light);
  expect([dark.tabIndex, light.tabIndex]).toEqual([-1, 0]);

  fireEvent.click(dark);
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(globalThis.localStorage.getItem(THEME_STORAGE_KEY)).toBe("editorial-dark");
});

test("주문 확인과 읽기 전용 서버 값은 운영자 화면 탭에만 남는다", () => {
  const { unmount } = renderWithProviders(<ScreenTab />, { withToast: false });
  expect(screen.queryByRole("switch", { name: /주문 확인/ })).toBeNull();
  unmount();

  renderWithProviders(<GeneralMenuContent />, { withToast: false });
  const confirm = screen.getByRole("switch", { name: /주문 확인/ });
  expect(confirm.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(confirm);
  expect(useUiStore.getState().prefs.orderSettings.confirmOrders).toBe(true);
});
