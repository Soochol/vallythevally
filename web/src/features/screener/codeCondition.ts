import type { ShelfEntry } from "../../lib/customCondition";
import { useConditionLink, type BaseCopy, type ConditionLink } from "../../stores/conditionLink";
import { useCustomIndicators } from "../../stores/customIndicators";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import { readDraft } from "../custom-indicator/panelDrafts";
import { FULL_CONDITIONS, pickCondition } from "../screen-dialog/conditionPick";
import { checkCondition, removeCondition, type ScreenDraft } from "../screen-dialog/screenForm";
import { stableJson } from "../../stores/screener";
import type { ScreenEditing } from "./screenEditing";

type EditingFor = (window: ConditionLink["window"] | null) => ScreenEditing;

export const becomesCondition = ({ definition }: Pick<ShelfEntry, "definition">): boolean =>
  definition !== null && definition.unscreenable === null && definition.choices.some((choice) => choice.from === "variable" && choice.boolean);

const entryOf = (indicatorId: string) => useCustomIndicators.getState().entries.find((entry) => entry.id === indicatorId);

const isWritten = ({ id, source }: ShelfEntry): boolean => source.trim() !== "" || (readDraft(id, source) ?? "").trim() !== "";

const linkedLine = (draft: ScreenDraft, { line, indicatorId }: ConditionLink) =>
  draft.conditions.find((held) => held.key === line && held.kind === "custom_indicator" && held.indicatorId === indicatorId);

export function followCodeConditions(editingFor: EditingFor): () => void {
  let joining = false;
  let lineAt = -1;
  let codeWritten = false;
  let unlisted: ConditionLink | null = null;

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
    const picked = pickCondition(chosen.draft, { add: chosen.draft.conditions.at(-1)?.period ?? "D" }, { entry });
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

  const trackBase = (draft: ScreenDraft, link: ConditionLink, base: BaseCopy) => {
    const at = draft.conditions.findIndex((held) => held.key === link.line);
    const line = draft.conditions[at];
    if (!line || line.kind !== base.condition.kind) return useConditionLink.setState({ link: null });
    const checked = checkCondition(line);
    const next = { ...base, number: at + 1, condition: checked.ok ? checked.condition : base.condition };
    if (stableJson(next) !== stableJson(base)) useConditionLink.setState({ link: { ...link, base: next } });
  };

  const attempt = () => {
    const { link } = useConditionLink.getState();
    if (joining || !link) return;
    const editing = editingFor(link.window);
    const chosen = editing.view().chosen;
    if (!chosen) return;
    if (link.base) {
      if (chosen.source.id === link.screen) trackBase(chosen.draft, link, link.base);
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
