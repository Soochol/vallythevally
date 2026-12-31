import { expect, test } from "vitest";
import { nearestStrand, overlayPlot, plotY, type Strand, strandLabels } from "./overlayModel";

const strand = (code: string, rate: number, shownInFilter = true): Strand => ({ code, shownInFilter, points: [{ x: 0, rate: 0 }, { x: 1, rate }] });

test("이름표는 등락률 순서대로 겹치지 않고 그림 안에 든다", () => {
  const strands = Array.from({ length: 12 }, (_, at) => strand(String(100_000 + at), 1 + at * 0.01));
  const plot = overlayPlot(strands, 400, 330);
  const { labels, height } = strandLabels(strands, plot, 1);
  expect(labels).toHaveLength(12);
  expect(labels[0]!.code).toBe("100011");
  labels.slice(1).forEach((label, at) => expect(label.top - labels[at]!.top).toBeGreaterThanOrEqual(height - 0.001));
  expect(labels[0]!.top).toBeGreaterThanOrEqual(0);
  expect(labels.at(-1)!.top + height).toBeLessThanOrEqual(330);
});

test("자리가 모자라면 크게 움직인 종목의 이름표만 남긴다", () => {
  const strands = [strand("작음", 0.1), strand("큼", 9), strand("내림", -7)];
  const { labels } = strandLabels(strands, overlayPlot(strands, 400, 42), 1);
  expect(labels.map(({ code }) => code)).toEqual(["큼", "내림"]);
});

test("묶음을 고르면 그 묶음만 이름표와 눈금에 든다", () => {
  const strands = [strand("안", 2), strand("밖", 25, false)];
  const plot = overlayPlot(strands, 400, 300);
  expect(plot.high).toBe(2);
  expect(strandLabels(strands, plot, 1).labels.map(({ code }) => code)).toEqual(["안"]);
  expect(nearestStrand(strands, plot, 1, plotY(plot, 2))).toBe("안");
  expect(nearestStrand(strands, plot, 1, plotY(plot, -1))).toBeNull();
});
