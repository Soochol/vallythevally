// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { customParams, type CustomDefinition, type CustomSpec } from "../../chart/indicators/custom";
import { chartWindows, useLayoutStore } from "../../stores/layout";
import { CustomParamRow } from "./CustomSettings";

afterEach(cleanup);

const at = { line: 1, col: 1, endLine: 1, endCol: 1 };
const definition = (step: number | null): CustomDefinition => ({ name: "내 지표", source: "", params: [{ id: 0, name: "n", label: "기간", value: 20, low: 5, high: 120, step, at }], plots: [], marks: [], fills: [], paints: [], numbers: [], series: ["close"], frames: [], symbols: [], place: "price", cloud: null, choices: [], unscreenable: null });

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
