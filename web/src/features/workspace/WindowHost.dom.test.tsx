// @vitest-environment happy-dom
import { createRef } from "react";
import { act, render } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { WindowId } from "../../layout/kinds";
import { holdCodeStage } from "../../stores/customIndicatorStage";
import type { WindowState } from "../../stores/layout";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";

let renderCount = 0;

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
  },
}));

import { WindowHost } from "./WindowHost";

beforeEach(() => {
  installDomShims();
  renderCount = 0;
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
