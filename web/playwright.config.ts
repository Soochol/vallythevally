import { defineConfig, devices } from "@playwright/test";
import { BROKER_BROWSER_ARGS } from "./e2e/fixtures/broker-args";

const origin = process.env.VALLY_E2E_BASE_URL ?? `http://127.0.0.1:${process.env.VALLY_E2E_PORT ?? "4173"}`;
const BROKER_SPECS = [
  "**/call-auction-head.spec.ts",
  "**/crossed-book.spec.ts",
  "**/crossed-chips.spec.ts",
  "**/design-gallery-screens.spec.ts",
  "**/desktop-kis.spec.ts",
  "**/direct-*.spec.ts",
  "**/expected-history-restore.spec.ts",
  "**/inline-symbol-input.spec.ts",
  "**/journal-public.spec.ts",
  "**/ladder-follows-density.spec.ts",
  "**/mw-render.spec.ts",
  "**/order-boundary-click.spec.ts",
  "**/order-feedback.spec.ts",
  "**/order-forensics.spec.ts",
  "**/order-lock.spec.ts",
  "**/portfolio.spec.ts",
  "**/rate-move.spec.ts",
  "**/rate-width.spec.ts",
  "**/sunset.spec.ts",
  "**/tab-focus.spec.ts",
  "**/vault-engine*.spec.ts",
  "**/vault-restore-broker.spec.ts",
  "**/vi-history.spec.ts",
  "**/win-multi.spec.ts",
  "**/workspace-tick-replay.spec.ts",
];

export default defineConfig({
  testDir: "e2e",
  forbidOnly: !!process.env.CI,
  fullyParallel: true,
  workers: 12,
  retries: 0,
  grepInvert: process.argv.some((argument) => argument.includes("@measure")) ? undefined : /@measure/,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["./e2e/budget-reporter.ts"], ["list"], ["html", { open: "never" }]],
  webServer: process.env.VALLY_E2E_BASE_URL ? undefined : { command: "node e2e/serve.mjs", url: origin, reuseExistingServer: false },
  use: {
    baseURL: origin,
    serviceWorkers: "block",
    trace: "retain-on-failure",
    screenshot: "off",
    locale: "ko-KR",
    timezoneId: "Asia/Seoul",
    launchOptions: { chromiumSandbox: true },
  },
  projects: [
    { name: "chromium", workers: 12, testIgnore: BROKER_SPECS, use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "broker", workers: 12, testMatch: BROKER_SPECS, use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, launchOptions: { chromiumSandbox: true, args: BROKER_BROWSER_ARGS } } },
  ],
});
