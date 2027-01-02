// @vitest-environment happy-dom
import { vi } from "vitest";
import { createMockLightweightCharts } from "./chartControllerTestHarness";
import { testAlertCompleteness } from "./indicatorAlertCompletenessCases";

vi.mock("lightweight-charts", async (importOriginal) => createMockLightweightCharts(await importOriginal<typeof import("lightweight-charts")>()));
vi.mock("../stores/customIndicators", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../stores/customIndicators")>()),
  followCustomIndicators: async () => {},
}));

testAlertCompleteness(["60m", "120m"]);
