import { describe, expect, it } from "vitest";
import { bandInputsEqual, NO_BAND_INPUTS, type ChartBandInputs } from "./chartBandInputs";

const dates = (start: string, end: string) => ({ start, end }) as NonNullable<ChartBandInputs["caseDates"]>;

describe("bandInputsEqual", () => {
  it("compares dates by value so a rebuilt object with the same days is equal", () => {
    const a: ChartBandInputs = { hasSession: true, caseDates: dates("2026-09-01", "2026-09-11"), refDates: null };
    const b: ChartBandInputs = { hasSession: true, caseDates: dates("2026-09-01", "2026-09-11"), refDates: null };

    expect(bandInputsEqual(a, b)).toBe(true);
    expect(bandInputsEqual(NO_BAND_INPUTS, NO_BAND_INPUTS)).toBe(true);
  });

  it("tells a different session flag, case day or reference day apart", () => {
    const base: ChartBandInputs = { hasSession: true, caseDates: dates("2026-09-01", "2026-09-11"), refDates: dates("2026-11-02", "2026-11-06") };

    expect(bandInputsEqual(base, { ...base, hasSession: false })).toBe(false);
    expect(bandInputsEqual(base, { ...base, caseDates: dates("2026-09-01", "2026-09-12") })).toBe(false);
    expect(bandInputsEqual(base, { ...base, refDates: null })).toBe(false);
  });
});
