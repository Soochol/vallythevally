import { LEVEL } from "../expression";
import { CARRIED_WINDOW } from "./reasons";

export type OperandType = "number" | "bool" | "string" | "unknown";
export type Blank = "none" | "lead" | "some";

export interface Note {
  readonly text: string;
  readonly differs: boolean;
}

export interface Operand {
  readonly text: string;
  readonly level: number;
  readonly type: OperandType;
  readonly blank: Blank;
  readonly varies: boolean;
  readonly nonzero: boolean;
  readonly history: boolean;
  readonly stateful: boolean;
  readonly carried: boolean;
  readonly constInt: number | "unknown" | null;
  readonly atDefault: number | null;
  readonly missingLiteral: boolean;
  readonly fromInput: boolean;
  readonly notes: readonly Note[];
}

export interface Refusal {
  readonly reason: string;
  readonly row: number | null;
}

export class PineRefusal extends Error {
  constructor(reason: string, readonly row: number | null = null) {
    super(reason);
  }
}

export function refuse(reason: string, row: number | null = null): never {
  throw new PineRefusal(reason, row);
}

const BLANKS: readonly Blank[] = ["none", "lead", "some"];

export const worst = (...blanks: readonly Blank[]): Blank => blanks.reduce((most, blank) => (BLANKS.indexOf(blank) > BLANKS.indexOf(most) ? blank : most), "none");

export const differs = (text: string): Note => ({ text, differs: true });
export const informs = (text: string): Note => ({ text, differs: false });

export function uniqueNotes(notes: readonly Note[]): Note[] {
  return [...new Map(notes.map((note) => [note.text, note])).values()];
}

export function noted(comment: string, notes: readonly Note[]): string {
  const changed = uniqueNotes(notes).filter((note) => note.differs).map((note) => note.text);
  const told = uniqueNotes(notes).filter((note) => !note.differs).map((note) => note.text);
  return [comment, changed.length > 0 ? `파인과 다름: ${changed.join("; ")}` : "", ...told].filter((part) => part !== "").join(" · ");
}

const LONGEST_EXPRESSION = 4096;

export function operand(text: string, fields: Partial<Omit<Operand, "text">> = {}): Operand {
  if (text.length > LONGEST_EXPRESSION) refuse("옮기면 식이 너무 길어집니다");
  return { text, level: LEVEL.atom, type: "number", blank: "none", varies: false, nonzero: false, history: false, stateful: false, carried: false, constInt: null, atDefault: null, missingLiteral: false, fromInput: false, notes: [], ...fields };
}

export interface Merged {
  readonly blank: Blank;
  readonly varies: boolean;
  readonly history: boolean;
  readonly stateful: boolean;
  readonly carried: boolean;
  readonly fromInput: boolean;
  readonly notes: readonly Note[];
}

export function merged(...parts: readonly Operand[]): Merged {
  return {
    blank: worst(...parts.map((part) => part.blank)),
    varies: parts.some((part) => part.varies),
    history: parts.some((part) => part.history),
    stateful: parts.some((part) => part.stateful),
    carried: parts.some((part) => part.carried),
    fromInput: parts.some((part) => part.fromInput),
    notes: uniqueNotes(parts.flatMap((part) => part.notes)),
  };
}

export const wrap = (value: Operand, min: number) => (value.level < min ? `(${value.text})` : value.text);

export function calls(name: string, args: readonly Operand[], fields: Partial<Omit<Operand, "text">> = {}): Operand {
  return operand(`${name}(${args.map((arg) => arg.text).join(", ")})`, { ...merged(...args), constInt: null, ...fields });
}

export function joins(left: Operand, op: string, right: Operand, level: number, fields: Partial<Omit<Operand, "text">> = {}): Operand {
  return operand(`${wrap(left, level)} ${op} ${wrap(right, level + 1)}`, { ...merged(left, right), level, ...fields });
}

const PRICES = new Set(["open", "high", "low", "close", "volume", "hl2", "hlc3", "ohlc4"]);

export const isPrice = (name: string) => PRICES.has(name);

export const price = (name: string): Operand => operand(name, { varies: true, nonzero: name !== "volume" });

export function lagged(value: Operand, lag: Operand): Operand {
  const inner = merged(value, lag);
  if (inner.carried) refuse(CARRIED_WINDOW);
  return operand(`${wrap(value, LEVEL.atom)}[${lag.text}]`, {
    ...inner,
    type: value.type,
    blank: lag.constInt === 0 ? value.blank : worst(value.blank, "lead"),
    varies: value.varies,
    nonzero: value.nonzero,
    history: true,
  });
}

export function shared(value: Operand): Operand {
  return value.text.includes("param(") ? refuse("`input` 값을 여러 번 쓰는 계산입니다. 먼저 변수에 담아 주세요") : value;
}
