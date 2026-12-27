export interface Topic<Id extends string> {
  readonly id: Id;
  readonly title: string;
  readonly state: string;
  readonly attention: string | null;
  readonly detail: string;
  readonly aside: string;
}

export type TopicFilter = "attention" | "all";

export const attentionText = (reasons: readonly (string | null)[]): string | null => reasons.filter((reason) => reason !== null).join(", ") || null;

export function orderTopics<Id extends string>(topics: readonly Topic<Id>[]): readonly Topic<Id>[] {
  return topics.toSorted((a, b) => Number(b.attention !== null) - Number(a.attention !== null));
}

export function attentionCount<Id extends string>(topics: readonly Topic<Id>[]): number {
  return topics.filter((topic) => topic.attention !== null).length;
}
