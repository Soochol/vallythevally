import { beforeEach, describe, expect, it, vi } from "vitest";
import { hapticsSupported, HAPTIC_PATTERNS, setHapticsEnabled, vibrateFor } from "./haptics";

describe("haptics", () => {
  beforeEach(() => setHapticsEnabled(true));

  it("지원하지 않는 기기에서는 아무것도 하지 않는다", () => {
    expect(hapticsSupported({})).toBe(false);
    expect(vibrateFor("accepted", {})).toBe(false);
    expect(vibrateFor("accepted", undefined)).toBe(false);
  });

  it("사건마다 정해진 진동 패턴을 낸다", () => {
    const vibrate = vi.fn(() => true);
    expect(vibrateFor("accepted", { vibrate })).toBe(true);
    vibrateFor("filled", { vibrate });
    vibrateFor("rejected", { vibrate });
    expect(vibrate.mock.calls).toEqual([[HAPTIC_PATTERNS.accepted], [[20, 40, 20]], [[60]]]);
  });

  it("끄면 지원 기기에서도 진동하지 않는다", () => {
    const vibrate = vi.fn(() => true);
    setHapticsEnabled(false);
    expect(vibrateFor("filled", { vibrate })).toBe(false);
    expect(vibrate).not.toHaveBeenCalled();
  });
});
