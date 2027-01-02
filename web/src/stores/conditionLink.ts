import { create } from "zustand";
import type { Condition } from "../api/generated/Condition";
import type { IndicatorOutput } from "../api/generated/IndicatorOutput";
import type { WindowId } from "../layout/kinds";

export type BaseCopy = { readonly condition: Condition; readonly number: number } & (
  | { readonly phase: "untouched" | "made" | "restoring" }
  | { readonly phase: "wanted"; readonly output: IndicatorOutput; readonly from: Condition }
);

export interface ConditionLink {
  readonly window: WindowId;
  readonly screen: string;
  readonly indicatorId: string;
  readonly line: number | null;
  readonly created: boolean;
  readonly replaces?: { readonly key: number };
  readonly base?: BaseCopy;
}

export const useConditionLink = create<{
  link: ConditionLink | null;
  shelved: ConditionLink | null;
  owedSearch: ConditionLink | null;
  flash: ConditionLink | null;
}>()(() => ({ link: null, shelved: null, owedSearch: null, flash: null }));

export const baseLinkOf = (indicatorId: string) => {
  const { link } = useConditionLink.getState();
  return link?.indicatorId === indicatorId && link.base ? { link, base: link.base } : null;
};

export function wantCopy(indicatorId: string, output: IndicatorOutput, from: Condition): void {
  const held = baseLinkOf(indicatorId);
  if (held) useConditionLink.setState({ link: { ...held.link, base: { condition: held.base.condition, number: held.base.number, phase: "wanted", output, from } } });
}

export function restoreBaseCondition(indicatorId: string): void {
  const held = baseLinkOf(indicatorId);
  if (held) useConditionLink.setState({ link: { ...held.link, base: { condition: held.base.condition, number: held.base.number, phase: "restoring" } } });
}

export function holdsCopy(indicatorId: string): boolean {
  const phase = baseLinkOf(indicatorId)?.base.phase;
  return phase === "wanted" || phase === "made";
}

export const linkCondition = (link: ConditionLink | null): void =>
  useConditionLink.setState((state) => ({ link, shelved: state.shelved?.indicatorId === link?.indicatorId ? null : state.shelved }));
