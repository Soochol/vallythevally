import type { ScriptDiagnostic } from "../../../../wasm/script/script";
import { childrenOf, type Expr } from "../expression";
import { freshName } from "../names";
import { declaredVersion } from "./detect";
import { flowOf, scheduled, type Flow } from "./flow";
import { stringValue } from "./input";
import { convertLoop } from "./loop";
import { differs, noted, PineRefusal, type Refusal } from "./operand";
import { NEIGHBOR, START_INSIDE } from "./reasons";
import { isReserved, reservedNames } from "./reserved";
import { strictEnv, type Session } from "./scope";
import { shadeOf, type Shade } from "./shade";
import { pineItems, type PineItem, type PineStatement } from "./source";
import { assignedNames, parseStatement, type Assigned, type CallNode, type Parsed } from "./statement";
import { convertStatement, handleOf, INDENT, type Conversion, type Outcome } from "./statements";
import type { PineContext, PineConversion } from "./types";
import type { PineEnv, PineVersion } from "./translate";

export { looksLikePine } from "./detect";

const HIDDEN = "화면에 그리지 않는 선입니다";
const ADRIFT = "위 블록의 들여쓰기가 없어 어디까지가 블록인지 알 수 없습니다";
const MISSING = "log(0)";
const BUILTIN_MISSING = "na";
const MISSING_EACH_BAR = "log(0 * close)";
const TIMEFRAMED = "다른 시간대로 계산하는 지표(timeframe)는 옮길 수 없습니다";

interface Planned {
  readonly item: PineItem;
  readonly parsed: Parsed | null;
  readonly assigned: readonly Assigned[];
}

interface Indicator {
  readonly at: number;
  readonly title: string | null;
  readonly overlay: boolean;
  readonly timeframed: boolean;
  readonly limited: boolean;
}

interface Plan {
  readonly changing: ReadonlySet<string>;
  readonly version: PineVersion;
  readonly statements: readonly Planned[];
  readonly lastReassign: ReadonlyMap<string, number>;
  readonly renames: ReadonlyMap<string, string>;
  readonly naName: string;
  readonly barName: string;
  readonly pastName: (name: string, bars: number) => string;
  readonly adriftFrom: number;
  readonly indicator: Indicator | null;
}

function indicatorOf(call: CallNode, at: number): Indicator {
  const argument = (name: string, position: number) => call.args.find((arg) => arg.name === name)?.value ?? call.args.filter((arg) => arg.name === null)[position]?.value ?? null;
  const overlay = argument("overlay", 2);
  const timeframe = argument("timeframe", 7);
  return {
    at,
    title: stringValue(argument("title", 0))?.replace(/\s+/g, " ").trim() || null,
    overlay: overlay?.kind === "name" && overlay.name === "true",
    timeframed: timeframe !== null && stringValue(timeframe) !== "",
    limited: call.args.some((arg) => arg.name === "calc_bars_count"),
  };
}

function renaming(statements: readonly Planned[], taken: ReadonlySet<string>): Pick<Plan, "renames" | "naName" | "barName" | "pastName"> {
  const names = [...new Set(statements.flatMap((one) => one.assigned.map((each) => each.name)))];
  const used = new Set([...reservedNames(), ...taken, ...names]);
  const renames = new Map<string, string>();
  for (const name of names) {
    if (!isReserved(name) && !taken.has(name)) continue;
    const base = name.startsWith("__") ? `v${name.replace(/^_+/, "_")}` : name;
    const renamed = freshName(base, used, "_");
    used.add(renamed);
    renames.set(name, renamed);
  }
  const pasts = new Map<string, string>();
  const pastName = (name: string, bars: number) => {
    const key = `${name} ${bars}`;
    const made = pasts.get(key) ?? freshName(`${renames.get(name) ?? name}_prev${bars === 1 ? "" : bars}`, used, "_");
    pasts.set(key, made);
    used.add(made);
    return made;
  };
  const naName = freshName("na", new Set([...taken, ...names]), "_");
  const barName = freshName("bar", used, "_");
  return { renames, naName, barName, pastName };
}

const CHOOSING = new Set(["?", "if", "switch"]);

function changingNames(statements: readonly Planned[]): ReadonlySet<string> {
  const changing = new Set<string>();
  for (const { item, assigned } of statements) {
    if (item.kind === "gap" || assigned.length === 0) continue;
    if (item.tokens.some((token) => CHOOSING.has(token.text) || changing.has(token.text))) assigned.forEach(({ name }) => changing.add(name));
  }
  return changing;
}

const isChanging = (node: Expr, changing: ReadonlySet<string>): boolean =>
  node.kind === "conditional" || (node.kind === "name" && (changing.has(node.name) || node.name === "color.from_gradient")) || childrenOf(node).some((child) => isChanging(child, changing));

function planned(text: string, context: PineContext): Plan {
  const statements = pineItems(text).map((item): Planned => (item.kind === "gap" ? { item, parsed: null, assigned: [] } : { item, parsed: parseStatement(item), assigned: assignedNames(item) }));
  const lastReassign = new Map<string, number>();
  const seen = new Set<string>();
  statements.forEach(({ assigned }, at) => {
    for (const { name, op } of assigned) {
      if (op !== "=" || seen.has(name)) lastReassign.set(name, at);
      seen.add(name);
    }
  });
  const declaring = statements.findIndex(({ parsed }) => parsed?.kind === "call" && parsed.name === "indicator");
  const call = statements[declaring]?.parsed;
  const version = declaredVersion(text);
  const adrift = statements.findIndex(({ item }, at) => item.kind === "statement" && item.unindented && at !== declaring);
  return {
    version: version === 5 || version === 6 ? version : null,
    statements,
    changing: changingNames(statements),
    lastReassign,
    adriftFrom: adrift < 0 ? statements.length : adrift,
    indicator: call?.kind === "call" ? indicatorOf(call.call, declaring) : null,
    ...renaming(statements, context.takenNames ?? new Set()),
  };
}

interface Owner {
  readonly at: number;
  readonly row: number | null;
}

interface Built {
  readonly result: Omit<PineConversion, "fits">;
  readonly owners: readonly (Owner | null)[];
  readonly broken: readonly (readonly [number, Refusal])[];
}

const whole = (reason: string): Refusal => ({ reason, row: null });

function refusalOf({ indicator, adriftFrom }: Plan, at: number, forced: ReadonlyMap<number, Refusal>): Refusal | null {
  return forced.get(at) ?? (indicator?.timeframed ? whole(TIMEFRAMED) : at > adriftFrom ? whole(ADRIFT) : null);
}

function flowsOf(plan: Plan, forced: ReadonlyMap<number, Refusal>): (Flow | null)[] {
  return plan.statements.map(({ parsed, assigned }, at) => (parsed ? flowOf({ parsed, assigned, refused: refusalOf(plan, at, forced) !== null }) : null));
}

function heldShade(session: Session, name: string): Shade | null {
  const binding = session.bindings.get(name);
  return binding?.kind === "tainted" ? binding.shade : null;
}

function assignedShade(session: Session, env: PineEnv, parsed: Parsed | null, name: string): Shade | null {
  const value = parsed?.kind === "refused" ? parsed.color : parsed?.kind === "declare" ? parsed.value : null;
  if (!value || session.lastReassign.has(name)) return null;
  try {
    return shadeOf(value, env, (held) => heldShade(session, held));
  } catch (error) {
    if (error instanceof PineRefusal) return null;
    throw error;
  }
}

const commented = (comment: string) => (comment === "" ? "" : `  # ${comment}`);

function build(plan: Plan, context: PineContext, forced: ReadonlyMap<number, Refusal>): Built {
  const { indicator } = plan;
  const session: Session = { version: plan.version, bindings: new Map(), lastReassign: plan.lastReassign, rename: (name) => plan.renames.get(name) ?? name, naName: plan.naName, barName: plan.barName, done: new Set(), loop: null };
  const used = new Set(context.takenLabels);
  const alerts = new Set(context.takenAlerts);
  const lines: string[] = [];
  const owners: (Owner | null)[] = [];
  const counts = { moved: 0, differing: 0, refused: 0 };
  let usedMissing = false;
  let branched = false;
  const flows = flowsOf(plan, forced);
  const schedule = scheduled(flows);
  const broken = schedule.tangled.map((at): readonly [number, Refusal] => [at, whole(START_INSIDE)]);
  const stranded: (readonly [number, Refusal])[] = [];
  const kept = new Set(flows.flatMap((flow) => (flow?.role === "start" ? flow.writes : [])));

  const write = (line: string, owner: Owner | null = null) => {
    lines.push(line);
    owners.push(owner);
  };
  const refuseLines = (item: PineStatement, { reason, row }: Refusal) => {
    for (const [i, line] of item.lines.entries()) {
      if (line.trim() === "") write("");
      else {
        write(`# ${line.trimEnd()}  ← ${row === null || row === i ? reason : NEIGHBOR}`);
        counts.refused += 1;
      }
    }
  };

  const gapLine = (line: string) => (line.trim() === "" ? "" : `#${line.trim().slice(2)}`);
  const gapsBefore = (at: number): string[] => {
    const gaps: string[] = [];
    for (let i = at - 1; i >= 0; i -= 1) {
      const { item } = plan.statements[i]!;
      if (item.kind !== "gap") break;
      gaps.unshift(gapLine(item.line));
    }
    return gaps;
  };
  const conversionAt = (at: number): Conversion => {
    const env = strictEnv(session);
    return { session, env, alerts, guarded: false, context: { env, at, used, changingColor: (node) => isChanging(node, plan.changing), handle: (name) => handleOf(session, name), shade: (name) => heldShade(session, name) } };
  };
  const writeMoved = (item: PineStatement, moved: Outcome["lines"], at: number, indent = "") => {
    moved.forEach(({ code, notes, line }, i) => {
      const pad = `${indent}${/^ */.exec(code)![0]}`;
      line?.above.forEach((above) => write(`${pad}${gapLine(above)}`));
      const comments = line?.comments ?? (i === 0 ? item.comments : []);
      write(`${indent}${code}${commented(noted(comments.join(" "), notes))}`, { at, row: line?.row ?? null });
      branched ||= line !== undefined;
      counts.moved += 1;
      if (notes.some((note) => note.differs)) counts.differing += 1;
    });
  };

  const convertAt = (at: number) => {
    const { item, parsed, assigned } = plan.statements[at]!;
    if (item.kind === "gap") return;
    if (indicator && at === indicator.at && !forced.has(at)) {
      const limit = indicator.limited ? [differs("계산하는 봉 수 제한(calc_bars_count)은 옮기지 않았습니다")] : [];
      const comment = noted(item.comments.join(" "), limit);
      if (indicator.title !== null) write(`# 지표 이름: ${indicator.title}${comment === "" ? "" : ` · ${comment}`}`);
      return;
    }
    const conversion = conversionAt(at);
    const { env } = conversion;
    let outcome: Outcome | null = null;
    const midway = schedule.refused.get(at);
    let refusal = refusalOf(plan, at, forced) ?? (midway === undefined ? null : whole(midway));
    if (refusal === null) {
      try {
        outcome = convertStatement(conversion, parsed!);
      } catch (error) {
        if (!(error instanceof PineRefusal)) throw error;
        refusal = { reason: error.message, row: error.row };
      }
    }
    const bound = new Set(outcome?.binds.map(([name]) => name));
    if (!outcome || outcome.hidden) {
      refuseLines(item, refusal ?? whole(HIDDEN));
      if (refusal !== null && flows[at]!.role === "assign" && flows[at]!.writes.some((name) => kept.has(name))) broken.push([at, refusal]);
      for (const { name } of assigned) if (!bound.has(name)) session.bindings.set(name, { kind: "tainted", shade: assignedShade(session, env, parsed, name) });
    }
    if (!outcome) return;
    const reason = schedule.stranded.get(at);
    if (reason !== undefined) stranded.push([at, whole(reason)]);
    for (const [name, binding] of outcome.binds) session.bindings.set(name, binding);
    if (outcome.label !== null) used.add(outcome.label);
    if (outcome.alert !== null) alerts.add(outcome.alert);
    if (outcome.hidden) return;
    usedMissing ||= env.usedMissing;
    writeMoved(item, outcome.lines, at);
  };

  const convertLoopOf = (members: readonly number[]) => {
    const statements = members.map((at) => ({ at, parsed: plan.statements[at]!.parsed!, writes: plan.statements[at]!.assigned.map(({ name }) => name) }));
    const loop = convertLoop(session, statements, { conversion: () => conversionAt(members[0]!), pastName: plan.pastName });
    if (loop.kind === "refused") {
      broken.push([loop.at, loop.refusal]);
      for (const name of new Set(statements.flatMap(({ writes }) => writes))) session.bindings.set(name, { kind: "tainted", shade: null });
      return;
    }
    const last: Owner = { at: members.at(-1)!, row: null };
    usedMissing ||= loop.usedMissing;
    if (gapsBefore(members[0]!).includes("")) write("");
    loop.before.forEach((line) => write(line, last));
    write(`for ${plan.barName} in bars:`, last);
    for (const at of members) {
      gapsBefore(at).filter((line) => line !== "").forEach((line) => write(`${INDENT}${line}`));
      writeMoved(plan.statements[at]!.item as PineStatement, loop.bodies.get(at)!, at, INDENT);
    }
    loop.after.forEach((line) => write(`${INDENT}${line}`, last));
  };

  for (const step of schedule.steps) {
    if (step.kind === "loop") {
      convertLoopOf(step.members);
      step.members.forEach((at) => session.done.add(at));
    } else {
      gapsBefore(step.at).forEach((line) => write(line));
      convertAt(step.at);
      session.done.add(step.at);
    }
  }
  gapsBefore(plan.statements.length).forEach((line) => write(line));

  if (usedMissing && !(branched && plan.naName === BUILTIN_MISSING)) {
    lines.unshift(`${plan.naName} = ${branched ? MISSING_EACH_BAR : MISSING}  # 값이 없는 봉`);
    owners.unshift(null);
  }
  return {
    owners,
    broken: broken.length > 0 ? broken : stranded,
    result: { source: lines.join("\n"), title: indicator?.title ?? null, overlay: indicator?.overlay ?? null, movedLines: counts.moved, differingLines: counts.differing, refusedLines: counts.refused },
  };
}

const isWholeSource = ({ category, line, col }: ScriptDiagnostic) => category === "limit" && line === 1 && col === 1;

export function convertPine(text: string, context: PineContext): PineConversion {
  const plan = planned(text, context);
  const forced = new Map<number, Refusal>();
  for (;;) {
    const { result, owners, broken } = build(plan, context, forced);
    if (broken.length > 0) {
      broken.forEach(([at, refusal]) => forced.set(at, refusal));
      continue;
    }
    const analysis = context.analyze(result.source);
    if (analysis.ok) return { ...result, fits: true };
    if (analysis.diagnostics.some(isWholeSource)) return { ...result, fits: false };
    const known = forced.size;
    for (const diagnostic of analysis.diagnostics) {
      const owner = owners[diagnostic.line - 1];
      if (owner && !forced.has(owner.at)) forced.set(owner.at, { reason: diagnostic.message, row: owner.row });
    }
    if (forced.size === known) return { ...result, fits: true };
  }
}
