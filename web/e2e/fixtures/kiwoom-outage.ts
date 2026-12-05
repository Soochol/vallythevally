import type { FixtureReply } from "./scenario";

export const maintenanceReply = (retryAt: number | null): FixtureReply => ({
  status: 503,
  body: { error: { code: "kiwoom_unavailable", message: "시세를 잠시 받지 못합니다", reason: "upstream_maintenance", retryAt, manualActionRequired: false } },
});

export const savedBarsReply = (page: { bars: unknown[]; current: unknown }, keep: number): FixtureReply => ({
  body: {
    ...page,
    bars: page.bars.slice(-keep),
    current: null,
    source: "saved",
    closedThrough: "2026-12-04",
    asOf: Date.parse("2026-12-04T16:00:00+09:00") / 1000,
    coverageFrom: null,
    venueBasis: "krx",
  },
});
