import type { QueryClient } from "@tanstack/react-query";
import { screensQuery } from "../../api/screener";
import type { Screen } from "../../api/generated/Screen";
import { isTucked } from "../../layout/tucked";
import type { WindowId } from "../../layout/kinds";
import { useConditionLink } from "../../stores/conditionLink";
import { flushDocuments } from "../../stores/customIndicatorLibrary";
import { useCustomIndicators } from "../../stores/customIndicators";
import { useLayoutStore } from "../../stores/layout";
import { useSelectionStore } from "../../stores/selection";
import type { ScriptChoice } from "../../wasm/script/script.js";
import { pickCondition } from "../screen-dialog/conditionPick";
import { checkCondition, chooseOutput, type ChosenIndicator, type ScreenDraft } from "../screen-dialog/screenForm";
import { addWindow, untuckWindow, WINDOW_LIMIT_REASON, workspaceRoom } from "../workspace/manage";
import { openIndicatorCode } from "./indicatorCodeLink";
import { dropPendingOpen } from "./resultActions";
import { firstScreenerWindow, screenEditingFor } from "./useScreenEditing";

export interface WrittenCode extends ChosenIndicator {
  readonly name: string;
  readonly params: Readonly<Record<string, number>>;
}

export const SCREENS_UNREAD = "조건식을 불러오지 못해 찾지 않았습니다";

const toast = (text: string) => useSelectionStore.getState().showToast(text, { tone: "error" });

function withCode(draft: ScreenDraft, code: WrittenCode, output: ScriptChoice): { readonly draft: ScreenDraft; readonly line: number } | null {
  const picked = pickCondition(draft, { add: "D" }, { entry: code });
  if (!picked.ok) return null;
  const params = Object.fromEntries(Object.entries(code.params).map(([key, value]) => [key, String(value)]));
  const conditions = picked.draft.conditions.map((line) => (line.key === picked.key && line.kind === "custom_indicator" ? { ...chooseOutput(line, output), params } : line));
  return { draft: { ...picked.draft, conditions }, line: picked.key };
}

function screenerBeside(beside: WindowId): WindowId | null {
  const { layout } = useLayoutStore.getState();
  const opened = layout.windows.find((window) => window.id === beside && window.kind === "screener")?.id ?? firstScreenerWindow();
  if (opened !== null && isTucked(layout.placement, opened)) untuckWindow(opened);
  return opened ?? addWindow("screener", workspaceRoom());
}

export async function findWithCode(client: QueryClient, beside: WindowId, code: WrittenCode, output: ScriptChoice): Promise<void> {
  try {
    await client.ensureQueryData(screensQuery);
  } catch {
    return toast(SCREENS_UNREAD);
  }
  const window = screenerBeside(beside);
  if (window === null) return toast(WINDOW_LIMIT_REASON);
  const editing = screenEditingFor(client, window);
  dropPendingOpen();
  editing.create();
  const chosen = editing.view().chosen;
  const added = chosen && withCode(chosen.draft, code, output);
  if (!added) return toast(SCREENS_UNREAD);
  editing.edit(() => added.draft);
  const link = { window, screen: chosen.source.id, indicatorId: code.id, line: added.line, created: false };
  openIndicatorCode({ indicatorId: code.id, window, link });
  useConditionLink.setState({ owedSearch: link });
}

export function screenOfCode(code: WrittenCode, output: ScriptChoice): Screen | null {
  const added = withCode({ name: code.name, conditions: [], markets: [], exclude: [] }, code, output);
  const checked = added && checkCondition(added.draft.conditions[0]!);
  return checked?.ok ? { id: crypto.randomUUID(), name: code.name, conditions: [checked.condition], markets: [], exclude: [] } : null;
}

export function savedCode(indicatorId: string): Promise<boolean> {
  const unsaved = () => {
    const entry = useCustomIndicators.getState().entries.find((held) => held.id === indicatorId);
    return entry ? entry.unsaved : "failed";
  };
  flushDocuments();
  return new Promise((resolve) => {
    if (unsaved() !== "saving") return resolve(unsaved() === undefined);
    const stop = useCustomIndicators.subscribe(() => {
      if (unsaved() === "saving") return;
      stop();
      resolve(unsaved() === undefined);
    });
  });
}
