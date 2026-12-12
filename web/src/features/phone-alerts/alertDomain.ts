import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import type { Connection } from "../../feed/marketSocket";
import { MINUS } from "../../lib/format";
import { type ScreenRun, shownResult } from "../../stores/screener";
import { SPOOFING_COST_WORD } from "../phone-ui/consensusModel";
import {
  type AlertEvidenceLine,
  type AlertFilterScope,
  type AlertRecord,
  type AlertRecordSource,
  type AlertSection,
  type AlertSpoofingCost,
  DEFAULT_PHONE_ALERTS_SETTINGS,
  DEFAULT_QUIET_HOURS,
  MAX_ALERT_HISTORY,
  type PhoneAlertsSettings,
  type QuietHoursConfig,
  type ScreenerRunDiff,
} from "./types";

const KST_OFFSET_MS = 9 * 3_600_000;
const MINUTES_PER_DAY = 24 * 60;
const TIME_INPUT_PATTERN = /^(\d{2}):(\d{2})$/;

export type AlertChangeDirection = "up" | "down" | "flat";

export const SPOOFING_COST_LABEL: Readonly<Record<AlertSpoofingCost, string>> = SPOOFING_COST_WORD;

function readProperty(source: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(source, key)?.value;
}

function readNonEmptyString(source: object, key: string): string | null {
  const value = readProperty(source, key);
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readNullableFiniteNumber(source: object, key: string): number | null | undefined {
  const value = readProperty(source, key);
  if (value === null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return undefined;
}

export function isAlertSection(value: unknown): value is AlertSection {
  return value === "inbox" || value === "rules";
}

export function resolveAlertSection(section: string | null): AlertSection {
  return isAlertSection(section) ? section : "inbox";
}

export function isAlertSpoofingCost(value: unknown): value is AlertSpoofingCost {
  return value === "high" || value === "medium" || value === "low";
}

export function clampMinuteOfDay(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const rounded = Math.floor(value);
  if (rounded < 0 || rounded >= MINUTES_PER_DAY) return fallback;
  return rounded;
}

export function parseTimeInputToMinute(value: string): number | null {
  const match = TIME_INPUT_PATTERN.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export function formatMinuteToTimeInput(minute: number): string {
  const safe = Number.isFinite(minute) ? Math.floor(minute) : 0;
  const normalized = ((safe % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const hours = Math.floor(normalized / 60);
  const mins = normalized % 60;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

export function parseQuietHours(raw: unknown): QuietHoursConfig {
  if (typeof raw !== "object" || raw === null) return DEFAULT_QUIET_HOURS;
  const enabledValue = readProperty(raw, "enabled");
  return {
    enabled: typeof enabledValue === "boolean" ? enabledValue : DEFAULT_QUIET_HOURS.enabled,
    startMinute: clampMinuteOfDay(readProperty(raw, "startMinute"), DEFAULT_QUIET_HOURS.startMinute),
    endMinute: clampMinuteOfDay(readProperty(raw, "endMinute"), DEFAULT_QUIET_HOURS.endMinute),
  };
}

export function parseAlertEvidenceLine(raw: unknown): AlertEvidenceLine | null {
  if (typeof raw !== "object" || raw === null) return null;
  const id = readNonEmptyString(raw, "id");
  const text = readNonEmptyString(raw, "text");
  const met = readProperty(raw, "met");
  const cost = readProperty(raw, "cost");
  if (id === null || text === null || typeof met !== "boolean" || !isAlertSpoofingCost(cost)) {
    return null;
  }
  return { id, text, met, cost };
}

export function parseAlertRecordSource(raw: unknown): AlertRecordSource | null {
  if (typeof raw !== "object" || raw === null) return null;
  const kind = readProperty(raw, "kind");
  if (kind === "screener_entry") {
    const screenId = readNonEmptyString(raw, "screenId");
    const screenName = readNonEmptyString(raw, "screenName");
    if (screenId === null || screenName === null) return null;
    return { kind: "screener_entry", screenId, screenName };
  }
  if (kind === "composite_rule") {
    const ruleId = readNonEmptyString(raw, "ruleId");
    const ruleName = readNonEmptyString(raw, "ruleName");
    const paper = readProperty(raw, "paper");
    if (ruleId === null || ruleName === null || typeof paper !== "boolean") return null;
    return { kind: "composite_rule", ruleId, ruleName, paper };
  }
  return null;
}

export function parseAlertRecord(raw: unknown): AlertRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const id = readNonEmptyString(raw, "id");
  const symbol = readNonEmptyString(raw, "symbol");
  const symbolName = readNonEmptyString(raw, "symbolName");
  const changeRate = readNullableFiniteNumber(raw, "changeRate");
  const close = readNullableFiniteNumber(raw, "close");
  const triggeredAtMs = readProperty(raw, "triggeredAtMs");
  const read = readProperty(raw, "read");
  const quiet = readProperty(raw, "quiet");
  const source = parseAlertRecordSource(readProperty(raw, "source"));
  const rawEvidence = readProperty(raw, "evidence");

  if (
    id === null ||
    symbol === null ||
    symbolName === null ||
    changeRate === undefined ||
    close === undefined ||
    typeof triggeredAtMs !== "number" ||
    !Number.isFinite(triggeredAtMs) ||
    triggeredAtMs <= 0 ||
    typeof read !== "boolean" ||
    typeof quiet !== "boolean" ||
    source === null
  ) {
    return null;
  }

  let evidence: AlertEvidenceLine[] = [];
  if (rawEvidence !== undefined) {
    if (!Array.isArray(rawEvidence)) return null;
    evidence = [];
    for (const item of rawEvidence) {
      const parsed = parseAlertEvidenceLine(item);
      if (parsed !== null) evidence.push(parsed);
    }
  }

  return {
    id,
    symbol,
    symbolName,
    changeRate,
    close,
    triggeredAtMs,
    read,
    quiet,
    source,
    evidence,
  };
}

export function parseAlertHistory(raw: unknown): AlertRecord[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const valid: AlertRecord[] = [];
  for (const item of raw) {
    const parsed = parseAlertRecord(item);
    if (parsed === null || seen.has(parsed.id)) continue;
    seen.add(parsed.id);
    valid.push(parsed);
  }
  valid.sort((a, b) => b.triggeredAtMs - a.triggeredAtMs);
  return valid.slice(0, MAX_ALERT_HISTORY);
}

export function parseAlertSettings(raw: unknown): PhoneAlertsSettings {
  if (typeof raw !== "object" || raw === null) return DEFAULT_PHONE_ALERTS_SETTINGS;
  const quietHours = parseQuietHours(readProperty(raw, "quietHours"));
  const rawDisabled = readProperty(raw, "disabledScreenIds");
  const disabledScreenIds: string[] = [];
  if (Array.isArray(rawDisabled)) {
    const seen = new Set<string>();
    for (const item of rawDisabled) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      if (trimmed.length === 0 || seen.has(trimmed)) continue;
      seen.add(trimmed);
      disabledScreenIds.push(trimmed);
    }
  }
  return { quietHours, disabledScreenIds };
}

export function kstDateKey(ms: number): string {
  return new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 10);
}

export function kstMinuteOfDay(ms: number): number {
  const shifted = new Date(ms + KST_OFFSET_MS);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}

export function formatKstClock(ms: number): string {
  const shifted = new Date(ms + KST_OFFSET_MS);
  const hours = String(shifted.getUTCHours()).padStart(2, "0");
  const minutes = String(shifted.getUTCMinutes()).padStart(2, "0");
  const seconds = String(shifted.getUTCSeconds()).padStart(2, "0");
  return `${hours}:${minutes}:${seconds}`;
}

export function isInQuietHours(nowMs: number, config: QuietHoursConfig): boolean {
  if (!config.enabled) return false;
  if (config.startMinute === config.endMinute) return false;
  const minute = kstMinuteOfDay(nowMs);
  if (config.startMinute < config.endMinute) {
    return minute >= config.startMinute && minute < config.endMinute;
  }
  return minute >= config.startMinute || minute < config.endMinute;
}

export function countUnreadAlerts(records: readonly AlertRecord[]): number {
  let count = 0;
  for (const record of records) {
    if (!record.read) count += 1;
  }
  return count;
}

export function filterAlertRecords(
  records: readonly AlertRecord[],
  scope: AlertFilterScope,
  todayKey: string,
): readonly AlertRecord[] {
  if (scope === "all") return records;
  return records.filter((record) => kstDateKey(record.triggeredAtMs) === todayKey);
}

export function mergeAlertHistory(
  existing: readonly AlertRecord[],
  incoming: readonly AlertRecord[],
  cap = MAX_ALERT_HISTORY,
): AlertRecord[] {
  const seen = new Set<string>(existing.map((record) => record.id));
  const fresh: AlertRecord[] = [];
  for (const record of incoming) {
    if (seen.has(record.id)) continue;
    seen.add(record.id);
    fresh.push(record);
  }
  const combined = [...fresh, ...existing];
  combined.sort((a, b) => b.triggeredAtMs - a.triggeredAtMs);
  return combined.slice(0, Math.max(0, Math.floor(cap)));
}

export function createScreenerEntryRecord(params: {
  readonly screenId: string;
  readonly screenName: string;
  readonly row: ScreenerRow;
  readonly triggeredAtMs: number;
  readonly quiet: boolean;
}): AlertRecord {
  const { screenId, screenName, row, triggeredAtMs, quiet } = params;
  return {
    id: `screener:${screenId}:${row.symbol}:${triggeredAtMs}`,
    symbol: row.symbol,
    symbolName: row.name,
    changeRate: row.changeRate,
    close: Number.isFinite(row.close) ? row.close : null,
    triggeredAtMs,
    read: false,
    quiet,
    source: {
      kind: "screener_entry",
      screenId,
      screenName,
    },
    evidence: [],
  };
}

export function diffScreenerRuns(
  previous: Readonly<Record<string, ScreenRun>>,
  next: Readonly<Record<string, ScreenRun>>,
): ScreenerRunDiff[] {
  const diffs: ScreenerRunDiff[] = [];
  for (const [screenId, nextRun] of Object.entries(next)) {
    if (nextRun.kind !== "done") continue;
    const prevRun = previous[screenId];
    if (!prevRun || prevRun.key !== nextRun.key) continue;
    const prevResult = shownResult(prevRun);
    if (prevResult === null || prevResult === nextRun.result) continue;
    if (prevResult.rows.length === 0 && prevResult.missingSummary > 0) continue;

    const previousSymbols = new Set<string>(prevResult.rows.map((row) => row.symbol));
    const enteredRows = nextRun.result.rows.filter((row) => !previousSymbols.has(row.symbol));
    if (enteredRows.length === 0) continue;

    diffs.push({
      screenId,
      screenName: nextRun.screen.name,
      enteredRows,
    });
  }
  return diffs;
}

export function changeDirectionOf(rate: number | null): AlertChangeDirection {
  if (rate === null || !Number.isFinite(rate) || rate === 0) return "flat";
  return rate > 0 ? "up" : "down";
}

export function formatAlertRateParts(rate: number): {
  readonly direction: AlertChangeDirection;
  readonly mark: string;
  readonly magnitude: string;
  readonly spoken: string;
} {
  const direction = changeDirectionOf(rate);
  const magnitude = `${Math.abs(rate).toFixed(2)}%`;
  if (direction === "up") {
    return { direction, mark: "▲", magnitude, spoken: `+${magnitude}` };
  }
  if (direction === "down") {
    return { direction, mark: "▼", magnitude, spoken: `${MINUS}${magnitude}` };
  }
  return { direction: "flat", mark: "", magnitude: "0.00%", spoken: "0.00%" };
}

export function alertSourceLabel(source: AlertRecordSource): string {
  switch (source.kind) {
    case "screener_entry":
      return source.screenName;
    case "composite_rule":
      return source.ruleName;
    default: {
      const exhaustive: never = source;
      return exhaustive;
    }
  }
}

export function isRealtimeLive(connection: Connection): boolean {
  return connection.socket === "open" && connection.status.realtime === "live";
}
