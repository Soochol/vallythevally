// @vitest-environment happy-dom
import { useRef } from "react";
import { act, fireEvent, render } from "@testing-library/react";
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
    current: index === currentIndex,
    repeat: false,
    rate: 0,
  }));
}

interface LayoutMetrics {
  clientHeight: number;
  scrollHeight: number;
  headHeight?: number;
}

function attachLayoutMetrics(container: HTMLElement, metrics: LayoutMetrics) {
  let scrollTop = 0;
  Object.defineProperty(container, "clientHeight", { configurable: true, get: () => metrics.clientHeight });
  Object.defineProperty(container, "scrollHeight", { configurable: true, get: () => metrics.scrollHeight });
  Object.defineProperty(container, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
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
      const top = 100 + (metrics.headHeight ?? 0) + PADDING_TOP + index * ROW_HEIGHT - scrollTop;
      return new DOMRect(0, top, 300, ROW_HEIGHT);
    };
  });
}

function installResizeSpy() {
  const callbacks: Array<() => void> = [];
  vi.stubGlobal(
    "ResizeObserver",
    class MockResizeObserver {
      private readonly cb: () => void;
      constructor(cb: ResizeObserverCallback) {
        this.cb = () => cb([], this as unknown as ResizeObserver);
      }
      observe() {
        callbacks.push(this.cb);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  return {
    fire() {
      for (const cb of callbacks) cb();
    },
  };
}

const attachedNodes = new WeakSet<HTMLElement>();

function Harness({
  rows,
  metrics,
}: {
  readonly rows: readonly LadderRow[];
  readonly metrics: LayoutMetrics;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onScroll = useLadderCenterScroll(ref, rows);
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
      onScroll={onScroll}
    >
      {rows.map((row, index) => (
        <div
          key={row.key}
          className="mw-lr"
          data-side={index < 10 ? "ask" : "bid"}
          data-current={row.current ? "" : undefined}
        />
      ))}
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
  test("낮은 창에서 처음 열리면 현재가 줄을 가운데에 놓고 사용자가 스크롤하면 그 위치를 유지한다", () => {
    const resize = installResizeSpy();
    const metrics: LayoutMetrics = { clientHeight: 140, scrollHeight: 404 };
    const view = render(<Harness key="005930" rows={makeRows(10)} metrics={metrics} />);
    const box = view.getByTestId("ladder-box");

    expect(box.scrollTop).toBe(144);

    box.scrollTop = 30;
    fireEvent.scroll(box);

    view.rerender(<Harness key="005930" rows={makeRows(8)} metrics={metrics} />);
    act(() => resize.fire());
    expect(box.scrollTop).toBe(30);
  });

  test("높은 창으로 열렸다 낮아지면 처음 스크롤이 생길 때 현재가 줄을 가운데에 놓는다", () => {
    const resize = installResizeSpy();
    const metrics: LayoutMetrics = { clientHeight: 460, scrollHeight: 404 };
    const view = render(<Harness key="005930" rows={makeRows(10)} metrics={metrics} />);
    const box = view.getByTestId("ladder-box");

    expect(box.scrollTop).toBe(0);

    metrics.clientHeight = 140;
    act(() => resize.fire());
    expect(box.scrollTop).toBe(144);
  });

  test("종목이 바뀌어 다시 마운트되면 새 종목의 현재가 줄을 가운데에 놓는다", () => {
    installResizeSpy();
    const metrics: LayoutMetrics = { clientHeight: 140, scrollHeight: 404 };
    const view = render(<Harness key="005930" rows={makeRows(10)} metrics={metrics} />);
    const box = view.getByTestId("ladder-box");
    box.scrollTop = 20;
    fireEvent.scroll(box);
    expect(box.scrollTop).toBe(20);

    view.rerender(<Harness key="000660" rows={makeRows(9)} metrics={metrics} />);
    expect(view.getByTestId("ladder-box").scrollTop).toBe(124);
  });

  test("가운데 맞춘 뒤 창이 커져 스크롤이 사라졌다 다시 줄어들면 현재가 줄을 다시 가운데에 놓는다", () => {
    const resize = installResizeSpy();
    const metrics: LayoutMetrics = { clientHeight: 140, scrollHeight: 404 };
    const view = render(<Harness key="005930" rows={makeRows(10)} metrics={metrics} />);
    const box = view.getByTestId("ladder-box");
    expect(box.scrollTop).toBe(144);

    metrics.clientHeight = 460;
    box.scrollTop = 0;
    fireEvent.scroll(box);
    act(() => resize.fire());
    expect(box.scrollTop).toBe(0);

    metrics.clientHeight = 140;
    act(() => resize.fire());
    expect(box.scrollTop).toBe(144);
  });
});
