import type { FixtureReply } from "./scenario";

export const maintenanceReply = (retryAt: number | null): FixtureReply => ({
  status: 503,
  body: { error: { code: "kiwoom_unavailable", message: "키움이 점검 중이어서 시세를 받지 못했습니다", reason: "upstream_maintenance", retryAt, manualActionRequired: false } },
});
