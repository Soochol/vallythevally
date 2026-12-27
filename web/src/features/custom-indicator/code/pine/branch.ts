import type { Branch, BlockLine } from "./block";
import { UNPICKED_BRANCH } from "./notes";
import { merged, operand, PineRefusal, worst, type Operand } from "./operand";
import type { Binding } from "./scope";
import type { Parsed } from "./statement";
import { INDENT, type Conversion, type MovedLine, type Outcome } from "./statements";
import { addNotes, translate } from "./translate";

type Convert = (conversion: Conversion, parsed: Parsed) => Outcome;

export const unpicked = ({ guarded }: Conversion, value: Operand): Operand => (guarded && value.stateful ? addNotes(value, UNPICKED_BRANCH) : value);

function at<Value>({ row }: BlockLine, make: () => Value): Value {
  try {
    return make();
  } catch (error) {
    if (error instanceof PineRefusal && error.row === null) throw new PineRefusal(error.message, row);
    throw error;
  }
}

function joined(ends: readonly Operand[], tests: readonly Operand[]): Operand {
  const [first] = ends;
  return operand(first!.text, {
    type: ends.at(-1)!.type,
    blank: worst(...ends.map(({ blank }) => blank)),
    varies: true,
    nonzero: ends.every(({ nonzero }) => nonzero),
    constInt: ends.some(({ constInt }) => constInt !== null) ? "unknown" : null,
    fromInput: merged(...ends, ...tests).fromInput,
    carried: merged(...ends, ...tests).carried,
  });
}

export function convertBranch(conversion: Conversion, { arms }: Branch, convert: Convert): Outcome {
  const { bindings } = conversion.session;
  const starts = new Map<string, Binding | undefined>();
  const ends: ReadonlyMap<string, Binding>[] = [];
  const tests: Operand[] = [];
  const lines: MovedLine[] = [];
  let { guarded } = conversion;
  const reset = () => {
    for (const [name, start] of starts) {
      if (start) bindings.set(name, start);
      else bindings.delete(name);
    }
  };
  try {
    for (const { line, test, body } of arms) {
      const head = ends.length === 0 ? "if" : "elif";
      const made = test && at(line, () => unpicked({ ...conversion, guarded }, translate(test, conversion.env)));
      if (made) tests.push(made);
      guarded ||= made?.varies ?? false;
      lines.push({ code: made ? `${head} ${made.text}:` : "else:", notes: made?.notes ?? [], line });
      const end = new Map<string, Binding>();
      for (const step of body) {
        const outcome = at(step.line, () => convert({ ...conversion, guarded }, step.parsed));
        lines.push(...outcome.lines.map((moved) => ({ ...moved, code: `${INDENT}${moved.code}`, line: moved.line ?? step.line })));
        for (const [name, binding] of outcome.binds) {
          if (!starts.has(name)) starts.set(name, bindings.get(name));
          bindings.set(name, binding);
          end.set(name, binding);
        }
      }
      ends.push(end);
      reset();
    }
  } finally {
    reset();
  }
  const paths = arms.at(-1)!.test === null ? ends : [...ends, new Map<string, Binding>()];
  const binds = [...starts].map(([name, start]): readonly [string, Binding] => {
    const values = paths.flatMap((path) => {
      const binding = path.get(name) ?? start;
      return binding?.kind === "value" ? [binding.value] : [];
    });
    return [name, { kind: "value", value: joined(values, tests) }];
  });
  return { lines, binds, label: null, alert: null, hidden: false };
}
