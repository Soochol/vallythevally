import { defaultChoice, findChoice, plainReason, type ShelfEntry } from "../../lib/customCondition";
import type { Condition } from "../../api/generated/Condition";
import type { ScreenPeriod } from "../../api/generated/ScreenPeriod";
import { baseLinkOf, useConditionLink, type BaseCopy, type ConditionLink } from "../../stores/conditionLink";
import { useCustomIndicators } from "../../stores/customIndicators";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { readDraft } from "../custom-indicator/panelDrafts";
import { FULL_CONDITIONS, pickCondition } from "../screen-dialog/conditionPick";
import { checkCondition, copiedLine, editCondition, removeCondition, restoredLine, type ScreenDraft } from "../screen-dialog/screenForm";
import { stableJson } from "../../stores/screener";
import type { ChosenScreen, ScreenEditing, ScreenEditingHub } from "./screenEditing";

type EditingFor = (window: ConditionLink["window"] | null) => ScreenEditing;

export const NEEDS_BOOLEAN = "맞다·아니다 변수가 있어야 조건이 됩니다. 예: 신호 = close > open";

export const becomesCondition = ({ definition }: Pick<ShelfEntry, "definition">): boolean =>
  definition !== null && definition.unscreenable === null && definition.choices.some((choice) => choice.from === "variable" && choice.boolean);

export function conditionRefusal(definition: NonNullable<ShelfEntry["definition"]>, period: ScreenPeriod): string | null {
  if (definition.unscreenable !== null) return plainReason(definition.unscreenable);
  if (period !== "D" && definition.dayOnly) return plainReason(definition.dayOnly);
  return becomesCondition({ definition }) ? null : NEEDS_BOOLEAN;
}

const codePart = (condition: Condition): string => stableJson({ ...condition, period: null, recentBars: null });

const sameCode = (a: Condition, b: Condition): boolean => codePart(a) === codePart(b);

export function lineOutgrew(indicatorId: string, from: Condition): boolean {
  const base = baseLinkOf(indicatorId)?.base;
  return base !== undefined && !sameCode(base.condition, from);
}

const entryOf = (indicatorId: string) => useCustomIndicators.getState().entries.find((entry) => entry.id === indicatorId);

const isWritten = ({ id, source }: ShelfEntry): boolean => source.trim() !== "" || (readDraft(id, source) ?? "").trim() !== "";

const linkedLine = (draft: ScreenDraft, { line, indicatorId }: ConditionLink) =>
  draft.conditions.find((held) => held.key === line && held.kind === "custom_indicator" && held.indicatorId === indicatorId);

export function usedBeyondLine(hub: Pick<ScreenEditingHub, "view" | "lines">, indicatorId: string): boolean {
  const saved = hub.view().entries.some(({ source }) => source.conditions.some((condition) => condition.kind === "custom_indicator" && condition.indicatorId === indicatorId));
  return saved || hub.lines().filter((line) => line.kind === "custom_indicator" && line.indicatorId === indicatorId).length > 1;
}

export function followCodeConditions(editingFor: EditingFor): () => void {
  let joining = false;
  let lineAt = -1;
  let codeWritten = false;
  let unlisted: ConditionLink | null = null;
  let owed: readonly ConditionLink[] = [];
  let seen: { readonly indicatorId: string; readonly source: string } | null = null;

  const screenOf = ({ window, screen }: ConditionLink): ScreenEditing | null => {
    if (!useLayoutStore.getState().layout.windows.some((held) => held.id === window && held.kind === "screener")) return null;
    const editing = editingFor(window);
    return editing.view().chosen?.source.id === screen ? editing : null;
  };

  const usingLine = (editing: ScreenEditing, { indicatorId }: ConditionLink) =>
    editing.view().chosen!.draft.conditions.find((line) => line.kind === "custom_indicator" && line.indicatorId === indicatorId);

  const inUse = (link: ConditionLink): boolean => {
    const editing = screenOf(link);
    return editing !== null && usingLine(editing, link) !== undefined;
  };

  const join = (editing: ScreenEditing, link: ConditionLink, entry: ShelfEntry): number | null => {
    const used = usingLine(editing, link);
    if (used) return used.key;
    const chosen = editing.view().chosen!;
    const replaced = link.replaces && chosen.draft.conditions.find((line) => JSON.stringify(line) === JSON.stringify(link.replaces));
    const picked = pickCondition(chosen.draft, replaced ? { replace: replaced.key } : { add: chosen.draft.conditions.at(-1)?.period ?? "D" }, { entry });
    if (!picked.ok) {
      useSelectionStore.getState().showToast(FULL_CONDITIONS);
      return null;
    }
    editing.edit(() => picked.draft);
    useConditionLink.setState({ owedSearch: link });
    return picked.key;
  };

  const trackLine = (draft: ScreenDraft, link: ConditionLink) => {
    const entry = entryOf(link.indicatorId);
    if (entry) codeWritten = isWritten(entry);
    const held = linkedLine(draft, link);
    if (held) {
      lineAt = draft.conditions.indexOf(held);
      return;
    }
    const moved = draft.conditions[lineAt];
    const relinked = moved?.kind === "custom_indicator" && moved.indicatorId === link.indicatorId;
    useConditionLink.setState({ link: relinked ? { ...link, line: moved.key } : null });
  };

  const lineOfBase = (draft: ScreenDraft, link: ConditionLink) => draft.conditions.find((held) => held.key === link.line);

  const replaceBase = (editing: ScreenEditing, link: ConditionLink, base: Extract<BaseCopy, { phase: "wanted" }>): "waiting" | "replaced" | "outgrown" => {
    const entry = entryOf(link.indicatorId);
    const chosen = editing.view().chosen!;
    const line = lineOfBase(chosen.draft, link);
    const now = line && line.kind === base.condition.kind ? checkCondition(line) : null;
    if (now?.ok && !sameCode(now.condition, base.from)) return "outgrown";
    if (!line || !now?.ok || !entry?.definition || entry.unsaved || chosen.saving) return "waiting";
    const { condition } = now;
    const { choices } = entry.definition;
    const choice = findChoice(choices, base.output)?.boolean ? base.output : defaultChoice(choices);
    if (!choice || !becomesCondition(entry)) return "waiting";
    joining = true;
    try {
      editing.edit((draft) => editCondition(draft, copiedLine(line, condition, link.indicatorId, { from: choice.from, name: choice.name })));
      useConditionLink.setState({ owedSearch: link, flash: link });
    } finally {
      joining = false;
    }
    return "replaced";
  };

  const putBase = (editing: ScreenEditing, link: ConditionLink) => {
    const { draft } = editing.view().chosen!;
    const line = linkedLine(draft, link) ?? usingLine(editing, link);
    if (line?.kind !== "custom_indicator" || !line.copiedFrom) return;
    const original = line.copiedFrom;
    joining = true;
    try {
      editing.edit((draft) => editCondition(draft, restoredLine(line, original)));
      useConditionLink.setState({ owedSearch: link });
    } finally {
      joining = false;
    }
  };

  const phased = (link: ConditionLink, base: BaseCopy, phase: "untouched" | "made") =>
    useConditionLink.setState({ link: { ...link, base: { condition: base.condition, number: base.number, phase } } });

  const relisted = ({ dirty, source, draft }: ChosenScreen, link: ConditionLink, base: BaseCopy): ConditionLink => {
    const previous = seen;
    seen = { indicatorId: link.indicatorId, source: stableJson(source) };
    if (dirty || previous?.indicatorId !== link.indicatorId || previous.source === seen.source) return link;
    const holds = (line: ScreenDraft["conditions"][number]): boolean => {
      if (base.phase === "made") return line.kind === "custom_indicator" && line.indicatorId === link.indicatorId;
      const checked = checkCondition(line);
      return checked.ok && stableJson(checked.condition) === stableJson(base.condition);
    };
    const kept = lineOfBase(draft, link);
    return kept && holds(kept) ? link : { ...link, line: draft.conditions.find(holds)?.key ?? null };
  };

  const trackBase = (editing: ScreenEditing, tracked: ConditionLink, base: BaseCopy) => {
    const link = relisted(editing.view().chosen!, tracked, base);
    if (base.phase === "restoring") {
      putBase(editing, link);
      return phased(link, base, "untouched");
    }
    const { draft } = editing.view().chosen!;
    const at = draft.conditions.findIndex((held) => held.key === link.line);
    const line = draft.conditions[at];
    const held = base.phase === "made" ? line?.kind === "custom_indicator" && line.indicatorId === link.indicatorId : line?.kind === base.condition.kind;
    if (!line || !held) return useConditionLink.setState({ link: null });
    const checked = base.phase === "made" ? null : checkCondition(line);
    const next = { ...base, number: at + 1, condition: checked?.ok ? checked.condition : base.condition };
    if (next.phase === "wanted") {
      const outcome = replaceBase(editing, { ...link, base: next }, next);
      if (outcome === "replaced") return phased(link, next, "made");
      if (outcome === "outgrown") return useConditionLink.setState({ link: null });
    }
    if (link !== tracked || stableJson(next) !== stableJson(base)) useConditionLink.setState({ link: { ...link, base: next } });
  };

  const settleOwed = (link: ConditionLink): boolean => {
    const editing = screenOf(link);
    if (!editing || !link.base) return false;
    if (link.base.phase === "restoring") {
      putBase(editing, link);
      return true;
    }
    if (link.base.phase !== "wanted") return true;
    const outcome = replaceBase(editing, link, link.base);
    if (outcome === "outgrown") useSelectionStore.getState().showToast(`${link.base.number}번 조건의 값이 바뀌어 조건은 그대로 두고, 복사본은 내 지표에 저장합니다`);
    return outcome !== "waiting" || entryOf(link.indicatorId)?.unsaved === "failed";
  };

  const settleOwedCopies = () => {
    if (owed.length === 0) return;
    const waiting = owed;
    owed = [];
    owed = [...waiting.filter((link) => !settleOwed(link)), ...owed];
  };

  const attempt = () => {
    const { link } = useConditionLink.getState();
    if (joining || !link) return;
    const editing = editingFor(link.window);
    const chosen = editing.view().chosen;
    if (!chosen) return;
    if (link.base) {
      if (chosen.source.id === link.screen) trackBase(editing, link, link.base);
      return;
    }
    if (chosen.source.id !== link.screen) return useConditionLink.setState({ link: null });
    if (link.line !== null) return trackLine(chosen.draft, link);
    const entry = entryOf(link.indicatorId);
    if (!entry || entry.unsaved || !becomesCondition(entry) || chosen.saving) return;
    joining = true;
    try {
      const line = join(editing, link, entry);
      useConditionLink.setState({ link: line === null ? null : { ...link, line } });
    } finally {
      joining = false;
    }
    attempt();
  };

  const settleDropped = (link: ConditionLink, written: boolean) => {
    if (link.base) {
      if (link.base.phase !== "wanted" && link.base.phase !== "restoring") return;
      owed = [...owed, link];
      return settleOwedCopies();
    }
    const entry = entryOf(link.indicatorId);
    const editing = screenOf(link);
    if (link.line !== null) {
      if (link.created && !(entry ? isWritten(entry) : written)) editing?.edit((draft) => (linkedLine(draft, link) ? removeCondition(draft, link.line!) : draft));
      return;
    }
    if (!entry) {
      unlisted = link;
      return;
    }
    if (editing && becomesCondition(entry) && !editing.view().chosen!.saving && join(editing, link, entry) !== null) return;
    if (isWritten(entry) && !inUse(link)) useConditionLink.setState({ shelved: link });
  };

  const settleListed = () => {
    const link = unlisted;
    if (!link || !entryOf(link.indicatorId)) return;
    unlisted = null;
    settleDropped(link, false);
  };

  const forgetUsed = () => {
    const { shelved } = useConditionLink.getState();
    if (shelved && inUse(shelved)) useConditionLink.setState({ shelved: null });
  };

  const catchUp = () => {
    settleOwedCopies();
    attempt();
    settleListed();
    forgetUsed();
  };

  const stopLink = useConditionLink.subscribe((state, previous) => {
    const dropped = previous.link;
    if (dropped && state.link?.indicatorId !== dropped.indicatorId) {
      const written = codeWritten;
      codeWritten = false;
      queueMicrotask(() => settleDropped(dropped, written));
    }
    if (state.link !== previous.link) attempt();
  });
  const stops = [stopLink, useCustomIndicators.subscribe(catchUp), useLayoutStore.subscribe(catchUp), editingFor(null).subscribe(catchUp)];
  catchUp();
  return () => stops.forEach((stop) => stop());
}
