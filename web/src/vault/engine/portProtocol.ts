import { effectiveRegularHours, MAX_PROGRAM_CURSOR_LENGTH } from "../../api/directMarketRoute";
import type { InvestorUnit } from "../../api/generated/InvestorUnit";
import type { Period } from "../../api/generated/Period";
import type { Venue } from "../../api/generated/Venue";
import { PERIODS } from "../../lib/symbol";
import type { GatewayOutcome } from "../../api/generated/contract/GatewayOutcome";
import type { SignedOrder } from "../../api/generated/contract/SignedOrder";
import type { VaultAccountId } from "../config";
import {
  parseAccountQuery,
  parseAccountTarget,
  parseEngineCommand,
  parseSignedOrder,
  type EngineAppCommand,
  type EngineKeyListing,
  type EnginePlace,
  type VaultFailure,
} from "../protocol";
import type { EngineEndpoints } from "./endpoints";
import type { AppOnlyAccountListing } from "./keys";
import type { KisBridgeConfig } from "./kisBridge";
import type { TossBridgeConfig } from "./tossBridge";
import type {
  DeskEvent,
  EngineAccountQuery,
  EngineAccountTarget,
  EngineAppEvent,
  EngineMarketQuery,
  EngineMarketQueryOutcome,
} from "./types";

export interface MarketTiming {
  readonly t1: number;
  readonly t2: number;
  readonly t3: number;
}

export interface OrderTiming {
  readonly tClick?: number;
  readonly tWorker: number;
  readonly tAuditStart?: number;
  readonly tAuditEnd?: number;
  readonly tMarkStart?: number;
  readonly tMarkEnd?: number;
  readonly tEngineSend?: number;
}

export type ControlToWorker =
  | { readonly type: "attach_app"; readonly account: VaultAccountId; readonly endpoints: EngineEndpoints; readonly auditOrigin: string; readonly claimFirst?: boolean; readonly measure?: boolean; readonly place?: EnginePlace; readonly kisBridge?: KisBridgeConfig; readonly tossBridge?: TossBridgeConfig; readonly tabLock?: string }
  | { readonly type: "shell_bridge"; readonly bridge: KisBridgeConfig; readonly tossBridge?: TossBridgeConfig | null }
  | { readonly type: "module"; readonly bytes: ArrayBuffer }
  | { readonly type: "module_failed" }
  | { readonly type: "lock" }
  | { readonly type: "bye"; readonly tabLock?: string };

export type WorkerToControl = { readonly type: "need_module" };

export type AppToWorker =
  | { readonly type: "command"; readonly id?: number; readonly command: EngineAppCommand }
  | { readonly type: "order"; readonly id: number; readonly order: SignedOrder; readonly tClick?: number; readonly confirmHighValue?: boolean }
  | { readonly type: "order_ledger_heard"; readonly version: number }
  | { readonly type: "order_withdraw"; readonly key: string }
  | { readonly type: "query"; readonly id: number; readonly target: EngineAccountTarget; readonly query: EngineAccountQuery }
  | { readonly type: "market_query"; readonly id: number; readonly query: EngineMarketQuery }
  | { readonly type: "market_query_cancel"; readonly id: number }
  | { readonly type: "public_ip"; readonly id: number }
  | { readonly type: "bye" };

export type WorkerUnavailable = "other_engine" | "load_failed";

export type WorkerToApp =
  | { readonly type: "ready"; readonly version: number }
  | { readonly type: "locked" }
  | { readonly type: "unavailable"; readonly reason: WorkerUnavailable }
  | { readonly type: "keys"; readonly keys: readonly EngineKeyListing[]; readonly appOnly?: readonly AppOnlyAccountListing[] }
  | { readonly type: "event"; readonly event: EngineAppEvent }
  | { readonly type: "order_event"; readonly event: DeskEvent }
  | { readonly type: "order_result"; readonly id: number; readonly key: string; readonly outcome: GatewayOutcome; readonly text?: string; readonly timing?: OrderTiming }
  | { readonly type: "query_result"; readonly id: number; readonly outcome: GatewayOutcome; readonly text?: string }
  | { readonly type: "market_query_result"; readonly id: number; readonly outcome: EngineMarketQueryOutcome }
  | { readonly type: "public_ip"; readonly id: number; readonly ip: string }
  | { readonly type: "failed"; readonly id: number; readonly code: VaultFailure }
  | { readonly type: "market_bin"; readonly buffer: ArrayBuffer; readonly timing?: MarketTiming };

export const APP_EVENT_TYPES: readonly string[] = ["key", "key_account", "seats", "session"];

const WITHDRAWN_KEY = /^[A-Za-z0-9_-]{16,64}$/;
const STOCK_SYMBOL = /^[0-9A-Z]{6}$/;
const INDEX_SYMBOL = /^IDX:[0-9]{3}$/;
const THEME_CODE = /^[A-Za-z0-9]{1,6}$/;
const KST_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const VENUES: ReadonlySet<string> = new Set<Venue>(["combined", "krx", "nxt"]);
const PERIOD_SET: ReadonlySet<string> = new Set<Period>(PERIODS);
const INVESTOR_UNITS: ReadonlySet<string> = new Set<InvestorUnit>(["amount", "shares"]);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isStockSymbol = (value: unknown): value is string => typeof value === "string" && STOCK_SYMBOL.test(value);
const isIndexSymbol = (value: unknown): value is string => typeof value === "string" && INDEX_SYMBOL.test(value);
const isVenue = (value: unknown): value is Venue => typeof value === "string" && VENUES.has(value);
const isPeriod = (value: unknown): value is Period => typeof value === "string" && PERIOD_SET.has(value);
const isInvestorUnit = (value: unknown): value is InvestorUnit => typeof value === "string" && INVESTOR_UNITS.has(value);
const isIntIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
const isNonNegInt = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function isValidKstDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = KST_DATE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function parseMarketQuery(raw: unknown): EngineMarketQuery | null {
  if (!isRecord(raw)) return null;
  switch (raw.type) {
    case "bars": {
      const { symbol, venue, period, before, limit, regularHours } = raw;
      if (!isPeriod(period) || !isIntIn(limit, 1, 1000)) return null;
      if (before !== null && (typeof before !== "number" || !Number.isSafeInteger(before))) return null;
      if (regularHours !== undefined && typeof regularHours !== "boolean") return null;
      let resolvedVenue: Venue | null;
      if (isStockSymbol(symbol)) {
        if (!isVenue(venue)) return null;
        resolvedVenue = venue;
      } else if (isIndexSymbol(symbol)) {
        if (venue !== null) return null;
        resolvedVenue = null;
      } else {
        return null;
      }
      return effectiveRegularHours(resolvedVenue, regularHours === true)
        ? { type: "bars", symbol, venue: resolvedVenue, period, before, limit, regularHours: true }
        : { type: "bars", symbol, venue: resolvedVenue, period, before, limit };
    }
    case "trades": {
      const { symbol, venue, limit, pages, minAmount } = raw;
      if (!isStockSymbol(symbol) || !isVenue(venue) || !isIntIn(limit, 1, 500) || !isIntIn(pages, 1, 30) || !isNonNegInt(minAmount)) return null;
      return { type: "trades", symbol, venue, limit, pages, minAmount };
    }
    case "order_book": {
      const { symbol, venue } = raw;
      if (!isStockSymbol(symbol) || !isVenue(venue)) return null;
      return { type: "order_book", symbol, venue };
    }
    case "day_summary": {
      const { symbol, venue } = raw;
      if (!isStockSymbol(symbol) || !isVenue(venue)) return null;
      return { type: "day_summary", symbol, venue };
    }
    case "krx_close": {
      const { symbol } = raw;
      if (!isStockSymbol(symbol)) return null;
      return { type: "krx_close", symbol };
    }
    case "fundamentals": {
      const { symbol } = raw;
      if (!isStockSymbol(symbol)) return null;
      return { type: "fundamentals", symbol };
    }
    case "program_trades": {
      const { symbol, pages, cursor } = raw;
      if (!isStockSymbol(symbol)) return null;
      if (pages !== null && !isIntIn(pages, 1, 30)) return null;
      if (cursor === undefined) return { type: "program_trades", symbol, pages };
      if (typeof cursor !== "string" || cursor.length === 0 || cursor.length > MAX_PROGRAM_CURSOR_LENGTH) return null;
      return { type: "program_trades", symbol, pages, cursor };
    }
    case "foreign_holdings": {
      const { symbol, from, to } = raw;
      if (!isStockSymbol(symbol) || !isValidKstDate(from) || !isValidKstDate(to) || from > to) return null;
      return { type: "foreign_holdings", symbol, from, to };
    }
    case "investor_net_shares": {
      const { symbol, from, to } = raw;
      if (!isStockSymbol(symbol) || !isValidKstDate(from) || !isValidKstDate(to) || from > to) return null;
      return { type: "investor_net_shares", symbol, from, to };
    }
    case "investor_days": {
      const { symbol, from, to, unit } = raw;
      if (!isStockSymbol(symbol) || !isValidKstDate(from) || !isValidKstDate(to) || from > to || !isInvestorUnit(unit)) return null;
      return { type: "investor_days", symbol, from, to, unit };
    }
    case "kiwoom_themes": {
      const { periodDays, venue } = raw;
      if (!isIntIn(periodDays, 1, 99) || !isVenue(venue)) return null;
      return { type: "kiwoom_themes", periodDays, venue };
    }
    case "kiwoom_theme_members": {
      const { code, periodDays, venue } = raw;
      if (typeof code !== "string" || !THEME_CODE.test(code) || !isIntIn(periodDays, 1, 99) || !isVenue(venue)) return null;
      return { type: "kiwoom_theme_members", code, periodDays, venue };
    }
    default:
      return null;
  }
}

export type ParsedAppPortMessage = AppToWorker | { readonly type: "unknown"; readonly id: number };

export function parseAppPortMessage(raw: unknown): ParsedAppPortMessage | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const { type, id, command, order, tClick, confirmHighValue, target, query, version, key } = raw as Record<string, unknown>;
  if (type === "bye") return { type: "bye" };
  if (type === "order_withdraw") return typeof key === "string" && WITHDRAWN_KEY.test(key) ? { type: "order_withdraw", key } : null;
  if (type === "order_ledger_heard") return typeof version === "number" && Number.isSafeInteger(version) && version >= 0 ? { type: "order_ledger_heard", version } : null;
  const hasId = typeof id === "number" && Number.isSafeInteger(id);
  const reject = (): ParsedAppPortMessage | null => (hasId ? { type: "unknown", id } : null);
  if (type === "command") {
    const parsed = parseEngineCommand(command);
    if (!parsed) return reject();
    return hasId ? { type: "command", id, command: parsed } : { type: "command", command: parsed };
  }
  if (!hasId) return null;
  if (type === "order") {
    const parsed = parseSignedOrder(order);
    if (!parsed) return { type: "unknown", id };
    if (tClick !== undefined && (typeof tClick !== "number" || !Number.isFinite(tClick))) return { type: "unknown", id };
    if (confirmHighValue !== undefined && typeof confirmHighValue !== "boolean") return { type: "unknown", id };
    return {
      type: "order",
      id,
      order: parsed,
      ...(tClick === undefined ? {} : { tClick }),
      ...(confirmHighValue === true ? { confirmHighValue: true } : {}),
    };
  }
  if (type === "query") {
    const parsedTarget = parseAccountTarget(target);
    const parsedQuery = parseAccountQuery(query);
    return parsedTarget && parsedQuery ? { type: "query", id, target: parsedTarget, query: parsedQuery } : { type: "unknown", id };
  }
  if (type === "market_query") {
    const parsed = parseMarketQuery(query);
    return parsed ? { type: "market_query", id, query: parsed } : { type: "unknown", id };
  }
  if (type === "market_query_cancel") return { type: "market_query_cancel", id };
  if (type === "public_ip") return { type: "public_ip", id };
  return { type: "unknown", id };
}
