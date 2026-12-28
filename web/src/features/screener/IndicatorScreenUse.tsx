import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useSyncExternalStore } from "react";
import type { Screen } from "../../api/generated/Screen";
import { useScreens } from "../../api/screener";
import { plainReason } from "../../lib/customCondition";
import { brokenUses, type BrokenUse, usedOutputs } from "../../lib/customFollow";
import { useConditionLink } from "../../stores/conditionLink";
import { useCustomIndicators } from "../../stores/customIndicators";
import { dismissFollowNote, useIndicatorFollow } from "../../stores/indicatorFollow";
import { useLayoutStore } from "../../stores/layout";
import { customConfigsOf } from "../indicator-dialog/customConfig";
import { Select } from "../menu/Select";
import { becomesCondition } from "./codeCondition";
import { indicatorFollowFor, screenHubFor } from "./useScreenEditing";

export const NEEDS_BOOLEAN = "맞다·아니다 변수가 있어야 조건이 됩니다. 예: 신호 = close > open";
export const KEEPS_LAST_CODE = "고치기 전 코드로 찾는 중입니다";

export function sharedNote(charts: number, conditions: number): string | null {
  if (charts + conditions < 2) return null;
  const users = [charts > 0 ? `차트 ${charts}곳` : null, conditions > 0 ? `조건검색 조건 ${conditions}개` : null].filter((user) => user !== null).join("과 ");
  return `${users}에서 함께 씁니다. 고치면 모두 바뀝니다`;
}

const NO_SCREENS: readonly Screen[] = [];
const UNPICKED = "\n";

const slotKey = ({ screen, index, slot }: BrokenUse) => `${screen.id}:${index}:${slot.kind}:${slot.kind === "param" ? slot.key : ""}`;

function useConditionCount(indicatorId: string | null): number {
  const hub = screenHubFor(useQueryClient());
  return useSyncExternalStore(hub.subscribe, () => hub.lines().filter((line) => line.kind === "custom_indicator" && line.indicatorId === indicatorId).length);
}

export function useIndicatorScreenUse(indicatorId: string | null, broken = false): { readonly used: ReadonlySet<string>; readonly conditions: number; readonly notice: ReactNode } {
  const client = useQueryClient();
  const screens = useScreens().data?.screens ?? NO_SCREENS;
  const entry = useCustomIndicators((state) => state.entries.find((held) => held.id === indicatorId));
  const note = useIndicatorFollow((state) => (indicatorId === null ? undefined : state.notes[indicatorId]));
  const pending = useIndicatorFollow((state) => indicatorId !== null && state.pending[indicatorId] !== undefined);
  useEffect(() => () => {
    if (indicatorId !== null) dismissFollowNote(indicatorId);
  }, [indicatorId]);
  const used = useMemo(() => usedOutputs(screens, indicatorId ?? ""), [screens, indicatorId]);
  const conditions = useConditionCount(indicatorId);
  const charts = useLayoutStore((state) => (indicatorId === null ? 0 : state.layout.windows.filter((window) => window.kind === "chart" && [window.chartSettings, ...Object.values(window.settingsByPeriod ?? {})].some((settings) => customConfigsOf(settings, indicatorId).length > 0)).length));
  const awaiting = useConditionLink((state) => state.link?.indicatorId === indicatorId && state.link?.line === null);
  const uses = useMemo(() => (entry && !pending ? brokenUses(screens, entry) : []), [screens, entry, pending]);
  const needs = awaiting && !broken && entry?.definition && entry.source.trim() !== "" && !becomesCondition(entry) ? (entry.definition.unscreenable === null ? NEEDS_BOOLEAN : plainReason(entry.definition.unscreenable)) : null;
  const notes = [note, needs, broken && conditions > 0 ? KEEPS_LAST_CODE : null, sharedNote(charts, conditions)].filter((line) => typeof line === "string");
  const notice = notes.length === 0 && uses.length === 0 ? null : (
    <div className="ci-screens">
      {notes.map((line) => <p key={line} role="status">{line}</p>)}
      {uses.map((use) => {
        const name = `‘${use.screen.name}’ 조건 ${use.index + 1}`;
        return (
          <div key={slotKey(use)} className="ci-screens-row">
            <p role="alert">{name}: {use.message}</p>
            {use.options.length > 0 && (
              <Select
                label={`${name} 바꿀 것`}
                className="ui-field px-2"
                placement="top"
                value={UNPICKED}
                options={[{ value: UNPICKED, label: "바꿀 것 고르기", disabled: true }, ...use.options]}
                onChange={(value) => void indicatorFollowFor(client).then((follow) => follow.replace(use.screen.id, use.index, use.slot, value), () => undefined)}
              />
            )}
          </div>
        );
      })}
    </div>
  );
  return { used, conditions, notice };
}
