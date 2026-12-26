// @vitest-environment happy-dom
import { fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { DEFAULT_ORDER_SETTINGS } from "../../layout/windows/orderSettings";
import { applyDensity, DENSITY_SCALE, pairRowHeightPx } from "../../persist/density";
import { THEME_STORAGE_KEY } from "../../persist/theme";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useUiStore } from "../../stores/ui";
import { resetDomAfterEach } from "../../test/domSetup";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { GeneralMenuContent } from "./GeneralMenuContent";
import { ScreenTab } from "./ScreenTab";
import { SPECIMEN_FRAME_PX } from "./specimenLines";

resetDomAfterEach();

beforeEach(() => {
  applyDensity("compact");
  document.documentElement.dataset.theme = "dark";
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  stubFetch(() => ({ body: { menus: [] } }));
});

const listCount = () => screen.getByTestId("specimen-list-count").textContent;
const ladderCount = () => screen.getByTestId("specimen-ladder-count").textContent;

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
  expect(screen.getByText("밀도, 색상 모드, 우클릭 메뉴는 이 브라우저에, 호가 간격은 계정에 저장합니다")).toBeTruthy();
});

test("밀도 6단계마다 견본의 이 높이에 N줄이 실제 두 줄 행 높이로 나눈 몫이고 견본 줄 수가 따라간다", () => {
  renderWithProviders(<ScreenTab />, { withToast: false });
  const slider = screen.getByRole<HTMLInputElement>("slider", { name: "목록 밀도" });
  const frame = screen.getByTestId("specimen-list-frame");

  for (const spec of DENSITY_SCALE) {
    fireEvent.change(slider, { target: { value: String(spec.step) } });
    const lines = Math.floor(SPECIMEN_FRAME_PX / pairRowHeightPx(spec.value));
    expect(listCount(), spec.value).toBe(`이 높이에 ${lines}줄`);
    expect(frame.querySelectorAll('[data-specimen-row="list"]').length, spec.value).toBe(Math.ceil(SPECIMEN_FRAME_PX / pairRowHeightPx(spec.value)));
  }
  expect(frame.getAttribute("aria-hidden")).toBe("true");
});

test("호가 간격은 따로 정하기와 밀도 따르기로 바뀌고 견본 호가 줄과 줄 수가 바로 바뀐다", () => {
  renderWithProviders(<ScreenTab />, { withToast: false });
  const ladderFrame = screen.getByTestId("specimen-ladder-frame");
  const ladder = screen.getByTestId("density-ladder");

  expect(within(ladder).queryByRole("slider")).toBeNull();
  expect(ladder.textContent).toContain("밀도 따름");
  expect(ladder.textContent).toContain("목록 밀도를 바꾸면 함께 바뀝니다");
  expect(ladderFrame.dataset.ladderDensity).toBe("compact");
  expect(ladderCount()).toBe("이 높이에 7줄");

  fireEvent.change(screen.getByRole("slider", { name: "목록 밀도" }), { target: { value: "1" } });
  expect(ladderFrame.dataset.ladderDensity).toBe("nano");
  expect(ladderCount()).toBe("10줄 모두 보임");

  fireEvent.click(within(ladder).getByRole("button", { name: "따로 정하기" }));
  expect(useUiStore.getState().prefs.orderSettings.ladderDensity).toBe("nano");
  const ladderSlider = within(ladder).getByRole<HTMLInputElement>("slider", { name: "호가 간격 단계" });
  fireEvent.change(ladderSlider, { target: { value: "6" } });
  expect(useUiStore.getState().prefs.orderSettings.ladderDensity).toBe("spacious");
  expect(ladderFrame.dataset.ladderDensity).toBe("spacious");
  expect(ladderCount()).toBe("이 높이에 5줄");

  fireEvent.change(screen.getByRole("slider", { name: "목록 밀도" }), { target: { value: "4" } });
  expect(ladderFrame.dataset.ladderDensity).toBe("spacious");

  fireEvent.click(within(ladder).getByRole("button", { name: "밀도 따르기" }));
  expect(useUiStore.getState().prefs.orderSettings.ladderDensity).toBe("auto");
  expect(ladderFrame.dataset.ladderDensity).toBe("compact");
  expect(within(ladder).queryByRole("slider")).toBeNull();
});

test("따로 고정된 호가 간격은 목록 밀도를 바꿔도 견본 호가 줄이 고정 값을 그린다", () => {
  useUiStore.getState().load({ ...DEFAULT_UI_PREFS, orderSettings: { ...DEFAULT_ORDER_SETTINGS, ladderDensity: "normal" } }, {});
  renderWithProviders(<ScreenTab />, { withToast: false });
  const ladderFrame = screen.getByTestId("specimen-ladder-frame");
  const ladder = screen.getByTestId("density-ladder");

  expect(ladder.textContent).toContain("보통");
  expect(within(ladder).getByRole("button", { name: "밀도 따르기" })).toBeTruthy();
  expect(within(ladder).getByRole("slider", { name: "호가 간격 단계" }).getAttribute("aria-valuetext")).toBe("보통 · 24px 줄 · 글자 14px");
  fireEvent.change(screen.getByRole("slider", { name: "목록 밀도" }), { target: { value: "1" } });
  expect(ladderFrame.dataset.ladderDensity).toBe("normal");
  expect(ladderCount()).toBe("이 높이에 6줄");
});

test("색상 모드는 다크·화이트 두 그림 중 하나를 눌러 고르고 방향키로도 고르며 고른 것만 탭 순서에 든다", () => {
  renderWithProviders(<ScreenTab />, { withToast: false });
  const group = screen.getByRole("radiogroup", { name: "색상 모드" });
  const dark = within(group).getByRole<HTMLButtonElement>("radio", { name: "다크" });
  const light = within(group).getByRole<HTMLButtonElement>("radio", { name: "화이트" });

  expect(dark.getAttribute("aria-checked")).toBe("true");
  expect(light.getAttribute("aria-checked")).toBe("false");
  expect(dark.tabIndex).toBe(0);
  expect(light.tabIndex).toBe(-1);
  expect(dark.querySelector('[data-theme="dark"] svg')).toBeTruthy();
  expect(light.querySelector('[data-theme="light"] svg')).toBeTruthy();

  dark.focus();
  fireEvent.keyDown(dark, { key: "ArrowRight" });
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(light.getAttribute("aria-checked")).toBe("true");
  expect(document.activeElement).toBe(light);
  expect(light.tabIndex).toBe(0);
  expect(dark.tabIndex).toBe(-1);

  fireEvent.keyDown(light, { key: "ArrowRight" });
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(document.activeElement).toBe(dark);

  fireEvent.keyDown(dark, { key: "ArrowUp" });
  expect(document.documentElement.dataset.theme).toBe("light");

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
