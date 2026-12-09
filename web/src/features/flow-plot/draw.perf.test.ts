import { expect, test } from "vitest";
import { drawFlowPlot } from "./draw";
import { flowGeometry } from "./geometry";
import { recordingCanvas } from "./recordingCanvas";
import { frameFromRows, STRENGTH_SPEC } from "./sampleFrames";

const PALETTE = { text: "a", textMuted: "b", lineSubtle: "c", lineStrong: "d", up: "e", down: "f", upSoft: "g", downSoft: "h", surface: "i", raised: "j", labelFont: "11px x", tagFont: "11px x" };
const BUDGET_MS = 1;
const RUNS = 200;

test("하루 391점 한 번 그리기의 명령 발행 시간이 예산 안이다", () => {
  const frame = frameFromRows(Array.from({ length: 391 }, (_, index) => ({ minute: 540 + index, main: 100 + Math.sin(index / 20) * 20, aux: 100 + Math.cos(index / 15) * 30, up: 50 + (index % 7) * 10, down: 40 + (index % 5) * 12 })));
  const geometry = flowGeometry(480, 140);
  const input = { frame, count: frame.minutes.length, spec: STRENGTH_SPEC, geometry, palette: PALETTE, cursorIndex: 200 };
  for (let warm = 0; warm < 20; warm += 1) drawFlowPlot(recordingCanvas().context, input);
  const samples: number[] = [];
  for (let run = 0; run < RUNS; run += 1) {
    const { context } = recordingCanvas();
    const start = performance.now();
    drawFlowPlot(context, input);
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)]!;
  console.info(`flow-plot draw 391점 중앙값 ${median.toFixed(3)}ms 최대 ${samples[samples.length - 1]!.toFixed(3)}ms`);
  expect(median).toBeLessThan(BUDGET_MS);
});
