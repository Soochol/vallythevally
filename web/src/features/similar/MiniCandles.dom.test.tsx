// @vitest-environment happy-dom
import { render } from "@testing-library/react";
import { expect, test } from "vitest";
import type { PatternBar } from "../../api/generated/PatternBar";
import { resetDomAfterEach } from "../../test/domSetup";
import { MiniCandles } from "./MiniCandles";

resetDomAfterEach();

const bar = (index: number): PatternBar => ({
  date: `2026-11-0${index + 1}` as PatternBar["date"],
  open: 100 + index,
  high: 104 + index,
  low: 98 + index,
  close: 102 + index,
  volume: 1000,
  ma5: null,
  ma20: null,
  ma60: null,
  atr20: 2,
  vma20: null,
});

test("핵심 구간 띠는 단색 hover 면 하나이고 점선 경계와 주황 면이 없다", () => {
  const { container } = render(<MiniCandles bars={[bar(0), bar(1), bar(2), bar(3), bar(4)]} coreStartIndex={2} width={100} height={40} />);
  const band = container.querySelector("svg > rect")!;
  expect(band.getAttribute("fill")).toBe("var(--hover)");
  expect(Number(band.getAttribute("x"))).toBeCloseTo(4 + 2 * (92 / 5), 5);
  expect(container.querySelectorAll("[stroke-dasharray]")).toHaveLength(0);
  expect(container.innerHTML).not.toMatch(/--case|--accent-soft/);
});
