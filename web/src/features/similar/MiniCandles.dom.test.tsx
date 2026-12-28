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

test("앞선 봉은 옅게, 고른 봉은 짙게 그리고 배경 면과 점선이 없다", () => {
  const { container } = render(<MiniCandles bars={[bar(0), bar(1), bar(2), bar(3), bar(4)]} coreStartIndex={2} width={100} height={40} />);
  const opacities = [...container.querySelectorAll("svg > g")].map((candle) => candle.getAttribute("opacity"));
  expect(opacities).toEqual(["0.32", "0.32", "1", "1", "1"]);
  expect(container.querySelectorAll("svg > rect")).toHaveLength(0);
  expect(container.querySelectorAll("[stroke-dasharray]")).toHaveLength(0);
  expect(container.innerHTML).not.toMatch(/--case|--accent-soft/);
});
