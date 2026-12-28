// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { customParams, type CustomDefinition, type CustomSpec } from "../../chart/indicators/custom";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { useCustomIndicators } from "../../stores/customIndicators";
import { CustomParamRow, CustomSettings } from "./CustomSettings";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const at = { line: 1, col: 1, endLine: 1, endCol: 1 };
const definition = (step: number | null): CustomDefinition => ({ name: "내 지표", source: "", params: [{ id: 0, name: "n", label: "기간", value: 20, low: 5, high: 120, step, at }], plots: [], marks: [], fills: [], paints: [], numbers: [], alerts: [], series: ["close"], frames: [], symbols: [], place: "price", cloud: null, choices: [], unscreenable: null, dayOnly: null });

function type(step: number | null, text: string) {
  const cell = () => chartWindows(useLayoutStore.getState().layout)[0]!;
  const id = useLayoutStore.getState().addIndicator(cell().id, { kind: "custom", indicatorId: "d", params: {}, definition: null }, { colors: [], width: 1, plots: {} }, "price")!;
  const config = cell().chartSettings.indicators.find((item) => item.id === id)!;
  const param = customParams({ ...(config.spec as CustomSpec), definition: definition(step) })[0]!;
  render(<CustomParamRow cellId={cell().id} config={config} param={param} />);
  const input = screen.getByRole("textbox", { name: "기간" });
  fireEvent.change(input, { target: { value: text } });
  const stored = cell().chartSettings.indicators.find((item) => item.id === id)!.spec as CustomSpec;
  return { invalid: input.getAttribute("aria-invalid"), params: stored.params };
}

it("정수 조절값에 소수를 치면 알리고 넣지 않는다", () => {
  expect(type(null, "7.5")).toEqual({ invalid: "true", params: {} });
  expect(screen.getByRole("alert").textContent).toContain("정수");
});

it("step이 있는 조절값은 그 간격의 값만 넣는다", () => {
  expect(type(5, "12")).toEqual({ invalid: "true", params: {} });
  cleanup();
  expect(type(5, "15")).toEqual({ invalid: "false", params: { n: 15 } });
});

const onScreen = (desktop: boolean) => vi.stubGlobal("matchMedia", () => ({ matches: desktop, addEventListener: () => {}, removeEventListener: () => {} }));

function openSettings(alerts: string[], desktop = true) {
  onScreen(desktop);
  const cell = () => chartWindows(useLayoutStore.getState().layout)[0]!;
  const id = useLayoutStore.getState().addIndicator(cell().id, { kind: "custom", indicatorId: "a", params: {}, definition: null }, { colors: [], width: 1, plots: {} }, "price")!;
  const made = { ...definition(null), params: [], alerts: alerts.map((label) => ({ label, at })) };
  useCustomIndicators.setState({ status: "ready", entries: [{ id: "a", name: "a", source: "", look: { place: null, plots: [] }, revision: 1, definition: made }] });
  render(<CustomSettings cellId={cell().id} configId={id} />);
  return () => cell().chartSettings.indicators.find((item) => item.id === id)!.alertsOff;
}

it("알림이 든 지표는 알림을 끄고 켜며 언제 울리는지 알린다", () => {
  const alertsOff = openSettings(["골든", "데드"]);
  const toggle = screen.getByRole("switch", { name: "이 지표의 알림" });
  expect(toggle.textContent).toContain("골든, 데드");
  expect(screen.getByText("앱을 열어 둔 동안, 화면에 띄운 차트에서만 울립니다")).toBeTruthy();
  fireEvent.click(toggle);
  expect([alertsOff(), toggle.getAttribute("aria-checked")]).toEqual([true, "false"]);
  fireEvent.click(toggle);
  expect([alertsOff(), toggle.getAttribute("aria-checked")]).toEqual([undefined, "true"]);
});

it("알림이 없는 지표에는 알림 자리가 없다", () => {
  openSettings([]);
  expect(screen.queryByRole("switch")).toBeNull();
});

it("알림이 울리지 않는 휴대폰 화면에는 알림 자리가 없다", () => {
  openSettings(["골든"], false);
  expect(screen.queryByRole("switch")).toBeNull();
});
