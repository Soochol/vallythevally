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
const barHeight = (name: string) => line(name).querySelector<HTMLElement>(".idx-width-bar")!.style.height;

test("지수 줄은 지금 고른 선 굵기를 그대로 그리고 굵기를 바꾸면 따라 바뀐다", () => {
  render(<Host />);
  expect(barHeight("코스피")).toBe("4px");
  expect(barHeight("코스닥")).toBe("2px");
  fireEvent.click(line("코스닥"));
  fireEvent.click(within(screen.getByRole("radiogroup", { name: "코스닥 선 굵기" })).getByRole("radio", { name: "3px" }));
  expect(barHeight("코스닥")).toBe("3px");
});

test("지수 줄은 저장된 선 색으로 그리고 누르면 색·굵기 고르기가 열리고 다시 누르면 닫힌다", () => {
  render(<Host />);
  const saved = document.createElement("i");
  saved.style.color = indicatorCssColor(resolveSeriesStyle("kospi", { styles: { kospi: { color: "#123456" } } }).color, readChartBackgroundHex());
  expect(saved.style.color).not.toBe("");
  expect(line("코스피").style.color).toBe(saved.style.color);
  expect(line("코스닥").style.color).not.toBe(saved.style.color);
  fireEvent.click(line("코스피"));
  expect(line("코스피").getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector('[data-series-style-panel="kospi"]')).not.toBeNull();
  fireEvent.click(line("코스피"));
  expect(document.querySelector('[data-series-style-panel="kospi"]')).toBeNull();
});
