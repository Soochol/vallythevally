import { describe, expect, test } from "vitest";
import { edgeZoneAt, singleSide } from "./grabZone";

const RECT = { x: 100, y: 50, w: 200, h: 120 };

describe("경계에서 잡는 자리", () => {
  test("틈을 잡으면 함께, 창 안쪽 가장자리를 잡으면 그 창만이다", () => {
    expect(edgeZoneAt(RECT, "e", { x: 304, y: 80 }, null)).toBe("shared");
    expect(edgeZoneAt(RECT, "e", { x: 295, y: 80 }, null)).toBe("window");
    expect(edgeZoneAt(RECT, "w", { x: 96, y: 80 }, null)).toBe("shared");
    expect(edgeZoneAt(RECT, "w", { x: 105, y: 80 }, null)).toBe("window");
    expect(edgeZoneAt(RECT, "n", { x: 150, y: 47 }, null)).toBe("shared");
    expect(edgeZoneAt(RECT, "s", { x: 150, y: 165 }, null)).toBe("window");
  });

  test("한 번 들어간 자리는 조금 벗어나도 바뀌지 않는다", () => {
    expect(edgeZoneAt(RECT, "e", { x: 298, y: 80 }, "shared")).toBe("shared");
    expect(edgeZoneAt(RECT, "e", { x: 296, y: 80 }, "shared")).toBe("window");
    expect(edgeZoneAt(RECT, "e", { x: 300, y: 80 }, "window")).toBe("window");
    expect(edgeZoneAt(RECT, "e", { x: 301, y: 80 }, "window")).toBe("shared");
  });

  test("두 축을 함께 바꾸는 모서리는 늘 함께다", () => {
    expect(singleSide("se")).toBeNull();
    expect(edgeZoneAt(RECT, "se", { x: 290, y: 160 }, null)).toBe("shared");
  });
});
