// @vitest-environment happy-dom
import { createRef } from "react";
import { render } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { WindowId } from "../../layout/kinds";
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
