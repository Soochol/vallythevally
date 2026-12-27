import { childrenOf, type Expr } from "../expression";
import type { Branch } from "./block";
import { isDraw } from "./draw";
import { MIDWAY, partnerReason, startReason } from "./reasons";
import type { Assigned, Parsed } from "./statement";

export interface FlowSource {
  readonly parsed: Parsed;
  readonly assigned: readonly Assigned[];
  readonly refused: boolean;
}

type Role = "assign" | "start" | "draw" | "refused";

export interface Flow {
  readonly role: Role;
  readonly now: ReadonlySet<string>;
  readonly past: ReadonlySet<string>;
  readonly writes: readonly string[];
}

export type Step = { readonly kind: "one"; readonly at: number } | { readonly kind: "loop"; readonly members: readonly number[] };

export interface Schedule {
  readonly steps: readonly Step[];
  readonly refused: ReadonlyMap<number, string>;
  readonly stranded: ReadonlyMap<number, string>;
  readonly tangled: readonly number[];
}

interface Edge {
  readonly from: number;
  readonly to: number;
  readonly kind: "order" | "carried" | "lagged";
}

const rootOf = (name: string) => name.split(".")[0]!;

function collect(node: Expr, now: Set<string>, past: Set<string>, lagged: boolean): void {
  if (node.kind === "name") (lagged ? past : now).add(rootOf(node.name));
  else if (node.kind === "subscript") {
    const current = node.index.kind === "number" && Number(node.index.text) === 0;
    collect(node.value, now, past, lagged || !current);
    collect(node.index, now, past, lagged);
  } else childrenOf(node).forEach((child) => collect(child, now, past, lagged));
}

function collectBranch({ arms }: Branch, now: Set<string>, past: Set<string>, before: ReadonlySet<string>): Set<string> {
  const read = (node: Expr, written: ReadonlySet<string>) => {
    const names = new Set<string>();
    collect(node, names, past, false);
    names.forEach((name) => !written.has(name) && now.add(name));
  };
  const ends = arms.map(({ test, body }) => {
    if (test) read(test, before);
    let written = new Set(before);
    for (const { parsed } of body) {
      if (parsed.kind === "branch") written = collectBranch(parsed, now, past, written);
      if (parsed.kind !== "declare") continue;
      read(parsed.value, written);
      if (parsed.op !== ":=" && !written.has(parsed.target)) now.add(parsed.target);
      written.add(parsed.target);
    }
    return written;
  });
  if (arms.at(-1)!.test) ends.push(new Set(before));
  const always = new Set([...ends[0]!].filter((name) => ends.every((end) => end.has(name))));
  ends.forEach((end) => end.forEach((name) => !always.has(name) && now.add(name)));
  return always;
}

export function flowOf({ parsed, assigned, refused }: FlowSource): Flow {
  const now = new Set<string>();
  const past = new Set<string>();
  const writes = [...new Set(assigned.map(({ name }) => name))];
  if (refused || parsed.kind === "refused") return { role: "refused", now, past, writes };
  if (parsed.kind === "branch") {
    collectBranch(parsed, now, past, new Set());
    return { role: "assign", now, past, writes };
  }
  collect(parsed.kind === "call" ? parsed.call : parsed.value, now, past, false);
  if (parsed.kind === "call") return { role: "draw", now, past, writes };
  if (parsed.kind === "unpack") return { role: "assign", now, past, writes };
  if (parsed.op !== "=" && parsed.op !== ":=") now.add(parsed.target);
  const { value } = parsed;
  const draws = value.kind === "call" && value.callee.kind === "name" && isDraw(value.callee.name);
  return { role: draws ? "draw" : parsed.persists ? "start" : "assign", now, past, writes };
}

function append<Key>(lists: Map<Key, number[]>, key: Key, at: number): void {
  const held = lists.get(key);
  if (held) held.push(at);
  else lists.set(key, [at]);
}

function writersOf(flows: readonly (Flow | null)[]): Map<string, number[]> {
  const writers = new Map<string, number[]>();
  flows.forEach((flow, at) => {
    if (!flow || flow.role === "start") return;
    for (const name of flow.writes) append(writers, name, at);
  });
  return writers;
}

function edgesOf(flows: readonly (Flow | null)[], writers: ReadonlyMap<string, readonly number[]>): Edge[] {
  const edges: Edge[] = [];
  const written = new Map<string, number>();
  const readers = new Map<string, number[]>();
  flows.forEach((flow, at) => {
    if (!flow) return;
    for (const name of flow.now) {
      const from = written.get(name);
      if (from === undefined) continue;
      edges.push({ from, to: at, kind: "order" });
      const last = writers.get(name)?.at(-1);
      if (flows[from]!.role === "start" && flow.role !== "start" && last !== undefined) edges.push({ from: last, to: at, kind: "carried" });
      append(readers, name, at);
    }
    for (const name of flow.past) {
      const from = written.get(name);
      if (from === undefined) continue;
      const last = Math.max(from, writers.get(name)?.at(-1) ?? from);
      edges.push({ from: last, to: at, kind: last < at ? "order" : "lagged" });
    }
    for (const name of flow.writes) {
      const before = [written.get(name), ...(readers.get(name) ?? [])];
      for (const from of before) if (from !== undefined && from !== at) edges.push({ from, to: at, kind: "order" });
      written.set(name, at);
      readers.delete(name);
    }
  });
  return edges;
}

const chained = (members: readonly number[]): Edge[] =>
  members.slice(1).flatMap((to, i): Edge[] => [{ from: members[i]!, to, kind: "order" }, { from: to, to: members[i]!, kind: "order" }]);

function cycles(size: number, edges: readonly Edge[]): number[][] {
  const next: number[][] = Array.from({ length: size }, () => []);
  const loops = new Set<number>();
  for (const { from, to } of edges) {
    next[from]!.push(to);
    if (from === to) loops.add(from);
  }
  const order = new Array<number>(size).fill(-1);
  const low = new Array<number>(size).fill(0);
  const open: number[] = [];
  const isOpen = new Array<boolean>(size).fill(false);
  const found: number[][] = [];
  let count = 0;
  for (let root = 0; root < size; root += 1) {
    if (order[root] !== -1) continue;
    const path = [{ at: root, child: 0 }];
    while (path.length > 0) {
      const top = path.at(-1)!;
      const { at } = top;
      if (top.child === 0) {
        order[at] = low[at] = count;
        count += 1;
        open.push(at);
        isOpen[at] = true;
      }
      const to = next[at]![top.child];
      top.child += 1;
      if (to !== undefined) {
        if (order[to] === -1) path.push({ at: to, child: 0 });
        else if (isOpen[to]) low[at] = Math.min(low[at]!, order[to]!);
        continue;
      }
      path.pop();
      const parent = path.at(-1);
      if (parent) low[parent.at] = Math.min(low[parent.at]!, low[at]!);
      if (low[at] !== order[at]) continue;
      const members = open.splice(open.lastIndexOf(at));
      members.forEach((member) => (isOpen[member] = false));
      if (members.length > 1 || loops.has(at)) found.push(members.sort((a, b) => a - b));
    }
  }
  return found;
}

function loopsIn(flows: readonly (Flow | null)[], writers: ReadonlyMap<string, readonly number[]>, edges: readonly Edge[]): number[][] {
  const between = edges.filter(({ from, to }) => flows[from]!.role !== "draw" && flows[to]!.role !== "draw");
  const joined = new Set<string>();
  for (;;) {
    const known = joined.size;
    const found = cycles(flows.length, [...between, ...[...joined].flatMap((name) => chained(writers.get(name) ?? []))]);
    found.flat().forEach((at) => flows[at]!.role !== "start" && flows[at]!.writes.forEach((name) => joined.add(name)));
    if (joined.size === known) return found;
  }
}

const turnedDown = (flow: Flow): Flow => ({ role: "refused", now: new Set(), past: new Set(), writes: flow.writes });

export function scheduled(given: readonly (Flow | null)[]): Schedule {
  const flows = [...given];
  const refused = new Map<number, string>();
  const turnDown = (at: number, reason: string) => {
    flows[at] = turnedDown(flows[at]!);
    refused.set(at, reason);
  };
  const writers = writersOf(flows);
  flows.forEach((flow, at) => {
    const lost = flow?.role === "start" ? flow.writes.find((name) => writers.get(name)?.some((writer) => flows[writer]!.role === "refused")) : undefined;
    if (lost !== undefined) turnDown(at, startReason(lost));
  });

  const edges = edgesOf(flows, writers);
  const loops = edges.some(({ kind }) => kind !== "order") ? loopsIn(flows, writers, edges) : [];
  const tangled = loops.flat().filter((at) => flows[at]!.role === "start");
  if (tangled.length > 0) return { steps: [], refused, stranded: new Map(), tangled };

  const live = loops.filter((members) => members.every((at) => flows[at]!.role !== "refused"));
  const loopOf = new Map(live.flatMap((members) => members.map((at) => [at, members] as const)));
  const dead = new Set(loops.flat().filter((at) => !loopOf.has(at)));
  const lostBeside = new Map(loops.flatMap((members) => {
    const lost = members.find((at) => flows[at]!.role === "refused");
    return lost === undefined ? [] : members.map((at) => [at, partnerReason(flows[lost]!.writes[0]!)] as const);
  }));
  const stranded = new Map(edges.flatMap(({ from, to, kind }) => {
    const reason = flows[to]!.role === "draw" ? (dead.has(from) ? MIDWAY : undefined) : lostBeside.get(to);
    return kind === "carried" && reason !== undefined ? [[to, reason] as const] : [];
  }));
  const kept = edges.filter(({ from, to, kind }) => kind === "order" || loopOf.has(from) || (kind === "carried" && flows[to]!.role === "draw" && !dead.has(from)));
  const midway = new Set(cycles(flows.length, [...kept, ...live.flatMap(chained)]).flat().filter((at) => flows[at]!.role === "draw"));
  midway.forEach((at) => turnDown(at, MIDWAY));

  const before = new Map<number, number[]>();
  for (const { from, to } of kept) if (!midway.has(from) && !midway.has(to)) append(before, to, from);
  const steps: Step[] = [];
  const placed = new Set<number>();
  const place = (at: number) => {
    if (placed.has(at)) return;
    const members = loopOf.get(at) ?? [at];
    members.forEach((member) => placed.add(member));
    members.flatMap((member) => before.get(member) ?? []).sort((a, b) => a - b).forEach(place);
    steps.push(loopOf.has(at) ? { kind: "loop", members } : { kind: "one", at });
  };
  flows.forEach((flow, at) => {
    const members = loopOf.get(at);
    if (flow && (!members || at === members.at(-1))) place(at);
  });
  return { steps, refused, stranded, tangled };
}
