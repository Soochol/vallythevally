import { useSyncExternalStore } from "react";
import { create } from "zustand";
import type { Venue } from "../api/generated/Venue";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { LayoutMode } from "../layout/modes";
import type { MinutePeriod } from "../lib/symbol";
import { toggledWatchColumns, type WatchColumn } from "../lib/watchlist";
import type { DrawingPrefs } from "../chart/drawings/prefs";
import { type PeriodChartSettings, type PeriodProfile, samePeriodSettings } from "../chart/settings";
import { actualKeys, type ActionKeys, type HotkeyOverrides } from "../lib/hotkeys";
import { type BrokerPrefs, mergeBrokerPrefs } from "../layout/windows/brokerPrefs";
import { type OrderEntries, type OrderEntry, orderEntryKey, withOrderEntry } from "../layout/windows/orderEntries";
import type { SoundPrefs } from "../persist/soundPrefs";
import { resolveLadderDensity, type OrderSettings } from "../layout/windows/orderSettings";
import { activeThresholdWon, isValidThresholdWon, presetOf, sameTradeHighlight, type TradeHighlight } from "../layout/windows/tradeHighlight";
import type { WhaleMinWon } from "../layout/windows/whaleThreshold";
import { appliedDensity, DEFAULT_DENSITY, subscribeDensity, type Density } from "../persist/density";
import { type CrosshairSyncPref, DEFAULT_UI_PREFS, MAX_RECENT, type ReplayFutureBarsMode, type Theme, type UiExtra, type UiPrefs } from "../persist/uiState";
import type { StoredJournalRules } from "../persist/journalRules";
import type { StoredJournalTags } from "../persist/journalTags";
import { usePeeked } from "./settingsPeek";
import { registerWindowReclaim } from "./windowReclaim";

interface UiStore {
  prefs: UiPrefs;
  extra: UiExtra;
  revision: number;
  lastCustomHighlightWon: number | null;
  lastCustomMinWon: number | null;
  load(prefs: UiPrefs, extra: UiExtra): void;
  setLastMinute(period: MinutePeriod): void;
  pushRecent(code: SymbolCode): void;
  clearRecent(): void;
  setLastLayoutId(id: string): void;
  toggleWatchColumn(column: WatchColumn): void;
  setDrawingPrefs(patch: Partial<DrawingPrefs>): void;
  setPlacementMode(mode: LayoutMode): void;
  setVenue(venue: Venue): void;
  setOrderSettings(settings: OrderSettings): void;
  setSounds(change: (sounds: SoundPrefs) => SoundPrefs): void;
  rememberOrderEntry(key: string, entry: OrderEntry): void;
  takeOrderWindow(layoutId: string, window: string): OrderEntries;
  restoreOrderWindow(layoutId: string, window: string, entries: OrderEntries): void;
  setHotkeys(hotkeys: HotkeyOverrides): void;
  setBookReplay(enabled: boolean): void;
  setHelpTips(enabled: boolean): void;
  setReleaseNews(enabled: boolean): void;
  setReplayFutureBars(mode: ReplayFutureBarsMode): void;
  setBrokerPrefs(patch: Partial<BrokerPrefs>): void;
  setChartPeriodTemplate(profile: PeriodProfile, settings: PeriodChartSettings | undefined): void;
  setTradeHighlight(highlight: TradeHighlight): void;
  setTradesMinWon(won: number): void;
  setWhaleMinWon(minWon: WhaleMinWon): void;
  setKeepDateOnPeriodChange(enabled: boolean): void;
  setCrosshairSync(sync: CrosshairSyncPref): void;
  setJournalRules(rules: StoredJournalRules): void;
  setJournalTags(tags: StoredJournalTags): void;
}

const withEntryAt = (entries: OrderEntries, [key, entry]: readonly [string, OrderEntry]): OrderEntries => withOrderEntry(entries, key, entry);

const customHighlightWonOf = (highlight: TradeHighlight): number | null =>
  presetOf(highlight.thresholdWon) === "custom" ? highlight.thresholdWon : null;

const customMinWonOf = (won: number): number | null =>
  won > 0 && presetOf(won) === "custom" ? won : null;

export const useUiStore = create<UiStore>()((set, get) => {
  const edit = (f: (p: UiPrefs) => UiPrefs) =>
    set((s) => {
      const prefs = f(s.prefs);
      return prefs === s.prefs ? s : { prefs, revision: s.revision + 1 };
    });
  return {
    prefs: DEFAULT_UI_PREFS,
    extra: {},
    revision: 0,
    lastCustomHighlightWon: customHighlightWonOf(DEFAULT_UI_PREFS.tradeHighlight),
    lastCustomMinWon: customMinWonOf(DEFAULT_UI_PREFS.tradesMinWon),
    load: (prefs, extra) => set({
      prefs,
      extra,
      lastCustomHighlightWon: customHighlightWonOf(prefs.tradeHighlight),
      lastCustomMinWon: customMinWonOf(prefs.tradesMinWon),
    }),
    setLastMinute: (lastMinute) => edit((p) => (p.lastMinute === lastMinute ? p : { ...p, lastMinute })),
    pushRecent: (code) =>
      edit((p) =>
        p.recentSymbols[0] === code
          ? p
          : { ...p, recentSymbols: [code, ...p.recentSymbols.filter((c) => c !== code)].slice(0, MAX_RECENT) },
      ),
    clearRecent: () => edit((p) => (p.recentSymbols.length === 0 ? p : { ...p, recentSymbols: [] })),
    setLastLayoutId: (id) => edit((p) => (p.lastLayoutId === id ? p : { ...p, lastLayoutId: id })),
    setPlacementMode: (placementMode) => edit((p) => (p.placementMode === placementMode ? p : { ...p, placementMode })),
    setSounds: (change) => edit((p) => {
      const sounds = change(p.sounds);
      return p.sounds === sounds ? p : { ...p, sounds };
    }),
    setOrderSettings: (orderSettings) => edit((p) => (p.orderSettings === orderSettings ? p : { ...p, orderSettings })),
    rememberOrderEntry: (key, entry) => edit((p) => ({ ...p, orderEntries: withOrderEntry(p.orderEntries, key, entry) })),
    takeOrderWindow: (layoutId, window) => {
      const windowPrefix = orderEntryKey(layoutId, window, "");
      const taken = Object.entries(get().prefs.orderEntries).filter(([key]) => key.startsWith(windowPrefix));
      edit((p) => (taken.length === 0 ? p : { ...p, orderEntries: Object.fromEntries(Object.entries(p.orderEntries).filter(([key]) => !key.startsWith(windowPrefix))) }));
      return Object.fromEntries(taken);
    },
    restoreOrderWindow: (layoutId, window, entries) =>
      edit((p) => {
        const windowPrefix = orderEntryKey(layoutId, window, "");
        const others = Object.entries(p.orderEntries).filter(([key]) => !key.startsWith(windowPrefix));
        if (others.length === Object.keys(p.orderEntries).length && Object.keys(entries).length === 0) return p;
        return { ...p, orderEntries: Object.entries(entries).reduce(withEntryAt, Object.fromEntries(others)) };
      }),
    setHotkeys: (hotkeys) => edit((p) => (p.hotkeys === hotkeys ? p : { ...p, hotkeys })),
    setHelpTips: (helpTips) => edit((p) => (p.helpTips === helpTips ? p : { ...p, helpTips })),
    setReleaseNews: (releaseNews) => edit((p) => (p.releaseNews === releaseNews ? p : { ...p, releaseNews })),
    setBookReplay: (bookReplay) => edit((p) => (p.bookReplay === bookReplay ? p : { ...p, bookReplay })),
    setReplayFutureBars: (replayFutureBars) => edit((p) => (p.replayFutureBars === replayFutureBars ? p : { ...p, replayFutureBars })),
    setBrokerPrefs: (patch) =>
      edit((p) => {
        const brokers = mergeBrokerPrefs(p.brokers, patch);
        return brokers === p.brokers ? p : { ...p, brokers };
      }),
    setChartPeriodTemplate: (profile, settings) =>
      edit((p) => {
        const current = p.chartPeriodTemplates[profile];
        if (settings === undefined) {
          if (current === undefined) return p;
          const next = { ...p.chartPeriodTemplates };
          delete next[profile];
          return { ...p, chartPeriodTemplates: next };
        }
        if (current !== undefined && samePeriodSettings(current, settings)) return p;
        return { ...p, chartPeriodTemplates: { ...p.chartPeriodTemplates, [profile]: structuredClone(settings) } };
      }),
    setTradeHighlight: (tradeHighlight) =>
      set((s) => {
        if (!isValidThresholdWon(tradeHighlight.thresholdWon)) return s;
        const lastCustomHighlightWon = customHighlightWonOf(tradeHighlight) ?? s.lastCustomHighlightWon;
        if (sameTradeHighlight(s.prefs.tradeHighlight, tradeHighlight)) {
          return lastCustomHighlightWon === s.lastCustomHighlightWon ? s : { lastCustomHighlightWon };
        }
        return {
          prefs: { ...s.prefs, tradeHighlight },
          revision: s.revision + 1,
          lastCustomHighlightWon,
        };
      }),
    setTradesMinWon: (won) =>
      set((s) => {
        if (won !== 0 && !isValidThresholdWon(won)) return s;
        const lastCustomMinWon = customMinWonOf(won) ?? s.lastCustomMinWon;
        if (s.prefs.tradesMinWon === won) {
          return lastCustomMinWon === s.lastCustomMinWon ? s : { lastCustomMinWon };
        }
        return {
          prefs: { ...s.prefs, tradesMinWon: won },
          revision: s.revision + 1,
          lastCustomMinWon,
        };
      }),
    setWhaleMinWon: (whaleMinWon) => edit((p) => (p.whaleMinWon === whaleMinWon ? p : { ...p, whaleMinWon })),
    setKeepDateOnPeriodChange: (keepDateOnPeriodChange) =>
      edit((p) => (p.keepDateOnPeriodChange === keepDateOnPeriodChange ? p : { ...p, keepDateOnPeriodChange })),
    setCrosshairSync: (crosshairSync) =>
      edit((p) => (p.crosshairSync.enabled === crosshairSync.enabled && p.crosshairSync.scope === crosshairSync.scope ? p : { ...p, crosshairSync })),
    setJournalRules: (journalRules) => edit((p) => (p.journalRules === journalRules ? p : { ...p, journalRules })),
    setJournalTags: (journalTags) => edit((p) => (p.journalTags === journalTags ? p : { ...p, journalTags })),
    setVenue: (venue) => edit((p) => (p.venue === venue ? p : { ...p, venue })),
    setDrawingPrefs: (patch) => edit((p) => ({ ...p, drawing: { ...p.drawing, ...patch } })),
    toggleWatchColumn: (column) =>
      edit((p) => ({
        ...p,
        watchColumns: toggledWatchColumns(p.watchColumns, column),
      })),
  };
});

registerWindowReclaim<OrderEntries>({
  empty: () => ({}),
  take: (layoutId, windowId) => useUiStore.getState().takeOrderWindow(layoutId, windowId),
  restore: (layoutId, windowId, entries) => useUiStore.getState().restoreOrderWindow(layoutId, windowId, entries),
});

export const useVenue = (): Venue => useUiStore((s) => s.prefs.venue);

export const useBrokerPrefs = (): BrokerPrefs => useUiStore((s) => s.prefs.brokers);

export const useTheme = (): Theme => useUiStore((s) => s.prefs.theme);

export const useOrderSettings = (): OrderSettings => useUiStore((s) => s.prefs.orderSettings);

export const useDensity = (): Density =>
  useSyncExternalStore(subscribeDensity, () => appliedDensity(), () => DEFAULT_DENSITY);

export const useLadderDensity = (): Density => {
  const spacing = useOrderSettings().ladderDensity;
  const density = useDensity();
  return resolveLadderDensity(spacing, density);
};

export const ladderDensity = (): Density =>
  resolveLadderDensity(useUiStore.getState().prefs.orderSettings.ladderDensity, appliedDensity());

export const useActionKeys = (): ActionKeys => actualKeys(useUiStore((s) => s.prefs.hotkeys));

export const currentActionKeys = (): ActionKeys => actualKeys(useUiStore.getState().prefs.hotkeys);

export const useTradeHighlight = (): TradeHighlight => useUiStore((s) => s.prefs.tradeHighlight);

export const useTradeHighlightThreshold = (): number | null => activeThresholdWon(usePeeked("tradeHighlight", useTradeHighlight()));

export const useLastCustomHighlightWon = (): number | null => useUiStore((s) => s.lastCustomHighlightWon);

export const useTradesMinWon = (): number => useUiStore((s) => s.prefs.tradesMinWon);

export const useWhaleMinWon = (): WhaleMinWon => useUiStore((s) => s.prefs.whaleMinWon);

export const useLastCustomMinWon = (): number | null => useUiStore((s) => s.lastCustomMinWon);

export const useKeepDateOnPeriodChange = (): boolean => useUiStore((s) => s.prefs.keepDateOnPeriodChange);

export const useCrosshairSync = (): CrosshairSyncPref => useUiStore((s) => s.prefs.crosshairSync);

export const useReplayFutureBars = (): ReplayFutureBarsMode => useUiStore((s) => s.prefs.replayFutureBars);
