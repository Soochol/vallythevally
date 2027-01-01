import { create } from "zustand";
import { isHeldId } from "./heldTrades";
import { defaultPeriodGrain, nextDrillGrain, todayKstIso } from "./journalEngine";
import { openingGrain, periodAtToday, periodStepped, unitAnchorOf } from "./pickedPeriod";
import { demoIncomePeriod, openingIncomePeriod, type IncomePeriod } from "./income/incomeModel";
import type { DayRange } from "../../journal/realizedSales";
import { followNotesOfOtherTabs, loadJournalNotes, saveJournalNotes } from "./journalNotes";
import {
  DEFAULT_PERIOD_OPTIONAL_COLS,
  EMPTY_FILTERS,
  JOURNAL_TFS,
  type JournalDistMode,
  type JournalFilterKey,
  type JournalFilters,
  type JournalNote,
  type JournalPeriod,
  type JournalPeriodGrain,
  type JournalPeriodType,
  type JournalQuickFilter,
  type JournalSelection,
  type JournalSort,
  type JournalTf,
  type PeriodDrillEntry,
  type PeriodOptionalColumn,
  type PeriodSortKey,
} from "./journalTypes";

export const JOURNAL_TF_STORAGE_KEY = "vally.journal.tf.v1";

export function parseJournalTf(raw: unknown): JournalTf | null {
  if (typeof raw !== "string") return null;
  return JOURNAL_TFS.find((entry) => entry.tf === raw)?.tf ?? null;
}

export function loadJournalTf(): JournalTf | null {
  try {
    return parseJournalTf(globalThis.localStorage?.getItem(JOURNAL_TF_STORAGE_KEY) ?? null);
  } catch {
    return null;
  }
}

export function saveJournalTf(tf: JournalTf | null): void {
  try {
    if (tf === null) globalThis.localStorage?.removeItem(JOURNAL_TF_STORAGE_KEY);
    else globalThis.localStorage?.setItem(JOURNAL_TF_STORAGE_KEY, tf);
  } catch {}
}

interface JournalStoreState {
  period: JournalPeriod;
  anchorTouched: boolean;
  periodPicked: boolean;
  afterCost: boolean;
  filters: JournalFilters;
  income: IncomePeriod;
  incomePicked: boolean;
  incomeHeld: boolean;
  rulesRange: DayRange | null;
  periodGrain: JournalPeriodGrain;
  periodDrillStack: readonly PeriodDrillEntry[];
  periodSortKey: PeriodSortKey;
  periodSortDir: 1 | -1;
  periodShowEmpty: boolean;
  periodOptionalCols: readonly PeriodOptionalColumn[];
  periodCollapsed: boolean;
  distMode: JournalDistMode;
  sort: JournalSort;
  sortDir: 1 | -1;
  quick: JournalQuickFilter;
  selection: JournalSelection | null;
  tf: JournalTf | null;
  demoMode: boolean;
  patternRequested: boolean;
  notes: Record<string, JournalNote>;

  setPeriodType: (type: JournalPeriodType) => void;
  openDefaultPeriod: (type: JournalPeriodType) => void;
  keepPeriod: () => void;
  setPeriod: (period: JournalPeriod) => void;
  syncInitialAnchor: (day: string) => void;
  stepPeriod: (dir: -1 | 1, today: string) => void;
  jumpToday: (today: string) => void;
  toggleAfterCost: () => void;
  toggleFilter: <K extends JournalFilterKey>(key: K, value: NonNullable<JournalFilters[K]>) => void;
  setFilter: <K extends JournalFilterKey>(key: K, value: JournalFilters[K]) => void;
  clearFilter: (key: JournalFilterKey | "*") => void;
  setIncome: (income: IncomePeriod) => void;
  openIncomeMonth: (day: string) => void;
  returnIncomeToThisMonth: () => void;
  setIncomeHeld: (held: boolean) => void;
  setRulesRange: (range: DayRange) => void;
  setPeriodGrain: (grain: JournalPeriodGrain) => void;
  drillPeriodRow: (anchorDay: string) => void;
  popPeriodDrillTo: (index: number) => void;
  popPeriodDrillOne: () => void;
  togglePeriodSort: (key: PeriodSortKey) => void;
  togglePeriodOptionalCol: (col: PeriodOptionalColumn) => void;
  togglePeriodShowEmpty: () => void;
  togglePeriodCollapsed: () => void;
  setDistMode: (distMode: JournalDistMode) => void;
  setSort: (sort: JournalSort) => void;
  resetSort: () => void;
  setQuick: (quick: JournalQuickFilter) => void;
  selectTrade: (id: string | null) => void;
  selectGroup: (key: string) => void;
  selectSymbol: (code: string, held: boolean) => void;
  setTf: (tf: JournalTf | null) => void;
  setDemoMode: (on: boolean) => void;
  requestPatterns: () => void;
  saveMemo: (tradeId: string, memo: string, fallbackTags: readonly string[]) => void;
  toggleTradeTag: (tradeId: string, tag: string, fallbackMemo: string, fallbackTags: readonly string[]) => void;
}

const withoutHeld = (selection: JournalStoreState["selection"]): JournalStoreState["selection"] =>
  (selection?.kind === "trade" && isHeldId(selection.id)) || (selection?.kind === "symbol" && selection.held) ? null : selection;

export const useJournalStore = create<JournalStoreState>((set) => ({
  period: { type: "week", anchor: todayKstIso() },
  anchorTouched: false,
  periodPicked: false,
  afterCost: true,
  filters: EMPTY_FILTERS,
  income: openingIncomePeriod(todayKstIso()),
  incomePicked: false,
  incomeHeld: false,
  rulesRange: null,
  periodGrain: "day",
  periodDrillStack: [],
  periodSortKey: "time",
  periodSortDir: -1,
  periodShowEmpty: false,
  periodOptionalCols: DEFAULT_PERIOD_OPTIONAL_COLS,
  periodCollapsed: false,
  distMode: "hold",
  sort: "time",
  sortDir: -1,
  quick: "all",
  selection: null,
  tf: loadJournalTf(),
  demoMode: false,
  patternRequested: false,
  notes: loadJournalNotes(),

  setPeriodType: (type) =>
    set((s) => ({
      selection: withoutHeld(s.selection),
      period: { type, anchor: unitAnchorOf(s.period) },
      periodPicked: true,
      filters: { ...s.filters, day: null },
      periodGrain: defaultPeriodGrain(type),
      periodDrillStack: [],
    })),

  openDefaultPeriod: (type) =>
    set((s) =>
      s.periodPicked || s.period.type === type || Object.values(s.filters).some((value) => value !== null)
        ? s
        : { selection: null, period: { type, anchor: s.period.anchor }, periodGrain: defaultPeriodGrain(type), periodDrillStack: [] },
    ),

  keepPeriod: () => set({ periodPicked: true }),

  setPeriod: (period) =>
    set((s) => ({
      selection: withoutHeld(s.selection),
      filters: { ...s.filters, day: null },
      period,
      anchorTouched: true,
      periodPicked: true,
      periodGrain: openingGrain(period),
      periodDrillStack: [],
    })),

  syncInitialAnchor: (day) =>
    set((s) =>
      s.anchorTouched || day === "" || s.period.type === "range" || s.period.anchor === day
        ? s
        : { period: { type: s.period.type, anchor: day } },
    ),

  stepPeriod: (dir, today) =>
    set((s) => ({
      selection: withoutHeld(s.selection),
      period: periodStepped(s.period, dir, today),
      filters: { ...s.filters, day: null },
      anchorTouched: true,
      periodPicked: true,
      periodDrillStack: [],
    })),

  jumpToday: (today) =>
    set((s) => ({
      selection: withoutHeld(s.selection),
      period: periodAtToday(s.period, today),
      filters: { ...s.filters, day: null },
      anchorTouched: true,
      periodPicked: true,
      periodDrillStack: [],
    })),

  toggleAfterCost: () => set((s) => ({ afterCost: !s.afterCost })),

  toggleFilter: (key, value) =>
    set((s) => ({
      filters: { ...s.filters, [key]: s.filters[key] === value ? null : value },
    })),

  setFilter: (key, value) =>
    set((s) => ({
      filters: { ...s.filters, [key]: value },
    })),

  clearFilter: (key) =>
    set((s) =>
      key === "*"
        ? { filters: EMPTY_FILTERS, quick: "all" }
        : { filters: { ...s.filters, [key]: null } },
    ),

  setIncome: (income) => set({ income, incomePicked: true }),
  openIncomeMonth: (day) => set((s) => (s.incomePicked ? s : { income: openingIncomePeriod(day) })),
  returnIncomeToThisMonth: () => set((s) => (s.incomePicked ? s : { income: openingIncomePeriod(todayKstIso()) })),
  setIncomeHeld: (incomeHeld) => set({ incomeHeld }),
  setRulesRange: (rulesRange) => set({ rulesRange }),
  setPeriodGrain: (periodGrain) => set({ periodGrain }),

  drillPeriodRow: (anchorDay) =>
    set((s) => {
      const nextGrain = nextDrillGrain(s.periodGrain);
      if (nextGrain === null) return s;
      return {
        periodDrillStack: [...s.periodDrillStack, { period: s.period, grain: s.periodGrain }],
        period: { type: s.periodGrain, anchor: anchorDay },
        anchorTouched: true,
        periodPicked: true,
        periodGrain: nextGrain,
        periodSortKey: "time",
        periodSortDir: -1,
      };
    }),

  popPeriodDrillTo: (index) =>
    set((s) => {
      const target = s.periodDrillStack[index];
      if (target === undefined) return s;
      return {
        periodDrillStack: s.periodDrillStack.slice(0, index),
        period: target.period,
        periodGrain: target.grain,
        periodSortKey: "time",
        periodSortDir: -1,
      };
    }),

  popPeriodDrillOne: () =>
    set((s) => {
      if (s.periodDrillStack.length === 0) return s;
      const lastIdx = s.periodDrillStack.length - 1;
      const target = s.periodDrillStack[lastIdx]!;
      return {
        periodDrillStack: s.periodDrillStack.slice(0, lastIdx),
        period: target.period,
        periodGrain: target.grain,
        periodSortKey: "time",
        periodSortDir: -1,
      };
    }),

  togglePeriodSort: (key) =>
    set((s) =>
      s.periodSortKey === key
        ? { periodSortDir: s.periodSortDir === -1 ? 1 : -1 }
        : { periodSortKey: key, periodSortDir: -1 },
    ),

  togglePeriodOptionalCol: (col) =>
    set((s) => ({
      periodOptionalCols: s.periodOptionalCols.includes(col)
        ? s.periodOptionalCols.filter((c) => c !== col)
        : [...s.periodOptionalCols, col],
    })),

  togglePeriodShowEmpty: () => set((s) => ({ periodShowEmpty: !s.periodShowEmpty })),
  togglePeriodCollapsed: () => set((s) => ({ periodCollapsed: !s.periodCollapsed })),

  setDistMode: (distMode) => set({ distMode }),
  setSort: (sort) =>
    set((s) => (s.sort === sort ? { sortDir: s.sortDir === -1 ? 1 : -1 } : { sort, sortDir: -1 })),
  resetSort: () => set({ sort: "time", sortDir: -1 }),
  setQuick: (quick) => set({ quick }),
  selectTrade: (id) => set({ selection: id === null ? null : { kind: "trade", id } }),
  selectGroup: (key) => set({ selection: { kind: "group", key } }),
  selectSymbol: (code, held) => set({ selection: { kind: "symbol", code, held } }),
  setTf: (tf) => {
    saveJournalTf(tf);
    set({ tf });
  },
  setDemoMode: (demoMode) => set({ demoMode, selection: null, incomePicked: false, income: (demoMode ? demoIncomePeriod : openingIncomePeriod)(todayKstIso()) }),

  requestPatterns: () => set((s) => (s.patternRequested ? s : { patternRequested: true })),

  saveMemo: (tradeId, memo, fallbackTags) =>
    set((s) => {
      const prev = s.notes[tradeId];
      const next = { ...s.notes, [tradeId]: { memo, tags: prev?.tags ?? fallbackTags } };
      saveJournalNotes(next);
      return { notes: next };
    }),

  toggleTradeTag: (tradeId, tag, fallbackMemo, fallbackTags) =>
    set((s) => {
      const prev = s.notes[tradeId];
      const current = new Set(prev?.tags ?? fallbackTags);
      if (current.has(tag)) current.delete(tag);
      else current.add(tag);
      const next = {
        ...s.notes,
        [tradeId]: { memo: prev?.memo ?? fallbackMemo, tags: [...current] },
      };
      saveJournalNotes(next);
      return { notes: next };
    }),
}));

followNotesOfOtherTabs((notes) => useJournalStore.setState({ notes }));
