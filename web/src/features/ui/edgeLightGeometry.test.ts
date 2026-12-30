import { describe, expect, it } from "vitest";
import { edgeLightStrength, pinnedEdgePosition } from "./edgeLightGeometry";

const size = { width: 400, height: 300 };

describe("edgeLightStrength", () => {
  it("변을 잡을 수 있는 자리에서만 켜지고 그 안쪽에서는 꺼진다", () => {
    for (const x of [200, 350, 390, 396]) expect(edgeLightStrength({ x, y: 150 }, size, "edges")).toBe(0);
    for (const x of [397, 400, 403]) expect(edgeLightStrength({ x, y: 150 }, size, "edges")).toBeGreaterThan(0);
  });

  it("네 모서리에서 가장 밝다", () => {
    for (const x of [2, 398]) for (const y of [2, 298]) expect(edgeLightStrength({ x, y }, size, "edges")).toBe(1);
  });

  it("가리켜도 켜지 않는 창은 변과 모서리 모두 꺼진다", () => {
    expect(edgeLightStrength({ x: 399, y: 150 }, size, "none")).toBe(0);
    expect(edgeLightStrength({ x: 398, y: 298 }, size, "none")).toBe(0);
  });

  it("모서리로만 크기를 바꾸는 창은 변 가운데에서 켜지지 않는다", () => {
    expect(edgeLightStrength({ x: 399, y: 150 }, size, "corners")).toBe(0);
    expect(edgeLightStrength({ x: 398, y: 298 }, size, "corners")).toBe(1);
  });
});

describe("pinnedEdgePosition", () => {
  it("끄는 손잡이 쪽에 빛을 고정하고 나머지 축은 마우스 자리에 둔다", () => {
    expect(pinnedEdgePosition("se")).toEqual({ x: "100%", y: "100%" });
    expect(pinnedEdgePosition("nw")).toEqual({ x: "0%", y: "0%" });
    expect(pinnedEdgePosition("e")).toEqual({ x: "100%", y: undefined });
    expect(pinnedEdgePosition(null)).toEqual({});
  });
});
