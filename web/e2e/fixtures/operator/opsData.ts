import { expect, type Locator, type Page } from "@playwright/test";
import type { CollectorCoverage } from "../../../src/api/generated/CollectorCoverage";
import type { CollectorDisk } from "../../../src/api/generated/CollectorDisk";
import type { CollectorStatus } from "../../../src/api/generated/CollectorStatus";
import type { CollectorStatusPage } from "../../../src/api/generated/CollectorStatusPage";
import type { OpsServiceSettings } from "../../../src/api/generated/contract/OpsServiceSettings";
import type { OpsStatus } from "../../../src/api/generated/contract/OpsStatus";
import type { OpsFeedLag } from "../../../src/api/generated/contract/OpsFeedLag";
import type { OpsTraffic } from "../../../src/api/generated/contract/OpsTraffic";
import type { OpsTrafficRange } from "../../../src/api/generated/contract/OpsTrafficRange";
import type { Role } from "../../../src/api/generated/contract/Role";
import { findForbiddenPublicCopy, FORBIDDEN_PUBLIC_COPY_TERMS } from "../../../src/lib/publicCopy";
import type { PublicSession } from "../public-mode-data";
import type { FixtureReply, Scenario } from "../scenario";

export { findForbiddenPublicCopy, FORBIDDEN_PUBLIC_COPY_TERMS };

export async function assertNoForbiddenCopy(
  page: Page,
  scope?: Locator,
  options?: { readonly excludeSelectors?: readonly string[] },
): Promise<void> {
  const target = scope ?? page.locator("body");
  const exclude = options?.excludeSelectors ?? [];
  const text =
    exclude.length === 0
      ? await target.innerText()
      : await target.evaluate((root, selectors) => {
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          const chunks: string[] = [];
          for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
            const parent = node.parentElement;
            if (!parent) continue;
            if (selectors.some((selector) => parent.closest(selector) !== null)) continue;
            const style = getComputedStyle(parent);
            if (style.display === "none" || style.visibility === "hidden") continue;
            const value = node.textContent?.trim();
            if (value) chunks.push(value);
          }
          return chunks.join(" ");
        }, exclude);
  expect(findForbiddenPublicCopy(text)).toBeNull();
}

const GB = 1024 ** 3;

export const OPS_GENERATED_AT = Date.parse("2026-11-18T09:30:12+09:00") / 1000;

export const PUBLIC_BASE_SESSION: PublicSession = {
  provider: "google",
  createdAt: Date.parse("2026-11-18T09:00:00+09:00") / 1000,
};

export const SAMPLE_OPS_STATUS: OpsStatus = {
  accounts: { count: { state: "unknown" }, limit: 100 },
  reads: {
    rejections: [
      { class: "source", count: 3 },
      { class: "shared", count: 1 },
      { class: "backtest", count: 0 },
    ],
    queryLanes: { state: "unknown" },
    backtest: { state: "known", value: { running: 1, waiting: 2 } },
  },
  sharedData: {
    state: "known",
    value: [
      { kind: "rankings", asOf: OPS_GENERATED_AT - 120, tradingSecsSince: null },
      { kind: "source_themes", asOf: OPS_GENERATED_AT - 30, tradingSecsSince: null },
      { kind: "market_overview", asOf: null, tradingSecsSince: null },
      { kind: "live_price", asOf: OPS_GENERATED_AT - 300, tradingSecsSince: 300 },
    ],
  },
  screenerCopy: {
    state: "known",
    value: { enabled: true, generation: 42, modifiedAt: OPS_GENERATED_AT - 600 },
  },
  upstream: {
    state: "known",
    value: { phase: "up", observedAt: OPS_GENERATED_AT - 15 },
  },
  assist: {
    enabled: true,
    dailyBudgetMicros: { state: "known", value: 10_000_000 },
    today: { state: "known", value: { calls: 12, costMicros: 125_000, heldMicros: 10_000 } },
    month: { state: "unknown" },
  },
  storyUse: {
    state: "known",
    value: [
      { date: "2026-11-18", task: "공시 읽기", model: "claude-haiku-5-5", calls: 4, inputTokens: 74_000, outputTokens: 43_000, costMicros: 30_000 },
      { date: "2026-11-18", task: "이야기 고치기", model: "claude-sonnet-5-6", calls: 5, inputTokens: 50_000, outputTokens: 14_000, costMicros: 490_000 },
    ],
  },
  hub: {
    state: "known",
    value: {
      connections: 7,
      batches: 10,
      framesSent: 255,
      framesDropped: 0,
      tap: { planLoaded: true, collectedSymbols: 2400, interruptedStreams: 0 },
      whaleSource: true,
      receivedToQueued: { within10Ms: 0, within50Ms: 0, within200Ms: 0, within1000Ms: 0, slower: 0 },
      queuedToWritten: { within10Ms: 0, within50Ms: 0, within200Ms: 0, within1000Ms: 0, slower: 0 },
    },
  },
  connections: { state: "known", value: { connections: 41, limit: 300, rejected: 5 } },
  visitors: { state: "known", value: { connections: 12, limit: 200, rejected: 2 } },
  generatedAt: OPS_GENERATED_AT,
};

export const SAMPLE_SERVICE_SETTINGS: OpsServiceSettings = {
  visitorAccess: "realtime",
  signup: { gate: "open", maxAccounts: 50 },
  realtimeLimits: null,
  realtimeConnectionsCeiling: 1000,
  feedLimits: { visitorSymbols: 2, visitorConnectionsPerAddress: 10, connectionsPerAccount: 5 },
  assist: { enabled: true, dailyBudgetMicros: 10_000_000, keyConfigured: true, dailyBudgetCeilingMicros: 100_000_000 },
  assistCalls: { dayCalls: 10, monthCalls: 100 },
  mail: { serverConfigured: true, dailyLimit: 300 },
  usageCeilings: { visitorSymbols: 100, visitorConnectionsPerAddress: 100, connectionsPerAccount: 50, assistDayCalls: 1_000, assistMonthCalls: 10_000, mailDaily: 10_000 },
};

export const SAMPLE_COLLECTOR_STATUS: CollectorStatus = {
  date: 20261118,
  phase: "collecting",
  today: { planned_stocks: 2600, receiving_stocks: 2380, register_failed_batches: 1, disconnected_stocks: 190, handed_off_stocks: 30, excluded_stocks: 12 },
  keys: [
    { name: "수신-01", app_key_hash_prefix: "a1b2c3d4", role: "collecting", state: "receiving", stocks: 190, messages_per_second: 412.5, register_failures: 0, restarts: 0, rest: { planned_jobs: 0, finished_jobs: 0 } },
  ],
  universe_changes: { added: [], removed: [], renamed: [], halt_started: [], halt_lifted: [] },
  observation_day: { verdict: "observed", reasons: ["평일이고 공휴일이 아니다"] },
  alerts: [],
};

export const SAMPLE_COLLECTOR_STATUS_PAGE: CollectorStatusPage = {
  judgment: "healthy",
  status: SAMPLE_COLLECTOR_STATUS,
  sent_at: "2026-11-18T09:30:12+09:00",
  received_at: OPS_GENERATED_AT,
};

export const SAMPLE_COLLECTOR_COVERAGE: CollectorCoverage = {
  sent_at: "2026-11-18T09:30:12+09:00",
  days: [{ date: 20261117, state: "complete", verified: true, planned_stocks: 2600, received_stocks: 2588 }],
};

export const SAMPLE_COLLECTOR_DISK: CollectorDisk = {
  sent_at: "2026-11-18T09:30:12+09:00",
  disk: {
    filesystem: { free_bytes: 800 * GB, total_bytes: 2048 * GB },
    raw: [{ date: 20261118, bytes: 12 * GB }],
    store: [{ date: 20261117, bytes: 20 * GB }],
  },
};

const TRAFFIC_SPANS: Record<OpsTrafficRange, { readonly daysBefore: number; readonly stepSecs: number }> = {
  today: { daysBefore: 0, stepSecs: 60 },
  week: { daysBefore: 6, stepSecs: 600 },
  month: { daysBefore: 29, stepSecs: 1800 },
};

export const OPS_TRAFFIC_GAP = { from: 300, to: 360 } as const;
export const OPS_TRAFFIC_HUB_SILENT = { from: 450, to: 510 } as const;

export function sampleOpsTraffic(range: OpsTrafficRange): OpsTraffic {
  const { daysBefore, stepSecs } = TRAFFIC_SPANS[range];
  const from = Date.parse("2026-11-18T00:00:00+09:00") / 1000 - daysBefore * 86_400;
  const length = Math.floor((OPS_GENERATED_AT - from) / stepSecs);
  const slots = Array.from({ length }, (_, slot) => slot);
  const within = (slot: number, span: { readonly from: number; readonly to: number }) => range === "today" && slot >= span.from && slot < span.to;
  const known = (value: (slot: number) => number, hubOnly: boolean) =>
    slots.map((slot) => (within(slot, OPS_TRAFFIC_GAP) || (hubOnly && within(slot, OPS_TRAFFIC_HUB_SILENT)) ? null : value(slot)));
  const scale = stepSecs / 60;
  const connections = (slot: number) => Math.round(40 + 25 * Math.sin((slot * scale) / 230) + (slot % 7) + daysBefore);
  const connected = known(connections, true);
  return {
    range,
    from,
    stepSecs,
    unknownMinutes: connected.map((value) => (value === null ? scale : 0)),
    connections: connected,
    visitorConnections: known((slot) => Math.round(connections(slot) * 0.4), true),
    refusedConnections: known((slot) => (slot % 97 < 6 ? (slot % 5) + scale / 10 : 0), true).map((value) => (value === null ? null : Math.round(value))),
    refusedReads: known((slot) => (slot % 131 < 9 ? (slot % 11) + scale / 5 : 0), false).map((value) => (value === null ? null : Math.round(value))),
  };
}

export const OPS_LATE_SLOT = 541;

export function sampleOpsFeedLag(range: OpsTrafficRange): OpsFeedLag {
  const { from, stepSecs, connections } = sampleOpsTraffic(range);
  const opened = (value: (slot: number) => number) => connections.map((_, slot) => (range === "today" && slot < 480 ? null : value(slot)));
  const always = (value: (slot: number) => number) => connections.map((_, slot) => value(slot));
  return {
    range,
    from,
    stepSecs,
    medianSecs: opened((slot) => (slot === OPS_LATE_SLOT ? 37 : 1)),
    maxSecs: opened((slot) => (slot === OPS_LATE_SLOT ? 60 : 2)),
    gatewayMs: always((slot) => 2 + (slot % 3)),
    internetMs: always((slot) => 6 + (slot % 5)),
    gatewayLost: always(() => 0),
    internetLost: always((slot) => (slot === OPS_LATE_SLOT ? 1 : 0)),
  };
}

export function setupPublicOpsSession(
  scenario: Scenario,
  options: {
    readonly roles: readonly Role[];
    readonly account?: string;
    readonly opsStatusReply?: FixtureReply;
    readonly collectorStatus?: CollectorStatusPage;
    readonly collectorCoverage?: CollectorCoverage;
    readonly collectorDisk?: CollectorDisk;
  },
): void {
  const account = options.account ?? (options.roles.includes("operator") ? "acct-op" : "acct-user");
  scenario.publicMode.enable(PUBLIC_BASE_SESSION);
  scenario.on("/v1/session", (request) => {
    if (request.method() !== "GET") return { status: 204 };
    return {
      body: {
        ...PUBLIC_BASE_SESSION,
        account,
        catalogEditor: options.roles.includes("catalog_editor") || options.roles.includes("operator"),
        roles: [...options.roles],
      },
    };
  });
  scenario.reply(
    "/v1/ops/status",
    options.opsStatusReply ?? (options.roles.includes("operator")
      ? { body: SAMPLE_OPS_STATUS }
      : { status: 404, body: { code: "not_found", message: "없는 경로입니다" } }),
  );
  scenario.on("/v1/ops/traffic", (request) => {
    if (!options.roles.includes("operator")) return { status: 404, body: { code: "not_found", message: "없는 경로입니다" } };
    return { body: sampleOpsTraffic(new URL(request.url()).searchParams.get("range") as OpsTrafficRange) };
  });
  scenario.on("/v1/ops/feed-lag", (request) => {
    if (!options.roles.includes("operator")) return { status: 404, body: { code: "not_found", message: "없는 경로입니다" } };
    return { body: sampleOpsFeedLag(new URL(request.url()).searchParams.get("range") as OpsTrafficRange) };
  });
  scenario.reply("/v1/ops/service-settings", options.roles.includes("operator") ? { body: SAMPLE_SERVICE_SETTINGS } : { status: 404, body: { code: "not_found", message: "없는 경로입니다" } });
  scenario.reply("/v1/ops/collector/status", { body: options.collectorStatus ?? SAMPLE_COLLECTOR_STATUS_PAGE });
  scenario.reply("/v1/ops/collector/coverage", { body: options.collectorCoverage ?? SAMPLE_COLLECTOR_COVERAGE });
  scenario.reply("/v1/ops/collector/disk", { body: options.collectorDisk ?? SAMPLE_COLLECTOR_DISK });
  const isOperator = options.roles.includes("operator");
  const deniedReply: FixtureReply = { status: 404, body: { code: "not_found", message: "없는 경로입니다" } };
  scenario.reply("/v1/ops/broadcasts", isOperator ? { body: { broadcasts: [] } } : deniedReply);
  scenario.reply("/v1/ops/community/reports", isOperator ? { body: { reports: [], symbolSpikes: [] } } : deniedReply);
  scenario.reply("/v1/ops/community/sanctions", isOperator ? { body: { sanctions: [], chatPauses: [] } } : deniedReply);
  const forbiddenReply: FixtureReply = { status: 403, body: { code: "operator_forbidden", message: "운영자 권한이 필요합니다" } };
  scenario.reply("/v1/ops/requests/summary", isOperator ? { body: { waitingCount: 0 } } : forbiddenReply);
  scenario.reply("/v1/ops/requests", isOperator ? { body: { items: [], waitingCount: 0, totalCount: 0 } } : forbiddenReply);
  scenario.reply("/v1/requests", { body: { items: [], unreadCount: 0 } });
}

export async function expectMarketWithoutOps(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/$/);
  const rail = page.getByRole("navigation", { name: "옆 막대" });
  await expect(rail.getByRole("link", { name: "히트맵" })).toBeVisible();
  await expect(rail.getByRole("link", { name: "운영" })).toHaveCount(0);
}
