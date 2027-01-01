import { isMinutePeriod, type MinutePeriod } from "../lib/symbol";
import type { CrosshairScope } from "../api/generated/CrosshairScope";
import type { Venue } from "../api/generated/Venue";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { UiState } from "../api/generated/UiState";
import { isVenue } from "../lib/venue";
import { DEFAULT_WATCH_COLUMNS, WATCH_COLUMNS, type WatchColumn } from "../lib/watchlist";
import { NO_HOTKEY_OVERRIDES, parseHotkeys, type HotkeyOverrides } from "../lib/hotkeys";
import { DEFAULT_DRAWING_PREFS, parseDrawingPrefs, type DrawingPrefs } from "../chart/drawings/prefs";
import { parseChartPeriodTemplates, type PeriodSettingsMap } from "../chart/settings";

import type { LayoutMode } from "../layout/modes";
import { DEFAULT_BROKER_PREFS, parseBrokerPrefs, type BrokerPrefs } from "../layout/windows/brokerPrefs";
import { NO_ORDER_ENTRIES, parseOrderEntries, type OrderEntries } from "../layout/windows/orderEntries";
import { DEFAULT_ORDER_SETTINGS, parseOrderSettings, type OrderSettings } from "../layout/windows/orderSettings";
import { DEFAULT_SOUND_PREFS, parseSoundPrefs, type SoundPrefs } from "./soundPrefs";
import { DEFAULT_TRADE_HIGHLIGHT, isValidThresholdWon, parseTradeHighlight, type TradeHighlight } from "../layout/windows/tradeHighlight";
import { DEFAULT_WHALE_MIN_WON, isWhaleMinWon, type WhaleMinWon } from "../layout/windows/whaleThreshold";
import { isMinAmountKey, minAmountWon } from "../feed/tradeTape";
import { NO_JOURNAL_RULES, parseStoredJournalRules, type StoredJournalRules } from "./journalRules";
import { parseStoredJournalTags, type StoredJournalTags } from "./journalTags";

export type Theme = UiState["theme"];

export type ReplayFutureBarsMode = "dim" | "hide";

export const DEFAULT_REPLAY_FUTURE_BARS: ReplayFutureBarsMode = "dim";

export type CrosshairSyncPref = Readonly<{
  enabled: boolean;
  scope: CrosshairScope;
}>;

export const DEFAULT_CROSSHAIR_SYNC: CrosshairSyncPref = { enabled: true, scope: "all" };

export const MAX_RECENT = 10;


export interface UiPrefs {
  lastLayoutId: string | null;
  theme: Theme;
  recentSymbols: SymbolCode[];
  watchColumns: readonly WatchColumn[];
  drawing: DrawingPrefs;
  lastMinute: MinutePeriod;
  placementMode: LayoutMode;
  venue: Venue;
  orderSettings: OrderSettings;
  orderEntries: OrderEntries;
  hotkeys: HotkeyOverrides;
  bookReplay: boolean;
  replayFutureBars: ReplayFutureBarsMode;
  brokers: BrokerPrefs;
  chartPeriodTemplates: PeriodSettingsMap;
  tradeHighlight: TradeHighlight;
  tradesMinWon: number;
  whaleMinWon: WhaleMinWon;
  keepDateOnPeriodChange: boolean;
  crosshairSync: CrosshairSyncPref;
  sounds: SoundPrefs;
  journalRules: StoredJournalRules;
  journalTags: StoredJournalTags | null;
  helpTips: boolean;
  releaseNews: boolean;
}

export type UiExtra = Record<string, unknown>;

export const DEFAULT_UI_PREFS: UiPrefs = {
  lastLayoutId: null,
  theme: "dark",
  recentSymbols: [],
  watchColumns: DEFAULT_WATCH_COLUMNS,
  drawing: DEFAULT_DRAWING_PREFS,
  lastMinute: "3m",
  placementMode: "canvas",
  venue: "combined",
  orderSettings: DEFAULT_ORDER_SETTINGS,
  orderEntries: NO_ORDER_ENTRIES,
  hotkeys: NO_HOTKEY_OVERRIDES,
  bookReplay: false,
  replayFutureBars: DEFAULT_REPLAY_FUTURE_BARS,
  brokers: DEFAULT_BROKER_PREFS,
  chartPeriodTemplates: {},
  tradeHighlight: DEFAULT_TRADE_HIGHLIGHT,
  tradesMinWon: 0,
  whaleMinWon: DEFAULT_WHALE_MIN_WON,
  keepDateOnPeriodChange: false,
  crosshairSync: DEFAULT_CROSSHAIR_SYNC,
  sounds: DEFAULT_SOUND_PREFS,
  journalRules: NO_JOURNAL_RULES,
  journalTags: null,
  helpTips: true,
  releaseNews: true,
};

const isCrosshairScope = (x: unknown): x is CrosshairScope => x === "all" || x === "symbol" || x === "link";
const isCrosshairSyncPref = (x: unknown): x is CrosshairSyncPref =>
  typeof x === "object"
  && x !== null
  && !Array.isArray(x)
  && typeof (x as Record<string, unknown>).enabled === "boolean"
  && isCrosshairScope((x as Record<string, unknown>).scope);

const isStringArray = (x: unknown): x is string[] => Array.isArray(x) && x.every((s) => typeof s === "string");
const isColumns = (x: unknown): x is WatchColumn[] =>
  Array.isArray(x) && x.every((c) => (WATCH_COLUMNS as readonly unknown[]).includes(c)) && new Set(x).size === x.length;

const isValidTradesMinWon = (x: unknown): x is number => x === 0 || isValidThresholdWon(x);

export function parseUiState(raw: unknown): { prefs: UiPrefs; extra: UiExtra } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    console.warn("UiState가 객체가 아니어서 기본값으로 엽니다", raw);
    return { prefs: DEFAULT_UI_PREFS, extra: {} };
  }
  const { rightPanel: _rightPanel, panelWidth: _panelWidth, rightPanelWidth: _rightPanelWidth, lastLayoutId, theme, watchCollapsed: _watchCollapsed, recentSymbols, activeWatchlistId: _activeWatchlistId, mergedWatchLists: _mergedWatchLists, watchColumns, drawing, lastMinute, pinnedMinutes: _pinnedMinutes, collapsedWatchGroups: _collapsedWatchGroups, indicatorWindow: _indicatorWindow, layoutMode: _layoutMode, placementMode, venue, orderSettings, orderEntries, hotkeys, pageLink: _pageLink, bookReplay, replayFutureBars, brokers, chartPeriodTemplates, tradeHighlight, tradesMinAmount, tradesMinWon, whaleMinWon, keepDateOnPeriodChange, crosshairSync, sounds, journalRules, journalTags, helpTips, releaseNews, coach: _coach, revision: _revision, ...extra } = raw as Record<string, unknown>;
  const bad: string[] = [];
  const pick = <T>(key: string, value: unknown, ok: (x: unknown) => x is T, fallback: T, missingOk = false): T => {
    if (ok(value)) return value;
    if (!(missingOk && value === undefined)) bad.push(key);
    return fallback;
  };
  const parseTradesMinWon = (): number => {
    if (tradesMinWon !== undefined) return pick("tradesMinWon", tradesMinWon, isValidTradesMinWon, DEFAULT_UI_PREFS.tradesMinWon);
    if (tradesMinAmount !== undefined) {
      if (isMinAmountKey(tradesMinAmount)) return minAmountWon(tradesMinAmount);
      bad.push("tradesMinAmount");
    }
    return DEFAULT_UI_PREFS.tradesMinWon;
  };
  pick("theme", theme, (x): x is Theme => x === "dark" || x === "light", DEFAULT_UI_PREFS.theme);
  const parsedHotkeys = parseHotkeys(hotkeys);
  if (!parsedHotkeys.clean) bad.push("hotkeys");
  const parsedChartPeriodTemplates = parseChartPeriodTemplates(chartPeriodTemplates);
  if (!parsedChartPeriodTemplates.clean) bad.push("chartPeriodTemplates");
  const parsedJournalRules = parseStoredJournalRules(journalRules);
  if (!parsedJournalRules.clean) bad.push("journalRules");
  const parsedJournalTags = parseStoredJournalTags(journalTags);
  if (!parsedJournalTags.clean) bad.push("journalTags");
  const prefs: UiPrefs = {
    journalRules: parsedJournalRules.rules,
    journalTags: parsedJournalTags.tags,
    lastLayoutId: pick("lastLayoutId", lastLayoutId, (x): x is string | null => x === null || typeof x === "string", null),
    theme: "dark",
    recentSymbols: pick("recentSymbols", recentSymbols, isStringArray, [], true).slice(0, MAX_RECENT),
    watchColumns: pick("watchColumns", watchColumns, isColumns, DEFAULT_WATCH_COLUMNS, true),
    drawing: parseDrawingPrefs(drawing),
    placementMode: pick("placementMode", placementMode, (x): x is LayoutMode => x === "dock" || x === "canvas", DEFAULT_UI_PREFS.placementMode, true),
    venue: pick("venue", venue, (x): x is Venue => typeof x === "string" && isVenue(x), DEFAULT_UI_PREFS.venue, true),
    orderSettings: parseOrderSettings(orderSettings),
    orderEntries: parseOrderEntries(orderEntries),
    hotkeys: parsedHotkeys.hotkeys,
    bookReplay: pick("bookReplay", bookReplay, (x): x is boolean => typeof x === "boolean", DEFAULT_UI_PREFS.bookReplay, true),
    replayFutureBars: pick(
      "replayFutureBars",
      replayFutureBars,
      (x): x is ReplayFutureBarsMode => x === "dim" || x === "hide",
      DEFAULT_REPLAY_FUTURE_BARS,
      true,
    ),
    brokers: parseBrokerPrefs(brokers),
    chartPeriodTemplates: parsedChartPeriodTemplates.templates,
    tradeHighlight: parseTradeHighlight(tradeHighlight),
    tradesMinWon: parseTradesMinWon(),
    whaleMinWon: pick("whaleMinWon", whaleMinWon, isWhaleMinWon, DEFAULT_WHALE_MIN_WON, true),
    keepDateOnPeriodChange: pick("keepDateOnPeriodChange", keepDateOnPeriodChange, (x): x is boolean => typeof x === "boolean", DEFAULT_UI_PREFS.keepDateOnPeriodChange, true),
    crosshairSync: pick("crosshairSync", crosshairSync, isCrosshairSyncPref, DEFAULT_CROSSHAIR_SYNC, true),
    sounds: parseSoundPrefs(sounds),
    helpTips: pick("helpTips", helpTips, (x): x is boolean => typeof x === "boolean", DEFAULT_UI_PREFS.helpTips, true),
    releaseNews: pick("releaseNews", releaseNews, (x): x is boolean => typeof x === "boolean", DEFAULT_UI_PREFS.releaseNews, true),
    lastMinute: pick("lastMinute", lastMinute, (x): x is MinutePeriod => typeof x === "string" && isMinutePeriod(x), DEFAULT_UI_PREFS.lastMinute, true),
  };
  if (bad.length) console.warn(`UiState의 ${bad.join(", ")} 값이 틀려 기본값으로 엽니다`, raw);
  return { prefs, extra };
}

export function toUiState(prefs: UiPrefs, extra: UiExtra): Omit<UiState, "revision"> {
  return { ...extra, ...prefs };
}
