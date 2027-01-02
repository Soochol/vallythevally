import { useMemo } from "react";
import { create } from "zustand";
import { NO_JOURNAL_RULES, type StoredJournalRule, type StoredJournalRules } from "../../../persist/journalRules";
import { useUiStore } from "../../../stores/ui";
import { covers, MAX_JOURNAL_RULES, merged, readRules, sameSpec, without, type JournalRule, type RuleSpec } from "./ruleModel";

const BEFORE_EVERY_TRADE = 0;
const useDemoRules = create<{ rules: StoredJournalRules }>()(() => ({ rules: NO_JOURNAL_RULES }));

export const resetDemoRules = (): void => useDemoRules.setState({ rules: NO_JOURNAL_RULES });

export interface RemovedRule {
  readonly entry: StoredJournalRule;
  readonly index: number;
}

export interface JournalRules {
  readonly rules: readonly JournalRule[];
  readonly full: boolean;
  readonly add: (spec: RuleSpec) => string | null;
  readonly change: (id: string, spec: RuleSpec) => void;
  readonly place: (spec: RuleSpec) => void;
  readonly withdraw: (spec: RuleSpec) => RemovedRule | null;
  readonly remove: (id: string) => RemovedRule | null;
  readonly restore: (removed: RemovedRule) => void;
}

const isFull = (stored: StoredJournalRules): boolean => stored.filter(({ on }) => on).length >= MAX_JOURNAL_RULES;

const newRuleId = () => `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function ruleActions(read: () => StoredJournalRules, write: (rules: StoredJournalRules) => void, now: () => number) {
  const add = (spec: RuleSpec): string | null => {
    const same = readRules(read()).find((rule) => sameSpec(rule, spec));
    if (same !== undefined) return same.id;
    if (isFull(read())) return null;
    const id = newRuleId();
    write([...read(), { ...spec, id, on: true, since: now() }]);
    return id;
  };
  const change = (id: string, spec: RuleSpec) => {
    const held = readRules(read()).find((rule) => rule.id === id);
    if (held !== undefined && sameSpec(held, spec)) return;
    write(read().map((entry) => (entry.id === id ? { ...spec, id, on: true, since: now() } : entry)));
  };
  const remove = (id: string): RemovedRule | null => {
    const index = read().findIndex((entry) => entry.id === id);
    const entry = read()[index];
    if (entry === undefined) return null;
    write(read().filter((other) => other.id !== id));
    return { entry, index };
  };
  return {
    add,
    change,
    remove,
    place(spec: RuleSpec): void {
      const rules = readRules(read());
      if (rules.some((rule) => covers(rule, spec))) return;
      const held = spec.kind === "hours" ? undefined : rules.find(({ kind }) => kind === spec.kind);
      if (held === undefined) add(spec);
      else change(held.id, merged(held, spec));
    },
    withdraw(spec: RuleSpec): RemovedRule | null {
      const held = readRules(read()).find((rule) => covers(rule, spec));
      if (held === undefined) return null;
      const rest = without(held, spec);
      if (rest === null) return remove(held.id);
      change(held.id, rest);
      return null;
    },
    restore({ entry, index }: RemovedRule) {
      if (read().some((other) => other.id === entry.id)) return;
      write([...read().slice(0, index), entry, ...read().slice(index)]);
    },
  };
}

const accountActions = ruleActions(
  () => useUiStore.getState().prefs.journalRules,
  (rules) => useUiStore.getState().setJournalRules(rules),
  () => Date.now(),
);

const demoActions = ruleActions(
  () => useDemoRules.getState().rules,
  (rules) => useDemoRules.setState({ rules }),
  () => BEFORE_EVERY_TRADE,
);

export function useJournalRules(demo: boolean): JournalRules {
  const saved = useUiStore((s) => s.prefs.journalRules);
  const sample = useDemoRules((s) => s.rules);
  const stored = demo ? sample : saved;
  const rules = useMemo(() => readRules(stored), [stored]);
  return { rules, full: isFull(stored), ...(demo ? demoActions : accountActions) };
}
