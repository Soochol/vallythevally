import type { OpsServiceSettings } from "../api/generated/contract/OpsServiceSettings";
import type { OpsStatus } from "../api/generated/contract/OpsStatus";

export const OPS_NOW = Date.parse("2026-11-18T09:30:12+09:00") / 1000;

const month = { calls: 318, costMicros: 3_412_000, heldMicros: 0 };

export const HEALTHY_STATUS: OpsStatus = {
  accounts: { count: { state: "known", value: 31 }, limit: 50 },
  reads: {
    rejections: [{ class: "source", count: 0 }],
    queryLanes: { state: "known", value: { open: 4, cooling: 0 } },
    backtest: { state: "known", value: { running: 1, waiting: 0 } },
  },
  sharedData: { state: "known", value: [{ kind: "rankings", asOf: OPS_NOW - 30, tradingSecsSince: null }] },
  screenerCopy: { state: "known", value: { enabled: true, generation: 42, modifiedAt: OPS_NOW - 600 } },
  upstream: { state: "known", value: { phase: "up", observedAt: OPS_NOW - 15 } },
  assist: {
    enabled: true,
    dailyBudgetMicros: { state: "known", value: 10_000_000 },
    today: { state: "known", value: { calls: 3, costMicros: 31_000, heldMicros: 0 } },
    month: { state: "known", value: month },
  },
  storyUse: {
    state: "known",
    value: [
      { date: "2026-11-18", task: "공시 읽기", model: "claude-haiku-5-5", calls: 4, inputTokens: 74_000, outputTokens: 43_000, costMicros: 30_000 },
      { date: "2026-11-18", task: "이야기 고치기", model: "claude-sonnet-5-6", calls: 5, inputTokens: 50_000, outputTokens: 14_000, costMicros: 490_000 },
      { date: "2026-11-17", task: "이야기 고치기", model: "claude-sonnet-5-6", calls: 1, inputTokens: 8_000, outputTokens: 2_000, costMicros: 80_000 },
    ],
  },
  hub: {
    state: "known",
    value: {
      connections: 7,
      batches: 10,
      framesSent: 255,
      framesDropped: 0,
      tap: { planLoaded: true, collectedSymbols: 2588, interruptedStreams: 0 },
      whaleSource: true,
      receivedToQueued: { within10Ms: 0, within50Ms: 0, within200Ms: 0, within1000Ms: 0, slower: 0 },
      queuedToWritten: { within10Ms: 0, within50Ms: 0, within200Ms: 0, within1000Ms: 0, slower: 0 },
    },
  },
  connections: { state: "known", value: { connections: 18, limit: 300, rejected: 0 } },
  visitors: { state: "known", value: { connections: 5, limit: 200, rejected: 0 } },
  generatedAt: OPS_NOW,
};

export const OPS_SETTINGS: OpsServiceSettings = {
  visitorAccess: "realtime",
  signup: { gate: "open", maxAccounts: 50 },
  realtimeLimits: null,
  realtimeConnectionsCeiling: 1000,
  feedLimits: { visitorSymbols: 20, visitorConnectionsPerAddress: 4, connectionsPerAccount: 6 },
  assist: { enabled: true, dailyBudgetMicros: 10_000_000, keyConfigured: true, dailyBudgetCeilingMicros: 100_000_000 },
  assistCalls: { dayCalls: 20, monthCalls: 200 },
  mail: { serverConfigured: true, dailyLimit: 300 },
  usageCeilings: { visitorSymbols: 100, visitorConnectionsPerAddress: 100, connectionsPerAccount: 50, assistDayCalls: 1_000, assistMonthCalls: 10_000, mailDaily: 10_000 },
};
