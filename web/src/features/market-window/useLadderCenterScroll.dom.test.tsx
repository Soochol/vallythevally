// @vitest-environment happy-dom
import { useRef } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { resetDomAfterEach } from "../../test/domSetup";
import type { LadderRow } from "./ladder";
import { centerRowOffset, useLadderCenterScroll } from "./useLadderCenterScroll";

resetDomAfterEach();

const ROW_HEIGHT = 20;
const PADDING_TOP = 4;

function makeRows(currentIndex: number | null): LadderRow[] {
  return Array.from({ length: 20 }, (_, index) => ({
    key: `row-${index}`,
    price: 71_000 - index * 100,
    ask: index < 10 ? { price: 71_000 - index * 100, quantity: 10, change: 0 } : null,
    bid: index >= 10 ? { price: 71_000 - index * 100, quantity: 20, change: 0 } : null,
    askRatio: index < 10 ? 0.5 : 0,
    bidRatio: index >= 10 ? 0.5 : 0,
    askUnreceived: false,
    bidUnreceived: false,
    current: index === currentIndex,
    repeat: false,
    rate: 0,
  }));
}

interface LayoutMetrics {
  clientHeight: number;
  scrollHeight: number;
  headHeight?: number;
  scrollSets?: number;
}

function attachLayoutMetrics(container: HTMLElement, metrics: LayoutMetrics) {
  let scrollTop = 0;
  Object.defineProperty(container, "clientHeight", { configurable: true, get: () => metrics.clientHeight });
  Object.defineProperty(container, "scrollHeight", { configurable: true, get: () => metrics.scrollHeight });
  Object.defineProperty(container, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      metrics.scrollSets = (metrics.scrollSets ?? 0) + 1;
      const max = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
      scrollTop = Math.min(max, Math.max(0, Math.round(value)));
    },
  });
  container.getBoundingClientRect = () => new DOMRect(0, 100, 300, metrics.clientHeight);

  const head = container.querySelector<HTMLElement>(".od-colhead");
  if (head) {
    Object.defineProperty(head, "offsetHeight", { configurable: true, get: () => metrics.headHeight ?? 0 });
  }

  const rows = [...container.querySelectorAll<HTMLElement>(".mw-lr")];
  rows.forEach((row, index) => {
    Object.defineProperty(row, "offsetHeight", { configurable: true, get: () => ROW_HEIGHT });
    row.getBoundingClientRect = () => {
      const headHeight = container.querySelector(".od-colhead") ? (metrics.headHeight ?? 0) : 0;
      const top = 100 + headHeight + PADDING_TOP + index * ROW_HEIGHT - scrollTop;
      return new DOMRect(0, top, 300, ROW_HEIGHT);
    };
  });
}

function installResizeSpy() {
  const active = new Set<{ readonly cb: () => void; readonly targets: Set<Element> }>();
  vi.stubGlobal(
    "ResizeObserver",
    class MockResizeObserver {
      private readonly entry: { readonly cb: () => void; readonly targets: Set<Element> };
      constructor(cb: ResizeObserverCallback) {
        this.entry = {
          cb: () => cb([], this as unknown as ResizeObserver),
          targets: new Set(),
        };
        active.add(this.entry);
      }
      observe(target: Element) {
        this.entry.targets.add(target);
      }
      unobserve(target: Element) {
        this.entry.targets.delete(target);
      }
      disconnect() {
        this.entry.targets.clear();
        active.delete(this.entry);
      }
    },
  );
  return {
    fire() {
      for (const entry of [...active]) entry.cb();
    },
    isObserved(target: Element) {
      return [...active].some((entry) => entry.targets.has(target));
    },
  };
}

const attachedNodes = new WeakSet<HTMLElement>();

function Harness({
  rows,
  metrics,
  rowHeightPx = ROW_HEIGHT,
  headSelector,
  hasHead = false,
}: {
  readonly rows: readonly LadderRow[];
  readonly metrics: LayoutMetrics;
  readonly rowHeightPx?: number;
  readonly headSelector?: string;
  readonly hasHead?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLadderCenterScroll(ref, rows, { headSelector, hasHead, rowHeightPx });
  return (
    <div
      ref={(node) => {
        ref.current = node;
        if (node && !attachedNodes.has(node)) {
          attachedNodes.add(node);
          attachLayoutMetrics(node, metrics);
        }
      }}
      data-testid="ladder-box"
    >
      {hasHead && (
        <div
          ref={(node) => {
            if (node) {
              Object.defineProperty(node, "offsetHeight", {
                configurable: true,
                get: () => metrics.headHeight ?? 0,
              });
            }
          }}
          className="od-colhead"
          data-testid="ladder-head"
        />
      )}
      <div className="mw-ladder">
        {rows.map((row, index) => (
          <div
            key={row.key}
            className="mw-lr"
            data-side={index < 10 ? "ask" : "bid"}
            data-current={row.current ? "" : undefined}
          />
        ))}
      </div>
    </div>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("centerRowOffset", () => {
  test("현재가 줄을 컨테이너 가운데로 맞추고 headSelector가 있으면 헤더 높이를 뺀다", () => {
    const container = document.createElement("div");
    const head = document.createElement("div");
    head.className = "od-colhead";
    container.append(head);
    for (let index = 0; index < 20; index++) {
      const row = document.createElement("div");
      row.className = "mw-lr";
      row.dataset.side = index < 10 ? "ask" : "bid";
      if (index === 10) row.dataset.current = "";
      container.append(row);
    }
    attachLayoutMetrics(container, { clientHeight: 160, scrollHeight: 424, headHeight: 20 });

    expect(centerRowOffset(container, false)).toBe(154);
    expect(centerRowOffset(container, false, ".od-colhead")).toBe(144);
  });

  test("현재가 줄이 없을 때 fallbackToBid가 true면 첫 매수 줄을 가운데로 맞추고 false면 null을 준다", () => {
    const container = document.createElement("div");
    for (let index = 0; index < 20; index++) {
      const row = document.createElement("div");
      row.className = "mw-lr";
      row.dataset.side = index < 10 ? "ask" : "bid";
      container.append(row);
    }
    attachLayoutMetrics(container, { clientHeight: 140, scrollHeight: 404 });

    expect(centerRowOffset(container, false)).toBeNull();
    expect(centerRowOffset(container, true)).toBe(144);
  });
});

describe("useLadderCenterScroll", () => {
  test("낮은 창에서 처음 열리면 현재가 줄을 가운데에 놓고 현재가가 옮겨 가도 항상 가운데로 다시 맞춘다", () => {
    installResizeSpy();
    const metrics: LayoutMetrics = { clientHeight: 140, scrollHeight: 404 };
    const view = render(<Harness key="005930" rows={makeRows(10)} metrics={metrics} />);
    const box = view.getByTestId("ladder-box");

    expect(box.scrollTop).toBe(144);

    view.rerender(<Harness key="005930" rows={makeRows(8)} metrics={metrics} />);
    expect(box.scrollTop).toBe(104);
  });

  test("높은 창으로 열렸다 낮아지면 현재가 줄을 가운데에 놓고 다시 커지면 맨 위로 되돌린다", () => {
    const resize = installResizeSpy();
    const metrics: LayoutMetrics = { clientHeight: 460, scrollHeight: 404 };
    const view = render(<Harness key="005930" rows={makeRows(10)} metrics={metrics} />);
    const box = view.getByTestId("ladder-box");

    expect(box.scrollTop).toBe(0);

    metrics.clientHeight = 140;
    act(() => resize.fire());
    expect(box.scrollTop).toBe(144);

    metrics.clientHeight = 460;
    act(() => resize.fire());
    expect(box.scrollTop).toBe(0);
  });

  test("현재가가 없으면 첫 매수 줄을 가운데에 맞추고 행 높이가 바뀌어도 다시 맞춘다", () => {
    installResizeSpy();
    const metrics: LayoutMetrics = { clientHeight: 140, scrollHeight: 404 };
    const view = render(<Harness key="005930" rows={makeRows(null)} metrics={metrics} rowHeightPx={20} />);
    const box = view.getByTestId("ladder-box");

    expect(box.scrollTop).toBe(144);

    box.scrollTop = 0;
    view.rerender(<Harness key="005930" rows={makeRows(null)} metrics={metrics} rowHeightPx={24} />);
    expect(box.scrollTop).toBe(144);
  });

  test("열 머리가 나타나거나 사라지고 높이가 바뀌면 다시 가운데에 맞추며 ResizeObserver로 감시한다", () => {
    const resize = installResizeSpy();
    const metrics: LayoutMetrics = { clientHeight: 160, scrollHeight: 404, headHeight: 20 };
    const view = render(
      <Harness key="005930" rows={makeRows(10)} metrics={metrics} headSelector=".od-colhead" hasHead={false} />,
    );
    const box = view.getByTestId("ladder-box");
    expect(box.scrollTop).toBe(134);

    metrics.scrollHeight = 424;
    view.rerender(
      <Harness key="005930" rows={makeRows(10)} metrics={metrics} headSelector=".od-colhead" hasHead={true} />,
    );
    const head = view.getByTestId("ladder-head");
    expect(resize.isObserved(head)).toBe(true);
    expect(box.scrollTop).toBe(144);

    metrics.headHeight = 30;
    metrics.scrollHeight = 434;
    act(() => resize.fire());
    expect(box.scrollTop).toBe(149);

    metrics.scrollHeight = 404;
    view.rerender(
      <Harness key="005930" rows={makeRows(10)} metrics={metrics} headSelector=".od-colhead" hasHead={false} />,
    );
    expect(box.scrollTop).toBe(134);
  });

  test("초점 이동 등으로 scrollTop이 밀리면 scroll 이벤트에서 즉시 원래 가운데 위치로 되돌리고 이미 맞으면 다시 쓰지 않는다", () => {
    installResizeSpy();
    const metrics: LayoutMetrics = { clientHeight: 140, scrollHeight: 404 };
    const view = render(<Harness key="005930" rows={makeRows(10)} metrics={metrics} />);
    const box = view.getByTestId("ladder-box");
    expect(box.scrollTop).toBe(144);

    box.scrollTop = 220;
    const writesBeforeSnap = metrics.scrollSets ?? 0;
    act(() => {
      box.dispatchEvent(new Event("scroll"));
    });
    expect(box.scrollTop).toBe(144);
    expect(metrics.scrollSets).toBe(writesBeforeSnap + 1);

    const writesAtTarget = metrics.scrollSets ?? 0;
    act(() => {
      box.dispatchEvent(new Event("scroll"));
    });
    expect(box.scrollTop).toBe(144);
    expect(metrics.scrollSets).toBe(writesAtTarget);

    view.rerender(<Harness key="005930" rows={makeRows(19)} metrics={metrics} />);
    expect(box.scrollTop).toBe(264);
    const writesAtMax = metrics.scrollSets ?? 0;
    act(() => {
      box.dispatchEvent(new Event("scroll"));
    });
    expect(box.scrollTop).toBe(264);
    expect(metrics.scrollSets).toBe(writesAtMax);
  });
});
