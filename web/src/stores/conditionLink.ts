import { create } from "zustand";
import type { WindowId } from "../layout/kinds";

export interface ConditionLink {
  readonly window: WindowId;
  readonly screen: string;
  readonly indicatorId: string;
  readonly line: number | null;
  readonly created: boolean;
}

export const useConditionLink = create<{
  link: ConditionLink | null;
  shelved: ConditionLink | null;
  owedSearch: ConditionLink | null;
}>()(() => ({ link: null, shelved: null, owedSearch: null }));

export const linkCondition = (link: ConditionLink | null): void =>
  useConditionLink.setState((state) => ({ link, shelved: state.shelved?.indicatorId === link?.indicatorId ? null : state.shelved }));
