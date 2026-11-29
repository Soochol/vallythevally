// @vitest-environment happy-dom
import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, test, vi } from "vitest";
import { resetDomAfterEach } from "../../test/domSetup";
import type { DragOutcome, DragSource } from "./orderRules";
import { type OrderDrag, useOrderDrag } from "./useOrderDrag";

resetDomAfterEach();

const SOURCE: DragSource = {
  kind: "chip",
  group: { side: "buy", price: 70_000, quantity: 5, orders: [] },
};

function rect(left: number, top: number, right: number, bottom: number): DOMRect {
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    x: left,
    y: top,
    toJSON: () => ({}),
  };
}

function mountDrag(onDrop: (source: DragSource, outcome: DragOutcome) => void): { drag: OrderDrag; ladder: HTMLDivElement } {
  let api: OrderDrag | null = null;
  let element: HTMLDivElement | null = null;
  function Harness() {
    const ref = useRef<HTMLDivElement>(null);
    api = useOrderDrag(ref, onDrop);
    return (
      <div
        ref={(node) => {
          ref.current = node;
          element = node;
        }}
      />
    );
  }
  render(<Harness />);
  element!.getBoundingClientRect = () => rect(100, 100, 300, 500);
  return { drag: api!, ladder: element! };
}

function startMovedDrag(drag: OrderDrag, pointerId = 1): void {
  act(() => {
    drag.begin(
      { source: SOURCE, origin: null },
      { button: 0, clientX: 150, clientY: 200, pointerId } as React.PointerEvent,
    );
    window.dispatchEvent(new PointerEvent("pointermove", { clientX: 20, clientY: 20, pointerId }));
  });
}

describe("useOrderDrag", () => {
  test("pointercancel이 오면 onDrop을 부르지 않고 끌기를 중단한다", () => {
    const onDrop = vi.fn();
    const { drag } = mountDrag(onDrop);
    startMovedDrag(drag, 7);
    expect(drag.views.get()?.target.kind).toBe("outside");

    act(() => {
      window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 7 }));
      window.dispatchEvent(new PointerEvent("pointerup", { clientX: 20, clientY: 20, pointerId: 7 }));
    });

    expect(drag.views.get()).toBeNull();
    expect(onDrop).not.toHaveBeenCalled();
  });

  test("창이 초점을 잃으면 onDrop을 부르지 않고 끌기를 중단한다", () => {
    const onDrop = vi.fn();
    const { drag } = mountDrag(onDrop);
    startMovedDrag(drag, 3);
    expect(drag.views.get()?.target.kind).toBe("outside");

    act(() => {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new PointerEvent("pointerup", { clientX: 20, clientY: 20, pointerId: 3 }));
    });

    expect(drag.views.get()).toBeNull();
    expect(onDrop).not.toHaveBeenCalled();
  });

  test("문서가 가려지면 onDrop을 부르지 않고 끌기를 중단한다", () => {
    const onDrop = vi.fn();
    const { drag } = mountDrag(onDrop);
    startMovedDrag(drag, 5);
    expect(drag.views.get()?.target.kind).toBe("outside");

    const original = Object.getOwnPropertyDescriptor(document, "visibilityState");
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    try {
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new PointerEvent("pointerup", { clientX: 20, clientY: 20, pointerId: 5 }));
      });
    } finally {
      if (original) Object.defineProperty(document, "visibilityState", original);
      else delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState;
    }

    expect(drag.views.get()).toBeNull();
    expect(onDrop).not.toHaveBeenCalled();
  });

  test("다른 포인터의 move·up·cancel은 무시하고 원래 포인터의 up만 판정한다", () => {
    const onDrop = vi.fn();
    const { drag } = mountDrag(onDrop);
    startMovedDrag(drag, 11);

    act(() => {
      window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 99 }));
      window.dispatchEvent(new PointerEvent("pointerup", { clientX: 20, clientY: 20, pointerId: 99 }));
    });

    expect(drag.views.get()?.target.kind).toBe("outside");
    expect(onDrop).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new PointerEvent("pointerup", { clientX: 20, clientY: 20, pointerId: 11 }));
    });

    expect(drag.views.get()).toBeNull();
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onDrop).toHaveBeenCalledWith(SOURCE, { kind: "cancel" });
  });
});
