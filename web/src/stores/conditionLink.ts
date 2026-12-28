import { create } from "zustand";
import type { Condition } from "../api/generated/Condition";
import type { WindowId } from "../layout/kinds";

export type BaseCopy = { readonly condition: Condition; readonly number: number } & { readonly phase: "untouched" };

export interface ConditionLink {
  readonly window: WindowId;
  readonly screen: string;
  readonly indicatorId: string;
  readonly line: number | null;
  readonly created: boolean;
  readonly base?: BaseCopy;
}

export const useConditionLink = create<{
  link: ConditionLink | null;
  shelved: ConditionLink | null;
  owedSearch: ConditionLink | null;
}>()(() => ({ link: null, shelved: null, owedSearch: null }));

export const linkCondition = (link: ConditionLink | null): void =>
  useConditionLink.setState((state) => ({ link, shelved: state.shelved?.indicatorId === link?.indicatorId ? null : state.shelved }));
