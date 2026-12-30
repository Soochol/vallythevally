import { describe, expect, test } from "vitest";
import { cornerBar, type EdgeGrip, layBars, meetingPoint } from "./edgeBars";

const TOGETHER: EdgeGrip = { axis: "x", side: "end", shared: true, edge: 400, middle: 404, at: 300, start: 0, length: 600 };

describe("경계의 두 줄", () => {
  test("함께 바뀔 때는 틈 양옆 창 안에 하나씩 선다", () => {
    expect(layBars(TOGETHER)).toEqual({ across: 399, along: 300, length: 112, apart: 10 });
    expect(layBars({ ...TOGETHER, side: "start", edge: 408 })).toEqual({ across: 409, along: 300, length: 112, apart: -10 });
  });

  test("그 창만 바뀔 때는 두 줄이 그 창 안에서 겹친다", () => {
    expect(layBars({ ...TOGETHER, shared: false })).toEqual({ across: 399, along: 300, length: 112, apart: 0 });
  });

  test("경계 끝에서는 창 밖으로 나가지 않는다", () => {
    expect(layBars({ ...TOGETHER, at: 0 }).along).toBe(60);
    expect(layBars({ ...TOGETHER, at: 600 }).along).toBe(540);
    expect(layBars({ ...TOGETHER, length: 40 })).toMatchObject({ along: 20, length: 32 });
  });
});

describe("만나는 모서리의 줄", () => {
  const LEFT = { x: 0, y: 0, w: 400, h: 600 };
  const TOP = { x: 408, y: 0, w: 400, h: 296 };
  const BOTTOM = { x: 408, y: 304, w: 400, h: 296 };
  const meeting = meetingPoint([{ rect: LEFT, handle: "e" }, { rect: TOP, handle: "sw" }, { rect: BOTTOM, handle: "nw" }]);

  test("모서리가 닿는 창에는 안쪽으로 꺾인 줄이 선다", () => {
    expect(cornerBar(TOP, "sw", meeting)).toEqual({ path: "M465 295H416Q409 295 409 288V239", middle: { x: 409, y: 295 } });
    expect(cornerBar(BOTTOM, "nw", meeting)).toEqual({ path: "M465 305H416Q409 305 409 312V361", middle: { x: 409, y: 305 } });
  });

  test("옆으로 지나가는 창에는 만나는 높이에 곧은 줄이 선다", () => {
    expect(meeting.y).toBe(300);
    expect(cornerBar(LEFT, "e", meeting)).toEqual({ path: "M399 244V356", middle: { x: 399, y: 300 } });
  });

  test("창 끝에 가까운 곧은 줄은 창 밖으로 나가지 않는다", () => {
    expect(cornerBar(LEFT, "e", { x: 404, y: 0 }).path).toBe("M399 4V116");
  });
});
