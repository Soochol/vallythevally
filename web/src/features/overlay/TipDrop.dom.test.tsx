// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { TipDrop } from "./TipDrop";
import { pointRect } from "./tipPlace";

resetDomAfterEach();

beforeEach(() => {
  installDomShims();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const tipAt = (x: number, text: string) => <TipDrop anchor={() => pointRect(x, 100)} role="tooltip" contentKey={text}>{text}</TipDrop>;

test("옆 대상으로 옮기면 같은 풍선이 내용만 바꿔 옮겨 간다", () => {
  const { rerender, unmount } = render(tipAt(100, "첫 번째"));
  const panel = screen.getByRole("tooltip");
  const before = panel.style.left;
  rerender(tipAt(300, "두 번째"));
  expect(screen.getByRole("tooltip")).toBe(panel);
  expect(panel.textContent).toBe("두 번째");
  expect(panel.style.left).not.toBe(before);
  unmount();
});

test("닫힌 직후 다른 곳에서 뜬 풍선은 앞 자리에서 이어 오고, 시간이 지나면 새로 부푼다", () => {
  vi.advanceTimersByTime(1000);
  const first = render(tipAt(100, "첫 번째"));
  expect(screen.getByRole("tooltip").hasAttribute("data-moved")).toBe(false);
  first.unmount();
  const second = render(tipAt(300, "두 번째"));
  expect(screen.getByRole("tooltip").hasAttribute("data-moved")).toBe(true);
  second.unmount();
  vi.advanceTimersByTime(1000);
  render(tipAt(500, "세 번째"));
  expect(screen.getByRole("tooltip").hasAttribute("data-moved")).toBe(false);
});
