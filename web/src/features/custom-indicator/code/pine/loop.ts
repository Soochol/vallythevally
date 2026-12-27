import { operand, PineRefusal, worst, type Blank, type Operand, type Refusal } from "./operand";
import type { Binding, Session, StatementEnv } from "./scope";
import type { Parsed } from "./statement";
import { convertStatement, type Conversion, type MovedLine } from "./statements";

export interface LoopMember {
  readonly at: number;
  readonly parsed: Parsed;
  readonly writes: readonly string[];
}

export interface ConvertedLoop {
  readonly kind: "moved";
  readonly before: readonly string[];
  readonly bodies: ReadonlyMap<number, readonly MovedLine[]>;
  readonly after: readonly string[];
  readonly usedMissing: boolean;
}

export interface BrokenLoop {
  readonly kind: "refused";
  readonly at: number;
  readonly refusal: Refusal;
}

export interface LoopTools {
  readonly conversion: () => Conversion & { readonly env: StatementEnv };
  readonly pastName: (name: string, bars: number) => string;
}

interface Pass {
  readonly bodies: ReadonlyMap<number, readonly MovedLine[]>;
  readonly reach: ReadonlyMap<string, number>;
  readonly usedMissing: boolean;
}

const ROUNDS = 4;

function valueOf(session: Session, name: string): Operand | null {
  const binding = session.bindings.get(name);
  return binding?.kind === "value" ? binding.value : null;
}

function runOnce(session: Session, members: readonly LoopMember[], names: ReadonlySet<string>, ends: ReadonlyMap<string, Blank>, tools: LoopTools): Pass | BrokenLoop {
  const bodies = new Map<number, readonly MovedLine[]>();
  const reach = new Map<string, number>();
  let usedMissing = false;
  const past = (name: string, bars: number) => {
    reach.set(name, Math.max(bars, reach.get(name) ?? 0));
    return operand(tools.pastName(name, bars), { type: valueOf(session, name)?.type ?? "number", blank: worst("lead", ends.get(name)!), varies: true, carried: true });
  };
  for (const name of names) {
    const start = valueOf(session, name);
    if (start) session.bindings.set(name, { kind: "value", value: { ...start, blank: worst(start.blank, ends.get(name)!), varies: true, nonzero: false, carried: true } });
  }
  session.loop = { names, past };
  try {
    for (const { at, parsed } of members) {
      const conversion = tools.conversion();
      try {
        const outcome = convertStatement(conversion, parsed);
        bodies.set(at, outcome.lines);
        for (const [name, binding] of outcome.binds) session.bindings.set(name, binding);
        usedMissing ||= conversion.env.usedMissing;
      } catch (error) {
        if (error instanceof PineRefusal) return { kind: "refused", at, refusal: { reason: error.message, row: error.row } };
        throw error;
      }
    }
  } finally {
    session.loop = null;
  }
  return { bodies, reach, usedMissing };
}

export function convertLoop(session: Session, members: readonly LoopMember[], tools: LoopTools): ConvertedLoop | BrokenLoop {
  const names = new Set(members.flatMap((member) => member.writes));
  const starts = new Map([...names].map((name): [string, Binding | undefined] => [name, session.bindings.get(name)]));
  let ends: ReadonlyMap<string, Blank> = new Map([...names].map((name) => [name, "none"]));
  for (let round = 1; ; round += 1) {
    for (const [name, start] of starts) {
      if (start) session.bindings.set(name, start);
      else session.bindings.delete(name);
    }
    const pass = runOnce(session, members, names, ends, tools);
    if ("kind" in pass) return pass;
    const next = new Map([...ends].map(([name, blank]): [string, Blank] => [name, round >= ROUNDS ? "some" : worst(blank, valueOf(session, name)?.blank ?? "some")]));
    const settled = [...next].every(([name, blank]) => blank === ends.get(name));
    ends = next;
    if (settled) return finished(session, names, pass, tools);
  }
}

function finished(session: Session, names: ReadonlySet<string>, { bodies, reach, usedMissing }: Pass, tools: LoopTools): ConvertedLoop {
  const before: string[] = [];
  const after: string[] = [];
  let empty = usedMissing;
  for (const [name, farthest] of reach) {
    const isBool = valueOf(session, name)?.type === "bool";
    empty ||= !isBool;
    for (let bars = farthest; bars >= 1; bars -= 1) {
      const held = tools.pastName(name, bars);
      before.unshift(`${held} = ${isBool ? "False" : session.naName}`);
      after.push(`${held} = ${bars === 1 ? session.rename(name) : tools.pastName(name, bars - 1)}`);
    }
  }
  for (const name of names) {
    const value = valueOf(session, name);
    if (value) session.bindings.set(name, { kind: "value", value: { ...value, carried: false } });
  }
  return { kind: "moved", before, bodies, after, usedMissing: empty };
}
