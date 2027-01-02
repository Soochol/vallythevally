import { codeCalls, userNames, tokenize, type CodeCall } from "./code/lexer";
import { findEntry } from "./dictionary/dictionary";
import type { DictionaryEntry } from "./dictionary/types";

export interface ArgSlot {
  readonly label: string;
  readonly help: string;
  readonly active: boolean;
}

export interface ArgHelp {
  readonly ko: string;
  readonly slots: readonly ArgSlot[];
}

interface Known {
  readonly call: CodeCall;
  readonly entry: DictionaryEntry;
}

function activeIndex(source: string, { call, entry }: Known, offset: number): number {
  const held = call.args.find((arg) => arg.from <= offset && offset <= arg.to);
  if (held?.keyword) return entry.args.findIndex((arg) => arg.name === held.keyword);
  let depth = 0;
  let commas = 0;
  for (const token of tokenize(source)) {
    if (token.from <= call.open || token.to > offset) continue;
    if (token.text === "(" || token.text === "[") depth += 1;
    else if (token.text === ")" || token.text === "]") depth -= 1;
    else if (depth === 0 && token.text === ",") commas += 1;
  }
  return entry.variadic ? Math.min(commas, entry.args.length - 1) : commas;
}

export function argHelpAt(source: string, offset: number, find: (name: string) => DictionaryEntry | undefined = findEntry): ArgHelp | null {
  const own = userNames(source);
  const known = codeCalls(source).flatMap((call): Known[] => {
    const entry = own.at(call.from).has(call.name) ? undefined : find(call.name);
    return entry && entry.args.length > 0 ? [{ call, entry }] : [];
  });
  const found = known.filter(({ call }) => call.open < offset && offset <= call.to).at(-1);
  if (!found) return null;
  const active = activeIndex(source, found, offset);
  return { ko: found.entry.ko, slots: found.entry.args.map((arg, index) => ({ label: arg.label, help: arg.help, active: index === active })) };
}
