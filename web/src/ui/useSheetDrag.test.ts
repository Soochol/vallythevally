import { describe, expect, it } from "vitest";
import { shouldDismissSheet } from "./useSheetDrag";

describe("shouldDismissSheet", () => {
  it("80px 이상 아래로 끌면 닫는다", () => {
    expect(shouldDismissSheet(80, 0.05)).toBe(true);
    expect(shouldDismissSheet(120, 0)).toBe(true);
    expect(shouldDismissSheet(79, 0.1)).toBe(false);
    expect(shouldDismissSheet(30, 0.1)).toBe(false);
  });

  it("24px 이상 빠르게 튕기면 닫는다", () => {
    expect(shouldDismissSheet(24, 0.5)).toBe(true);
    expect(shouldDismissSheet(40, 0.9)).toBe(true);
    expect(shouldDismissSheet(10, 1.2)).toBe(false);
    expect(shouldDismissSheet(40, 0.3)).toBe(false);
  });
});
