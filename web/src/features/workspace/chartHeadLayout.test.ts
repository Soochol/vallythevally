import { describe, expect, test } from "vitest";
import { type ChartHeadLayoutInput, resolveChartHeadLayout } from "./chartHeadLayout";

const base = (over: Partial<ChartHeadLayoutInput> = {}): ChartHeadLayoutInput => ({
  width: 640,
  variant: "dock",
  pastView: false,
  hasSimilar: false,
  hasReplaySlot: false,
  ...over,
});

describe("resolveChartHeadLayout", () => {
  test("폭을 아직 측정하지 못한 null 상태에서는 펼친 봉 주기와 인라인 도구를 쓴다", () => {
    expect(resolveChartHeadLayout(base({ width: null }))).toEqual({ period: "expanded", tools: "inline" });
    expect(resolveChartHeadLayout(base({ width: null, variant: "window", pastView: true, hasSimilar: true, hasReplaySlot: true }))).toEqual({
      period: "expanded",
      tools: "inline",
    });
  });

  test("일반 보기에서 W2(360)와 W3(480) 경계에 따라 도구와 봉 주기를 접는다", () => {
    expect(resolveChartHeadLayout(base({ width: 300 }))).toEqual({ period: "compact", tools: "more-all" });
    expect(resolveChartHeadLayout(base({ width: 359, hasSimilar: true }))).toEqual({ period: "compact", tools: "more-all" });
    expect(resolveChartHeadLayout(base({ width: 359, hasReplaySlot: true }))).toEqual({ period: "compact", tools: "more-all" });
    expect(resolveChartHeadLayout(base({ width: 359 }))).toEqual({ period: "compact", tools: "more-all" });
    expect(resolveChartHeadLayout(base({ width: 360 }))).toEqual({ period: "compact", tools: "inline" });
    expect(resolveChartHeadLayout(base({ width: 479 }))).toEqual({ period: "compact", tools: "inline" });
    expect(resolveChartHeadLayout(base({ width: 480 }))).toEqual({ period: "expanded", tools: "inline" });
    expect(resolveChartHeadLayout(base({ width: 640, variant: "window", hasSimilar: true, hasReplaySlot: true }))).toEqual({
      period: "expanded",
      tools: "inline",
    });
  });

  test("과거 보기에서 W2 미만은 날짜 칩만 인라인으로 남기고 나머지를 접으며 호가 복기 칸이 있으면 그 폭만큼 더 넓게 접는다", () => {
    expect(resolveChartHeadLayout(base({ width: 300, pastView: true }))).toEqual({ period: "compact", tools: "more-keep-jump" });
    expect(resolveChartHeadLayout(base({ width: 359, variant: "window", pastView: true }))).toEqual({ period: "compact", tools: "more-keep-jump" });
    expect(resolveChartHeadLayout(base({ width: 360, pastView: true }))).toEqual({ period: "compact", tools: "inline" });
    expect(resolveChartHeadLayout(base({ width: 360, variant: "window", pastView: true, hasReplaySlot: true }))).toEqual({ period: "compact", tools: "more-keep-jump" });
    expect(resolveChartHeadLayout(base({ width: 387, variant: "window", pastView: true, hasReplaySlot: true }))).toEqual({ period: "compact", tools: "more-keep-jump" });
    expect(resolveChartHeadLayout(base({ width: 388, variant: "window", pastView: true, hasReplaySlot: true }))).toEqual({ period: "compact", tools: "inline" });
  });

  test("유사 차트 도구(구간 선택 단추 하나)가 붙으면 480px 일반 보기에서도 봉 주기를 먼저 접어 넘침을 막는다", () => {
    expect(resolveChartHeadLayout(base({ width: 480, variant: "window", hasSimilar: true }))).toEqual({
      period: "compact",
      tools: "inline",
    });
    expect(resolveChartHeadLayout(base({ width: 577, variant: "window", hasSimilar: true }))).toEqual({
      period: "compact",
      tools: "inline",
    });
    expect(resolveChartHeadLayout(base({ width: 578, variant: "window", hasSimilar: true }))).toEqual({
      period: "expanded",
      tools: "inline",
    });
    expect(resolveChartHeadLayout(base({ width: 537, variant: "dock", hasSimilar: true }))).toEqual({
      period: "compact",
      tools: "inline",
    });
    expect(resolveChartHeadLayout(base({ width: 538, variant: "dock", hasSimilar: true }))).toEqual({
      period: "expanded",
      tools: "inline",
    });
    expect(resolveChartHeadLayout(base({ width: 565, variant: "dock", hasSimilar: true, hasReplaySlot: true }))).toEqual({
      period: "compact",
      tools: "inline",
    });
    expect(resolveChartHeadLayout(base({ width: 566, variant: "dock", hasSimilar: true, hasReplaySlot: true }))).toEqual({
      period: "expanded",
      tools: "inline",
    });
  });

  test("과거 보기에서는 창 종류와 유사 차트·호가 복기 자리 유무에 따라 봉 주기를 더 넓은 폭까지 접는다", () => {
    expect(resolveChartHeadLayout(base({ width: 651, variant: "dock", pastView: true }))).toEqual({ period: "compact", tools: "inline" });
    expect(resolveChartHeadLayout(base({ width: 652, variant: "dock", pastView: true }))).toEqual({ period: "expanded", tools: "inline" });
    expect(resolveChartHeadLayout(base({ width: 691, variant: "window", pastView: true }))).toEqual({ period: "compact", tools: "inline" });
    expect(resolveChartHeadLayout(base({ width: 692, variant: "window", pastView: true }))).toEqual({ period: "expanded", tools: "inline" });
    expect(resolveChartHeadLayout(base({ width: 679, variant: "dock", pastView: true, hasReplaySlot: true }))).toEqual({ period: "compact", tools: "inline" });
    expect(resolveChartHeadLayout(base({ width: 680, variant: "dock", pastView: true, hasReplaySlot: true }))).toEqual({ period: "expanded", tools: "inline" });
    expect(resolveChartHeadLayout(base({ width: 731, variant: "dock", pastView: true, hasSimilar: true }))).toEqual({ period: "compact", tools: "inline" });
    expect(resolveChartHeadLayout(base({ width: 732, variant: "dock", pastView: true, hasSimilar: true }))).toEqual({ period: "expanded", tools: "inline" });
    expect(resolveChartHeadLayout(base({ width: 799, variant: "window", pastView: true, hasSimilar: true, hasReplaySlot: true }))).toEqual({
      period: "compact",
      tools: "inline",
    });
    expect(resolveChartHeadLayout(base({ width: 800, variant: "window", pastView: true, hasSimilar: true, hasReplaySlot: true }))).toEqual({
      period: "expanded",
      tools: "inline",
    });
  });

  test("매칭일 칩이 떠 있으면 좁은 폭에서도 칩을 인라인으로 남기고 봉 주기를 넉넉히 접는다", () => {
    expect(resolveChartHeadLayout(base({ width: 300, matchedDay: true }))).toEqual({ period: "compact", tools: "more-keep-jump" });
    expect(resolveChartHeadLayout(base({ width: 359, variant: "window", matchedDay: true }))).toEqual({ period: "compact", tools: "more-keep-jump" });
    expect(resolveChartHeadLayout(base({ width: 360, matchedDay: true }))).toEqual({ period: "compact", tools: "inline" });
    expect(resolveChartHeadLayout(base({ width: 651, variant: "dock", matchedDay: true }))).toEqual({ period: "compact", tools: "inline" });
    expect(resolveChartHeadLayout(base({ width: 652, variant: "dock", matchedDay: true }))).toEqual({ period: "expanded", tools: "inline" });
  });
});
