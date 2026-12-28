// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useRef } from "react";
import { beforeEach, expect, test } from "vitest";
import { indicatorCssColor } from "../../chart/indicators/kinds";
import { readChartBackgroundHex } from "../../chart/theme";
import { windowId } from "../../layout/kinds";
import { resolveSeriesStyle } from "../../layout/windows/indexSeries";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { IndexIntradaySettingsPopover } from "./IndexIntradaySettingsPopover";

const INDEX = windowId("index");

beforeEach(() => {
  installDomShims();
  const layout = structuredClone(DEFAULT_LAYOUT);
  useLayoutStore.getState().load({
    ...layout,
    windows: [...layout.windows, { id: INDEX, kind: "index_intraday", link: null, view: { styles: { kospi: { color: "#123456", width: 4 } } } }],
  });
});

resetDomAfterEach();

function Host() {
  const anchor = useRef<HTMLButtonElement>(null);
  return <><button ref={anchor} type="button">열기</button><IndexIntradaySettingsPopover windowId={INDEX} anchor={anchor} /></>;
}

const line = (name: string) => screen.getByRole("button", { name: `${name} 색·굵기` });
const stroke = (name: string, attribute: string) => line(name).querySelector("svg line")!.getAttribute(attribute);
const barColor = (name: string) => stroke(name, "stroke");
const barHeight = (name: string) => stroke(name, "stroke-width");

test("지수 줄은 지금 고른 선 굵기를 그대로 그리고 굵기를 바꾸면 따라 바뀐다", () => {
  render(<Host />);
  expect(barHeight("코스피")).toBe("4");
  expect(barHeight("코스닥")).toBe("2");
  fireEvent.click(line("코스닥"));
  fireEvent.click(within(screen.getByRole("dialog", { name: "코스닥 색·굵기" })).getByRole("button", { name: "3px" }));
  expect(barHeight("코스닥")).toBe("3");
});

test("지수 줄은 저장된 선 색으로 그리고 누르면 색·굵기 고르기가 열리고 다시 누르면 닫힌다", () => {
  render(<Host />);
  const saved = indicatorCssColor(resolveSeriesStyle("kospi", { styles: { kospi: { color: "#123456" } } }).color, readChartBackgroundHex());
  expect(barColor("코스피")).toBe(saved);
  expect(barColor("코스닥")).not.toBe(saved);
  fireEvent.click(line("코스피"));
  expect(line("코스피").getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("dialog", { name: "코스피 색·굵기" })).toBeTruthy();
  fireEvent.click(line("코스피"));
  expect(screen.queryByRole("dialog", { name: "코스피 색·굵기" })).toBeNull();
});

test("지수 선은 네 굵기 가운데 고르고 처음 색으로 돌아갈 수 있다", () => {
  render(<Host />);
  fireEvent.click(line("코스피"));
  const panel = within(screen.getByRole("dialog", { name: "코스피 색·굵기" }));
  expect(within(panel.getByRole("group", { name: "코스피 굵기" })).getAllByRole("button")).toHaveLength(4);
  expect(panel.queryByRole("group", { name: "코스피 모양" })).toBeNull();
  fireEvent.click(panel.getByRole("button", { name: "처음 색" }));
  expect(barColor("코스피")).toBe(indicatorCssColor(resolveSeriesStyle("kospi", undefined).color));
});
