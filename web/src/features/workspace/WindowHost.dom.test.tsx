// @vitest-environment happy-dom
import { createRef } from "react";
import { act, render } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import type { WindowId } from "../../layout/kinds";
import { holdCodeStage } from "../../stores/customIndicatorStage";
import type { WindowState } from "../../stores/layout";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";

let renderCount = 0;
const preloads = { chart: vi.fn(), book: vi.fn() };
let alertOn = false;

vi.mock("../price-alerts/indicatorAlertsOn", () => ({ useAnyIndicatorAlertOn: () => alertOn }));

vi.mock("./windowKindViews", () => ({
  WINDOW_KIND_VIEWS: {
    trades: {
      content: {
        Content: ({ id }: { id: string }) => {
          renderCount += 1;
          return <div data-testid={`probe-${id}`} />;
        },
        overflow: "hidden",
        preload: () => {},
      },
    },
    chart: { content: { Content: () => <div data-testid="hidden-chart" />, overflow: "hidden", preload: () => preloads.chart() } },
    book: { content: { Content: () => <div data-testid="hidden-book" />, overflow: "hidden", preload: () => preloads.book() } },
  },
}));

import { WindowHost } from "./WindowHost";
import { WindowVisibleProvider } from "./windowVisibility";
import { wakeWorkspace } from "./workspaceAwake";

beforeEach(() => {
  installDomShims();
  renderCount = 0;
  alertOn = false;
  preloads.chart.mockClear();
  preloads.book.mockClear();
});

resetDomAfterEach();

test("WindowHost는 같은 창 id·kind·panel로 부모가 다시 그려질 때 내용 컴포넌트를 재렌더하지 않는다", () => {
  const panelEl = document.createElement("div");
  panelEl.id = "panel-trades";
  document.body.appendChild(panelEl);
  const parking = createRef<HTMLDivElement>();
  const tradesId = "trades" as WindowId;
  const firstWindow: WindowState = { id: tradesId, kind: "trades", link: "a" };
  const secondWindow: WindowState = { id: tradesId, kind: "trades", link: "b" };

  const view = render(<WindowHost window={firstWindow} panel="panel-trades" parking={parking} />);
  expect(renderCount).toBe(1);

  view.rerender(<WindowHost window={secondWindow} panel="panel-trades" parking={parking} />);
  expect(renderCount).toBe(1);

  view.rerender(<WindowHost window={secondWindow} panel={null} parking={parking} />);
  expect(renderCount).toBe(1);

  view.rerender(<WindowHost window={secondWindow} panel="panel-trades" parking={parking} />);
  expect(renderCount).toBe(2);
  expect(panelEl.querySelector('[data-testid="probe-trades"]')).toBeTruthy();

  panelEl.remove();
});

test("무대를 잡으면 가려져 있던 창의 내용이 무대에 서고, 놓으면 제자리로 돌아간다", () => {
  const stage = document.createElement("div");
  const parking = document.createElement("div");
  document.body.append(stage, parking);
  const tradesId = "trades" as WindowId;
  const window: WindowState = { id: tradesId, kind: "trades", link: null };
  const probe = () => document.querySelector('[data-testid="probe-trades"]');
  render(<WindowHost window={window} panel={null} parking={{ current: parking }} />);
  expect(probe()).toBeNull();

  let release = () => {};
  act(() => {
    release = holdCodeStage(tradesId, stage);
  });
  expect(stage.contains(probe())).toBe(true);

  act(() => release());
  expect(stage.childElementCount).toBe(0);
  expect(parking.childElementCount).toBe(1);

  stage.remove();
  parking.remove();
});

function renderBehindMarket() {
  const panel = document.createElement("div");
  panel.id = "panel-hidden";
  document.body.append(panel);
  const chart: WindowState = { id: "chart" as WindowId, kind: "chart", link: null, symbol: "005930", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS };
  const book: WindowState = { id: "book" as WindowId, kind: "book", link: null };
  const parking = createRef<HTMLDivElement>();
  render(
    <WindowVisibleProvider value={false}>
      <WindowHost window={chart} panel="panel-hidden" parking={parking} />
      <WindowHost window={book} panel="panel-hidden" parking={parking} />
    </WindowVisibleProvider>,
  );
  return { drawn: () => [...panel.querySelectorAll<HTMLElement>("[data-testid]")].map((element) => element.dataset.testid), remove: () => panel.remove() };
}

test("작업 영역이 숨은 채 지표 알림이 켜져 있으면 차트만 만든다", () => {
  alertOn = true;
  const market = renderBehindMarket();
  expect(market.drawn()).toEqual(["hidden-chart"]);
  expect(preloads.chart).toHaveBeenCalled();
  expect(preloads.book).not.toHaveBeenCalled();
  market.remove();
});

test("작업 영역을 쓰기 전에는 창 코드를 받지도 그리지도 않고, 깨우면 숨은 채로 만든다", () => {
  const market = renderBehindMarket();
  expect(market.drawn()).toEqual([]);
  expect(preloads.chart).not.toHaveBeenCalled();
  expect(preloads.book).not.toHaveBeenCalled();
  act(wakeWorkspace);
  expect(market.drawn()).toEqual(["hidden-chart", "hidden-book"]);
  expect(preloads.chart).toHaveBeenCalled();
  expect(preloads.book).toHaveBeenCalled();
  market.remove();
});
