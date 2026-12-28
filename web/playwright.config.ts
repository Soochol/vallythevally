import { defineConfig, devices } from "@playwright/test";
import { BROKER_BROWSER_ARGS } from "./e2e/fixtures/broker-args";

const origin = process.env.VALLY_E2E_BASE_URL ?? `http://127.0.0.1:${process.env.VALLY_E2E_PORT ?? "4173"}`;
const BROKER_SPECS = [
  "**/account-band.spec.ts",
  "**/after-hours-order.spec.ts",
  "**/after-hours-totals.spec.ts",
  "**/book-replay-order.spec.ts",
  "**/call-auction-closing-tail.spec.ts",
  "**/call-auction-head.spec.ts",
  "**/chart-mode-spin.spec.ts",
  "**/chat-capture-order.spec.ts",
  "**/chart-price-link.spec.ts",
  "**/chart-price-order.spec.ts",
  "**/crossed-book.spec.ts",
  "**/crossed-chips.spec.ts",
  "**/design-gallery-screens.spec.ts",
  "**/desktop-kis.spec.ts",
  "**/desktop-toss.spec.ts",
  "**/direct-*.spec.ts",
  "**/expected-history-restore.spec.ts",
  "**/font-scale-popover.spec.ts",
  "**/inline-symbol-input.spec.ts",
  "**/journal-page.spec.ts",
  "**/journal-progressive.spec.ts",
  "**/journal-public.spec.ts",
  "**/journal-tabs.spec.ts",
  "**/journal-realized-first.spec.ts",
  "**/krx-only-opening.spec.ts",
  "**/ladder-follows-density.spec.ts",
  "**/multi-broker-order-capabilities.spec.ts",
  "**/mw-render.spec.ts",
  "**/operator-parity.spec.ts",
  "**/perf-sweep.spec.ts",
  "**/order-boundary-click.spec.ts",
  "**/order-cancel-direct.spec.ts",
  "**/order-drag.spec.ts",
  "**/order-feedback.spec.ts",
  "**/order-forensics.spec.ts",
  "**/order-ladder-tidy.spec.ts",
  "**/order-lock.spec.ts",
  "**/order-optimistic.spec.ts",
  "**/order-safety.spec.ts",
  "**/phone-me.spec.ts",
  "**/phone-me-journal.spec.ts",
  "**/public-mode.spec.ts",
  "**/rate-move.spec.ts",
  "**/rate-width.spec.ts",
  "**/shell-alert.spec.ts",
  "**/sunset.spec.ts",
  "**/tab-focus.spec.ts",
  "**/trade-highlight-order.spec.ts",
  "**/vault.spec.ts",
  "**/vault-engine*.spec.ts",
  "**/vault-restore-broker.spec.ts",
  "**/vi-history.spec.ts",
  "**/win-ladder-min-height.spec.ts",
  "**/win-multi.spec.ts",
  "**/win-normal-order.spec.ts",
  "**/win-order.spec.ts",
  "**/win-order-credit.spec.ts",
  "**/win-order-panels.spec.ts",
  "**/win-order-popover-look.spec.ts",
  "**/win-order-style.spec.ts",
  "**/win-symbol-set-order.spec.ts",
  "**/win-tuck-order.spec.ts",
  "**/window-baseline.spec.ts",
  "**/workspace-tick-replay.spec.ts",
];

const TRACE_MODES = [
  "off",
  "on",
  "retain-on-failure",
  "on-first-retry",
  "on-all-retries",
  "retain-on-first-failure",
  "retain-on-failure-and-retries",
] as const;
type TraceMode = (typeof TRACE_MODES)[number];

function resolveTraceMode(raw: string | undefined): TraceMode {
  if (!raw) return "off";
  if (raw === "1") return "retain-on-failure";
  if ((TRACE_MODES as readonly string[]).includes(raw)) return raw as TraceMode;
  throw new Error(`Invalid VALLY_E2E_TRACE=${JSON.stringify(raw)} (expected one of ${TRACE_MODES.join(", ")}, or "1")`);
}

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
    trace: resolveTraceMode(process.env.VALLY_E2E_TRACE),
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
