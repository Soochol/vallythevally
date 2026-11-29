// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { computeKeyboardInset, installKeyboardInset, isKeyboardInput } from "./keyboardInset";

class FakeVisualViewport extends EventTarget {
  height: number;
  offsetTop: number;
  constructor(height: number, offsetTop = 0) {
    super();
    this.height = height;
    this.offsetTop = offsetTop;
  }
}

describe("keyboardInset", () => {
  const originalVisualViewport = window.visualViewport;
  const originalInnerHeight = window.innerHeight;

  afterEach(() => {
    Object.defineProperty(window, "visualViewport", { value: originalVisualViewport, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: originalInnerHeight, configurable: true });
    document.documentElement.style.removeProperty("--kb-inset");
    delete document.documentElement.dataset.kbOpen;
    document.body.innerHTML = "";
  });

  it("visualViewport 높이와 offsetTop으로 키보드 높이를 계산한다", () => {
    expect(computeKeyboardInset(844, { height: 553, offsetTop: 0 })).toBe(291);
    expect(computeKeyboardInset(844, { height: 553, offsetTop: 40 })).toBe(251);
    expect(computeKeyboardInset(844, { height: 844, offsetTop: 0 })).toBe(0);
    expect(computeKeyboardInset(844, { height: 900, offsetTop: 0 })).toBe(0);
  });

  it("텍스트 입력 요소만 키보드 대상으로 판별한다", () => {
    const text = document.createElement("input");
    text.type = "text";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    const area = document.createElement("textarea");
    const btn = document.createElement("button");
    expect(isKeyboardInput(text)).toBe(true);
    expect(isKeyboardInput(area)).toBe(true);
    expect(isKeyboardInput(checkbox)).toBe(false);
    expect(isKeyboardInput(btn)).toBe(false);
  });

  it("입력 초점 동안만 visualViewport를 구독하고 초점이 빠지면 0px로 되돌린다", () => {
    const viewport = new FakeVisualViewport(844, 0);
    Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });
    Object.defineProperty(window, "visualViewport", { value: viewport, configurable: true });

    const input = document.createElement("input");
    document.body.appendChild(input);

    const dispose = installKeyboardInset();

    viewport.height = 553;
    viewport.dispatchEvent(new Event("resize"));
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("");

    input.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("291px");
    expect("kbOpen" in document.documentElement.dataset).toBe(true);

    viewport.height = 500;
    viewport.dispatchEvent(new Event("scroll"));
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("344px");

    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("0px");
    expect("kbOpen" in document.documentElement.dataset).toBe(false);

    viewport.height = 400;
    viewport.dispatchEvent(new Event("resize"));
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("0px");

    dispose();
  });

  it("visualViewport가 없으면 아무것도 하지 않는다", () => {
    Object.defineProperty(window, "visualViewport", { value: undefined, configurable: true });
    const dispose = installKeyboardInset();
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(document.documentElement.style.getPropertyValue("--kb-inset")).toBe("");
    dispose();
  });
});
