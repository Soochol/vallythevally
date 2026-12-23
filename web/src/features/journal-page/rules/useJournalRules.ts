import { useMemo } from "react";
import { create } from "zustand";
import { NO_JOURNAL_RULES, type StoredJournalRule, type StoredJournalRules } from "../../../persist/journalRules";
import { useUiStore } from "../../../stores/ui";
import { MAX_JOURNAL_RULES, readRules, sameSpec, type JournalRule, type RuleSpec } from "./ruleModel";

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
  readonly setOn: (id: string, on: boolean) => void;
  readonly remove: (id: string) => RemovedRule | null;
  readonly restore: (removed: RemovedRule) => void;
}

const newRuleId = () => `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function ruleActions(read: () => StoredJournalRules, write: (rules: StoredJournalRules) => void) {
  const patch = (id: string, fields: Readonly<Record<string, unknown>>) =>
    write(read().map((entry) => (entry.id === id ? { ...entry, ...fields } : entry)));
  return {
    add(spec: RuleSpec): string | null {
      const same = readRules(read()).find((rule) => sameSpec(rule, spec));
      if (same !== undefined) {
        patch(same.id, { on: true });
        return same.id;
      }
      if (read().length >= MAX_JOURNAL_RULES) return null;
      const id = newRuleId();
      write([...read(), { ...spec, id, on: true }]);
      return id;
    },
    change: (id: string, spec: RuleSpec) => patch(id, { ...spec, on: true }),
    setOn: (id: string, on: boolean) => patch(id, { on }),
    remove(id: string): RemovedRule | null {
      const index = read().findIndex((entry) => entry.id === id);
      const entry = read()[index];
      if (entry === undefined) return null;
      write(read().filter((other) => other.id !== id));
      return { entry, index };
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
);

const demoActions = ruleActions(
  () => useDemoRules.getState().rules,
  (rules) => useDemoRules.setState({ rules }),
);

export function useJournalRules(demo: boolean): JournalRules {
  const saved = useUiStore((s) => s.prefs.journalRules);
  const sample = useDemoRules((s) => s.rules);
  const stored = demo ? sample : saved;
  const rules = useMemo(() => readRules(stored), [stored]);
  return { rules, full: stored.length >= MAX_JOURNAL_RULES, ...(demo ? demoActions : accountActions) };
}
