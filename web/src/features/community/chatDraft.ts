import type { ChatMentionInput } from "../../api/community";

export const MAX_CALLED_PEOPLE = 3;

const CALL_QUERY_MAX = 12;

export interface DraftMention {
  readonly accountId: string;
  readonly start: number;
  readonly length: number;
}

export interface ChatDraft {
  readonly text: string;
  readonly mentions: readonly DraftMention[];
}

export interface CallInsert {
  readonly accountId: string;
  readonly name: string;
  readonly from: number;
  readonly to: number;
}

export interface CallQuery {
  readonly from: number;
  readonly to: number;
  readonly query: string;
}

export type ChatDraftAction =
  | { readonly type: "edit"; readonly text: string; readonly caret: number }
  | ({ readonly type: "call" } & CallInsert)
  | { readonly type: "clear" };

export const EMPTY_DRAFT: ChatDraft = { text: "", mentions: [] };

interface EditedRange {
  readonly start: number;
  readonly oldEnd: number;
  readonly newEnd: number;
}

function commonPrefix(before: string, after: string, limit: number): number {
  let length = 0;
  while (length < limit && before[length] === after[length]) length += 1;
  return length;
}

function commonSuffix(before: string, after: string, limit: number): number {
  let length = 0;
  while (length < limit && before[before.length - 1 - length] === after[after.length - 1 - length]) length += 1;
  return length;
}

function editedRange(before: string, after: string, caret: number): EditedRange {
  const tail = after.slice(caret);
  if (before.endsWith(tail)) {
    const oldEnd = before.length - tail.length;
    return { start: commonPrefix(before, after, Math.min(caret, oldEnd)), oldEnd, newEnd: caret };
  }
  const shorter = Math.min(before.length, after.length);
  const start = commonPrefix(before, after, shorter);
  const suffix = commonSuffix(before, after, shorter - start);
  return { start, oldEnd: before.length - suffix, newEnd: after.length - suffix };
}

function keptMentions(mentions: readonly DraftMention[], { start, oldEnd, newEnd }: EditedRange): readonly DraftMention[] {
  return mentions.flatMap((mention) => {
    if (mention.start + mention.length <= start) return [mention];
    if (mention.start >= oldEnd) return [{ ...mention, start: mention.start + newEnd - oldEnd }];
    return [];
  });
}

export function placeCall(draft: ChatDraft, { accountId, name, from, to }: CallInsert): { readonly draft: ChatDraft; readonly caret: number } {
  const lead = from > 0 && draft.text[from] !== "@" && !/\s/.test(draft.text[from - 1]!) ? " " : "";
  const called = `@${name}`;
  const rest = draft.text.slice(to);
  const inserted = `${lead}${called}${/^\s/.test(rest) ? "" : " "}`;
  const start = from + lead.length;
  const kept = keptMentions(draft.mentions, { start: from, oldEnd: to, newEnd: from + inserted.length });
  return {
    draft: {
      text: `${draft.text.slice(0, from)}${inserted}${rest}`,
      mentions: [...kept, { accountId, start, length: called.length }].sort((a, b) => a.start - b.start),
    },
    caret: start + called.length + 1,
  };
}

export function chatDraftReducer(draft: ChatDraft, action: ChatDraftAction): ChatDraft {
  switch (action.type) {
    case "edit":
      return {
        text: action.text,
        mentions: keptMentions(draft.mentions, editedRange(draft.text, action.text, action.caret)),
      };
    case "call":
      return placeCall(draft, action).draft;
    case "clear":
      return EMPTY_DRAFT;
  }
}

export function activeCallQuery(draft: ChatDraft, caret: number): CallQuery | null {
  const head = draft.text.slice(0, caret);
  const from = head.lastIndexOf("@");
  if (from < 0 || /[A-Za-z0-9]/.test(head.charAt(from - 1))) return null;
  if (draft.mentions.some((mention) => mention.start === from)) return null;
  const query = head.slice(from + 1);
  if (/^\s|\n/.test(query) || Array.from(query).length > CALL_QUERY_MAX) return null;
  return { from, to: caret, query };
}

const KEYS_BY_JAMO_BLOCK = [
  { first: 0x1100, keys: "ㄱ ㄲ ㄴ ㄷ ㄸ ㄹ ㅁ ㅂ ㅃ ㅅ ㅆ ㅇ ㅈ ㅉ ㅊ ㅋ ㅌ ㅍ ㅎ".split(" ") },
  { first: 0x1161, keys: "ㅏ ㅐ ㅑ ㅒ ㅓ ㅔ ㅕ ㅖ ㅗ ㅗㅏ ㅗㅐ ㅗㅣ ㅛ ㅜ ㅜㅓ ㅜㅔ ㅜㅣ ㅠ ㅡ ㅡㅣ ㅣ".split(" ") },
  { first: 0x11a8, keys: "ㄱ ㄲ ㄱㅅ ㄴ ㄴㅈ ㄴㅎ ㄷ ㄹ ㄹㄱ ㄹㅁ ㄹㅂ ㄹㅅ ㄹㅌ ㄹㅍ ㄹㅎ ㅁ ㅂ ㅂㅅ ㅅ ㅆ ㅇ ㅈ ㅊ ㅋ ㅌ ㅍ ㅎ".split(" ") },
] as const;

const KEYS_BY_JAMO: ReadonlyMap<string, string> = new Map(
  KEYS_BY_JAMO_BLOCK.flatMap(({ first, keys }) => keys.map((key, index) => [String.fromCharCode(first + index), key] as const)),
);

const typedKeys = (text: string): string =>
  Array.from(text.normalize("NFKD").toLowerCase(), (char) => KEYS_BY_JAMO.get(char) ?? char).join("");

export function matchesCallQuery(name: string, query: string): boolean {
  return typedKeys(name).startsWith(typedKeys(query));
}

export function calledPeople(draft: ChatDraft): number {
  return new Set(draft.mentions.map((mention) => mention.accountId)).size;
}

export function draftToWire(draft: ChatDraft): { readonly body: string; readonly mentions: readonly ChatMentionInput[] } {
  const body = draft.text.trim();
  const lead = draft.text.length - draft.text.trimStart().length;
  const codePoints = (end: number) => Array.from(body.slice(0, end)).length;
  const mentions = draft.mentions.flatMap(({ accountId, start, length }) => {
    const from = start - lead;
    const to = from + length;
    if (from < 0 || to > body.length) return [];
    return [{ accountId, start: codePoints(from), length: codePoints(to) - codePoints(from) }];
  });
  return { body, mentions };
}
