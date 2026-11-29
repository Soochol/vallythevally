// @vitest-environment happy-dom
import { describe, expect, test, vi } from "vitest";
import { attachChartPageZoomGuard, blockChartPageZoom } from "./wheelZoomGuard";

function wheelEvent(init: WheelEventInit = {}): WheelEvent {
  const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -100, ...init });
  Object.defineProperties(event, {
    ctrlKey: { value: Boolean(init.ctrlKey) },
    metaKey: { value: Boolean(init.metaKey) },
    shiftKey: { value: Boolean(init.shiftKey) },
  });
  return event;
}

describe("blockChartPageZoom", () => {
  test("prevents default when ctrlKey or metaKey is pressed on a cancelable wheel event", () => {
    const ctrl = wheelEvent({ ctrlKey: true });
    expect(blockChartPageZoom(ctrl)).toBe(true);
    expect(ctrl.defaultPrevented).toBe(true);

    const meta = wheelEvent({ metaKey: true, deltaY: 0, deltaX: 120 });
    expect(blockChartPageZoom(meta)).toBe(true);
    expect(meta.defaultPrevented).toBe(true);
  });

  test("ignores plain wheel, shift wheel, and non-cancelable events", () => {
    const plain = wheelEvent();
    expect(blockChartPageZoom(plain)).toBe(false);
    expect(plain.defaultPrevented).toBe(false);

    const shift = wheelEvent({ shiftKey: true });
    expect(blockChartPageZoom(shift)).toBe(false);
    expect(shift.defaultPrevented).toBe(false);

    const nonCancelable = wheelEvent({ ctrlKey: true, cancelable: false });
    expect(blockChartPageZoom(nonCancelable)).toBe(false);
    expect(nonCancelable.defaultPrevented).toBe(false);
  });
});

describe("attachChartPageZoomGuard", () => {
  test("attaches a non-passive wheel listener and removes it on detach", () => {
    const section = document.createElement("section");
    const addSpy = vi.spyOn(section, "addEventListener");
    const removeSpy = vi.spyOn(section, "removeEventListener");

    const detach = attachChartPageZoomGuard(section);
    expect(addSpy).toHaveBeenCalledWith("wheel", expect.any(Function), { passive: false });

    const beforeDetach = wheelEvent({ ctrlKey: true });
    section.dispatchEvent(beforeDetach);
    expect(beforeDetach.defaultPrevented).toBe(true);

    detach();
    expect(removeSpy).toHaveBeenCalledWith("wheel", addSpy.mock.calls[0]?.[1]);

    const afterDetach = wheelEvent({ ctrlKey: true });
    section.dispatchEvent(afterDetach);
    expect(afterDetach.defaultPrevented).toBe(false);
  });

  test("blocks browser zoom on pane separator, legend, and axis controls without blocking plain wheel or inner capture", () => {
    const section = document.createElement("section");
    const chartBox = document.createElement("div");
    const chartCanvas = document.createElement("div");
    const separator = document.createElement("div");
    separator.setAttribute("role", "separator");
    const legendRow = document.createElement("div");
    const axisControl = document.createElement("button");

    chartBox.append(chartCanvas, separator, legendRow);
    section.append(chartBox, axisControl);

    let innerSawDefaultPrevented: boolean | null = null;
    chartCanvas.addEventListener("wheel", (event) => {
      innerSawDefaultPrevented = event.defaultPrevented;
    }, { capture: true, passive: false });

    const detachBox = attachChartPageZoomGuard(chartBox);
    const detachSection = attachChartPageZoomGuard(section);

    try {
      for (const target of [separator, legendRow, axisControl]) {
        const ctrl = wheelEvent({ ctrlKey: true });
        target.dispatchEvent(ctrl);
        expect(ctrl.defaultPrevented).toBe(true);

        const metaZeroY = wheelEvent({ metaKey: true, deltaY: 0, deltaX: 80 });
        target.dispatchEvent(metaZeroY);
        expect(metaZeroY.defaultPrevented).toBe(true);

        const plain = wheelEvent();
        target.dispatchEvent(plain);
        expect(plain.defaultPrevented).toBe(false);
      }

      const canvasCtrl = wheelEvent({ ctrlKey: true });
      chartCanvas.dispatchEvent(canvasCtrl);
      expect(innerSawDefaultPrevented).toBe(false);
      expect(canvasCtrl.defaultPrevented).toBe(true);
    } finally {
      detachBox();
      detachSection();
    }
  });
});
