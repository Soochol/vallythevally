import { describe, expect, it } from "vitest";
import {
  CHAT_WINDOW_DEFAULT_HEIGHT,
  CHAT_WINDOW_DEFAULT_WIDTH,
  CHAT_WINDOW_MIN_HEIGHT,
  CHAT_WINDOW_MIN_WIDTH,
} from "../../stores/commPanel";
import {
  type ChatBounds,
  clampChatWindowRect,
  defaultChatWindowRect,
  moveChatWindowRect,
  resizeChatWindowRect,
} from "./chatWindowGeometry";

const WIDE_BOUNDS: ChatBounds = { left: 8, top: 8, right: 1360, bottom: 820 };

describe("chatWindowGeometry", () => {
  it("anchors default rect to top-right inside bounds", () => {
    const rect = defaultChatWindowRect(WIDE_BOUNDS);
    expect(rect).toEqual({
      x: 1360 - CHAT_WINDOW_DEFAULT_WIDTH,
      y: 8,
      width: CHAT_WINDOW_DEFAULT_WIDTH,
      height: CHAT_WINDOW_DEFAULT_HEIGHT,
    });
  });

  it("shrinks default rect cleanly when bounds are smaller than min size", () => {
    const tiny: ChatBounds = { left: 8, top: 8, right: 208, bottom: 258 };
    expect(defaultChatWindowRect(tiny)).toEqual({
      x: 8,
      y: 8,
      width: 200,
      height: 250,
    });
  });

  it("clamps oversized, undersized, and out-of-bounds rects inside bounds", () => {
    expect(
      clampChatWindowRect({ x: -120, y: -40, width: 2000, height: 1500 }, WIDE_BOUNDS),
    ).toEqual({
      x: 8,
      y: 8,
      width: 1352,
      height: 812,
    });

    expect(
      clampChatWindowRect({ x: 1300, y: 780, width: 120, height: 100 }, WIDE_BOUNDS),
    ).toEqual({
      x: 1360 - CHAT_WINDOW_MIN_WIDTH,
      y: 820 - CHAT_WINDOW_MIN_HEIGHT,
      width: CHAT_WINDOW_MIN_WIDTH,
      height: CHAT_WINDOW_MIN_HEIGHT,
    });
  });

  it("pulls floating rect left when bounds shrink due to an open side sheet", () => {
    const placed = { x: 1000, y: 40, width: 320, height: 440 };
    const withSheet: ChatBounds = { left: 8, top: 8, right: 640, bottom: 820 };
    const clamped = clampChatWindowRect(placed, withSheet);
    expect(clamped).toEqual({ x: 320, y: 40, width: 320, height: 440 });
    expect(clamped.x + clamped.width).toBeLessThanOrEqual(withSheet.right);
  });

  it("moves rect within bounds without crossing any edge", () => {
    const start = { x: 500, y: 120, width: 320, height: 440 };
    expect(moveChatWindowRect(start, -100, 50, WIDE_BOUNDS)).toEqual({
      x: 400,
      y: 170,
      width: 320,
      height: 440,
    });
    expect(moveChatWindowRect(start, -9999, -9999, WIDE_BOUNDS)).toEqual({
      x: 8,
      y: 8,
      width: 320,
      height: 440,
    });
    expect(moveChatWindowRect(start, 9999, 9999, WIDE_BOUNDS)).toEqual({
      x: 1360 - 320,
      y: 820 - 440,
      width: 320,
      height: 440,
    });
  });

  it("resizes from all four corners while anchoring the opposite corner", () => {
    const start = { x: 400, y: 200, width: 360, height: 400 };
    const startRight = start.x + start.width;
    const startBottom = start.y + start.height;

    const se = resizeChatWindowRect(start, "se", 80, 60, WIDE_BOUNDS);
    expect(se).toEqual({ x: 400, y: 200, width: 440, height: 460 });

    const nw = resizeChatWindowRect(start, "nw", -50, -40, WIDE_BOUNDS);
    expect(nw).toEqual({ x: 350, y: 160, width: 410, height: 440 });
    expect(nw.x + nw.width).toBe(startRight);
    expect(nw.y + nw.height).toBe(startBottom);

    const ne = resizeChatWindowRect(start, "ne", 40, -30, WIDE_BOUNDS);
    expect(ne).toEqual({ x: 400, y: 170, width: 400, height: 430 });
    expect(ne.y + ne.height).toBe(startBottom);

    const sw = resizeChatWindowRect(start, "sw", -60, 50, WIDE_BOUNDS);
    expect(sw).toEqual({ x: 340, y: 200, width: 420, height: 450 });
    expect(sw.x + sw.width).toBe(startRight);
  });

  it("enforces min size and stays strictly inside bounds during corner resizes", () => {
    const start = { x: 400, y: 200, width: 360, height: 400 };

    const shrunkNw = resizeChatWindowRect(start, "nw", 500, 500, WIDE_BOUNDS);
    expect(shrunkNw).toEqual({
      x: 760 - CHAT_WINDOW_MIN_WIDTH,
      y: 600 - CHAT_WINDOW_MIN_HEIGHT,
      width: CHAT_WINDOW_MIN_WIDTH,
      height: CHAT_WINDOW_MIN_HEIGHT,
    });

    const shrunkSe = resizeChatWindowRect(start, "se", -500, -500, WIDE_BOUNDS);
    expect(shrunkSe).toEqual({
      x: 400,
      y: 200,
      width: CHAT_WINDOW_MIN_WIDTH,
      height: CHAT_WINDOW_MIN_HEIGHT,
    });

    const narrowBounds: ChatBounds = { left: 8, top: 8, right: 620, bottom: 700 };
    const expandedSe = resizeChatWindowRect(start, "se", 900, 900, narrowBounds);
    expect(expandedSe.x + expandedSe.width).toBe(narrowBounds.right);
    expect(expandedSe.y + expandedSe.height).toBe(narrowBounds.bottom);

    const expandedNw = resizeChatWindowRect(start, "nw", -900, -900, narrowBounds);
    expect(expandedNw.x).toBe(narrowBounds.left);
    expect(expandedNw.y).toBe(narrowBounds.top);
    expect(expandedNw.x + expandedNw.width).toBeLessThanOrEqual(narrowBounds.right);
  });
});
