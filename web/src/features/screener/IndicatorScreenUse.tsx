import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo } from "react";
import type { Screen } from "../../api/generated/Screen";
import { useScreens } from "../../api/screener";
import { brokenUses, type BrokenUse, conditionsUsing, usedOutputs } from "../../lib/customFollow";
import { useCustomIndicators } from "../../stores/customIndicators";
import { dismissFollowNote, useIndicatorFollow } from "../../stores/indicatorFollow";
import { Select } from "../menu/Select";
import { indicatorFollowFor } from "./useScreenEditing";

const NO_SCREENS: readonly Screen[] = [];
const UNPICKED = "\n";

const slotKey = ({ screen, index, slot }: BrokenUse) => `${screen.id}:${index}:${slot.kind}:${slot.kind === "param" ? slot.key : ""}`;

export function useIndicatorScreenUse(indicatorId: string | null): { readonly used: ReadonlySet<string>; readonly conditions: number; readonly notice: ReactNode } {
  const client = useQueryClient();
  const screens = useScreens().data?.screens ?? NO_SCREENS;
  const entry = useCustomIndicators((state) => state.entries.find((held) => held.id === indicatorId));
  const note = useIndicatorFollow((state) => (indicatorId === null ? undefined : state.notes[indicatorId]));
  const pending = useIndicatorFollow((state) => indicatorId !== null && state.pending[indicatorId] !== undefined);
  useEffect(() => () => {
    if (indicatorId !== null) dismissFollowNote(indicatorId);
  }, [indicatorId]);
  const used = useMemo(() => usedOutputs(screens, indicatorId ?? ""), [screens, indicatorId]);
  const conditions = useMemo(() => conditionsUsing(screens, indicatorId ?? ""), [screens, indicatorId]);
  const broken = useMemo(() => (entry && !pending ? brokenUses(screens, entry) : []), [screens, entry, pending]);
  const notice = note === undefined && broken.length === 0 ? null : (
    <div className="ci-screens">
      {note !== undefined && <p role="status">{note}</p>}
      {broken.map((use) => {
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
