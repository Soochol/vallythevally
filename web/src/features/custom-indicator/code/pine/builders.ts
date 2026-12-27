import { LATE_START, SPARSE } from "./notes";
import { merged, operand, refuse, uniqueNotes, type Blank, type Note, type Operand } from "./operand";
import { CARRIED_WINDOW } from "./reasons";

export const sparse = (...sources: readonly Operand[]): Note[] => (sources.some((source) => source.blank === "some") ? [SPARSE] : []);
export const edges = (...sources: readonly Operand[]): Note[] => [...sparse(...sources), ...(sources.some((source) => source.blank === "lead") ? [LATE_START] : [])];
export const windowed = (source: Operand): Blank => (source.blank === "some" ? "some" : "lead");

export function series(text: string, from: readonly Operand[], fields: Partial<Omit<Operand, "text">> = {}): Operand {
  const inner = merged(...from);
  if (inner.carried) refuse(CARRIED_WINDOW);
  return operand(text, { ...inner, constInt: null, blank: "lead", varies: true, history: true, stateful: true, ...fields, notes: uniqueNotes([...inner.notes, ...(fields.notes ?? [])]) });
}

export const fn = (name: string, args: readonly Operand[], fields: Partial<Omit<Operand, "text">> = {}) => series(`${name}(${args.map((arg) => arg.text).join(", ")})`, args, fields);

export const one = (value: number) => operand(String(value), { constInt: value, atDefault: value, nonzero: value > 0 });
