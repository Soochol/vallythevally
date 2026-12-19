import type { ISeriesApi, ISeriesPrimitive, SeriesType, Time } from "lightweight-charts";
import { describe, expect, it, vi } from "vitest";
import type { ChartHost } from "../../chart/extensions";
import { sceneWithDraft, type SimilarBandScene } from "./similarBands";
import { drawSimilarBands, SimilarBandSource, similarBandsExtension, type BandGeometry, type BandPalette } from "./similarBandsPrimitive";

const PALETTE: BandPalette = {
  caseLine: "case-line",
  caseFill: "case-fill",
  accent: "accent",
  accentFill: "accent-fill",
  accentInk: "accent-ink",
  danger: "danger",
  dangerFill: "danger-fill",
  surface: "surface",
  boundaryLine: "boundary",
  radius: 2,
};

const GEOMETRY: BandGeometry = {
  width: 400,
  height: 200,
  barSpacing: 10,
  logicalToX: (index) => index * 10 + 5,
};

interface Call {
  readonly name: string;
  readonly args: readonly unknown[];
  readonly fillStyle: unknown;
  readonly strokeStyle: unknown;
  readonly dashed: boolean;
}

function recordingContext() {
  const calls: Call[] = [];
  const state: { fillStyle: unknown; strokeStyle: unknown; dash: readonly number[]; globalAlpha: number; stack: unknown[] } = {
    fillStyle: "",
    strokeStyle: "",
    dash: [],
    globalAlpha: 1,
    stack: [],
  };
  const record = (name: string) => (...args: unknown[]) => {
    calls.push({ name, args, fillStyle: state.fillStyle, strokeStyle: state.strokeStyle, dashed: state.dash.length > 0 });
  };
  const ctx = {
    save: () => state.stack.push({ dash: state.dash, fillStyle: state.fillStyle, strokeStyle: state.strokeStyle }),
    restore: () => {
      const prev = state.stack.pop() as { dash: readonly number[]; fillStyle: unknown; strokeStyle: unknown };
      state.dash = prev.dash;
      state.fillStyle = prev.fillStyle;
      state.strokeStyle = prev.strokeStyle;
    },
    setLineDash: (dash: number[]) => {
      state.dash = dash;
    },
    beginPath: record("beginPath"),
    roundRect: record("roundRect"),
    fill: record("fill"),
    stroke: record("stroke"),
    fillRect: record("fillRect"),
    moveTo: record("moveTo"),
    lineTo: record("lineTo"),
    set fillStyle(value: unknown) {
      state.fillStyle = value;
    },
    set strokeStyle(value: unknown) {
      state.strokeStyle = value;
    },
    set globalAlpha(value: number) {
      state.globalAlpha = value;
    },
    lineWidth: 1,
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

const callsNamed = (calls: readonly Call[], name: string) => calls.filter((c) => c.name === name);

describe("drawSimilarBands", () => {
  it("draws nothing for an empty scene", () => {
    const { ctx, calls } = recordingContext();
    drawSimilarBands(ctx, { caseRange: null, afterEndIdx: null, selection: null }, GEOMETRY, PALETTE);
    expect(calls).toEqual([]);
  });

  it("draws a dashed case band, an after-flow shade with its boundary line, and no label", () => {
    const { ctx, calls } = recordingContext();
    const scene: SimilarBandScene = { caseRange: { startIdx: 2, endIdx: 4 }, afterEndIdx: 9, selection: null };
    drawSimilarBands(ctx, scene, GEOMETRY, PALETTE);

    expect(callsNamed(calls, "fillRect")).toHaveLength(1);
    expect(callsNamed(calls, "fillRect")[0]!.args).toEqual([49.5, 4, 50, 192]);
    expect(callsNamed(calls, "fillRect")[0]!.fillStyle).toBe("surface");
    expect(callsNamed(calls, "moveTo")[0]!.args).toEqual([49.5, 4]);

    const outlines = callsNamed(calls, "stroke").filter((c) => c.strokeStyle === "case-line");
    expect(outlines).toHaveLength(1);
    expect(outlines[0]!.dashed).toBe(true);
    expect(callsNamed(calls, "fill").some((c) => c.fillStyle === "case-fill")).toBe(true);
    expect(calls.map((c) => c.name)).not.toContain("fillText");
  });

  it("draws the reference selection with handles and the draft without them", () => {
    const committed = recordingContext();
    drawSimilarBands(
      committed.ctx,
      { caseRange: null, afterEndIdx: null, selection: { range: { startIdx: 10, endIdx: 14 }, clamped: null, draft: false } },
      GEOMETRY,
      PALETTE,
    );
    expect(callsNamed(committed.calls, "roundRect")).toHaveLength(4);
    expect(callsNamed(committed.calls, "stroke").some((c) => c.strokeStyle === "accent")).toBe(true);

    const draft = recordingContext();
    drawSimilarBands(draft.ctx, sceneWithDraft({ startIdx: 10, endIdx: 14 }, null), GEOMETRY, PALETTE);
    expect(callsNamed(draft.calls, "roundRect")).toHaveLength(2);
  });

  it("switches to the danger colors while clamped", () => {
    const { ctx, calls } = recordingContext();
    drawSimilarBands(ctx, sceneWithDraft({ startIdx: 10, endIdx: 11 }, "min"), GEOMETRY, PALETTE);
    expect(callsNamed(calls, "stroke").every((c) => c.strokeStyle === "danger")).toBe(true);
    expect(callsNamed(calls, "fill").every((c) => c.fillStyle === "danger-fill")).toBe(true);
  });
});

describe("similarBandsExtension", () => {
  function fakeHost() {
    const attached: { series: string; primitive: ISeriesPrimitive<Time>; requestUpdate: ReturnType<typeof vi.fn> }[] = [];
    const detached: ISeriesPrimitive<Time>[] = [];
    const makeSeries = (name: string) =>
      ({
        attachPrimitive: (primitive: ISeriesPrimitive<Time>) => {
          const requestUpdate = vi.fn();
          primitive.attached?.({ requestUpdate } as never);
          attached.push({ series: name, primitive, requestUpdate });
        },
        detachPrimitive: (primitive: ISeriesPrimitive<Time>) => {
          primitive.detached?.();
          detached.push(primitive);
        },
      }) as unknown as ISeriesApi<SeriesType, Time>;
    let current = makeSeries("first");
    const host = {
      el: {},
      chart: { timeScale: () => ({}) },
      series: () => current,
    } as unknown as ChartHost;
    return {
      host,
      attached,
      detached,
      replaceSeries: () => {
        current = makeSeries("second");
      },
    };
  }

  it("redraws on each scene change, follows the main series on reattach, and detaches on dispose", () => {
    const { host, attached, detached, replaceSeries } = fakeHost();
    const source = new SimilarBandSource();
    const extension = similarBandsExtension(source)(host);
    expect(attached).toHaveLength(1);
    const first = attached[0]!;
    first.requestUpdate.mockClear();

    source.setResolved(sceneWithDraft({ startIdx: 1, endIdx: 3 }, null));
    expect(first.requestUpdate).toHaveBeenCalledTimes(1);

    replaceSeries();
    extension.reattach();
    expect(attached.map((a) => a.series)).toEqual(["first", "second"]);

    const second = attached[1]!;
    second.requestUpdate.mockClear();
    source.setResolved(sceneWithDraft({ startIdx: 2, endIdx: 4 }, null));
    expect(second.requestUpdate).toHaveBeenCalledTimes(1);

    extension.dispose();
    expect(detached).toHaveLength(1);
    source.setResolved(sceneWithDraft({ startIdx: 3, endIdx: 5 }, null));
    expect(second.requestUpdate).toHaveBeenCalledTimes(1);
  });

  it("shows the draft over the resolved scene and only notifies for what is visible", () => {
    const source = new SimilarBandSource();
    const listener = vi.fn();
    source.subscribe(listener);
    const resolved = sceneWithDraft({ startIdx: 1, endIdx: 3 }, null);
    const draft = sceneWithDraft({ startIdx: 2, endIdx: 4 }, null);

    source.setDraft(draft);
    expect(source.get()).toBe(draft);
    expect(listener).toHaveBeenCalledTimes(1);

    source.setResolved(resolved);
    expect(source.get()).toBe(draft);
    expect(listener).toHaveBeenCalledTimes(1);

    source.setDraft(null);
    expect(source.get()).toBe(resolved);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
