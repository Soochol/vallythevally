import { blockEnd, codeCalls, codeLines, continuesBlock, isCode, targetsOf, type CodeCall, type CodeLine, type CodeToken } from "../../custom-indicator/code/lexer";

interface Statement {
  from: number;
  to: number;
  lines: CodeLine[];
  defines: ReadonlySet<string>;
  locals: ReadonlySet<string>;
  reads: ReadonlySet<string>;
}

interface Range {
  start: number;
  end: number;
}

interface BuyPart {
  statements: Statement[];
  buy: Statement;
  when: Range;
  universe: Statement | null;
  behind: Statement[];
}

export type BuyPartSwap = { ok: true; source: string } | { ok: false; reason: string };

type Reading = { ok: true; part: BuyPart } | { ok: false; reason: string };

const KEYWORDS = new Set(["def", "if", "elif", "else", "for", "in", "and", "or", "not", "return", "True", "False", "None"]);

const tokensOf = (lines: CodeLine[]) => lines.flatMap((line) => line.tokens.filter(isCode));

function namesRead(tokens: readonly CodeToken[]): CodeToken[] {
  let depth = 0;
  return tokens.filter((token, at) => {
    if (token.text === "(" || token.text === "[") depth += 1;
    else if (token.text === ")" || token.text === "]") depth -= 1;
    const keywordArgument = depth > 0 && tokens[at + 1]?.text === "=";
    return token.kind === "name" && !KEYWORDS.has(token.text) && tokens[at - 1]?.text !== "." && !keywordArgument;
  });
}

function statementOf(lines: CodeLine[]): Statement {
  const head = tokensOf(lines.slice(0, 1));
  const targets = lines.flatMap((line) => targetsOf(line).map((token) => token.text));
  const loops = lines.flatMap((line) => {
    const [first, variable] = line.tokens.filter(isCode);
    return first?.text === "for" && variable ? [variable.text] : [];
  });
  const defined = head[0]?.text === "def" ? head[1]?.text : undefined;
  const locals = new Set(defined === undefined ? loops : [...targets, ...namesRead(head.slice(2)).map((token) => token.text), ...loops]);
  const defines = new Set(defined === undefined ? targets.filter((name) => !locals.has(name)) : [defined]);
  const reads = new Set(namesRead(tokensOf(lines)).map((token) => token.text).filter((name) => !locals.has(name)));
  return { from: lines[0]!.from, to: lines.at(-1)!.to, lines, defines, locals, reads };
}

function statementsOf(source: string): Statement[] {
  const lines = codeLines(source);
  const statements: Statement[] = [];
  for (let at = 0; at < lines.length; at += 1) {
    if (!lines[at]!.tokens.some(isCode)) continue;
    const end = blockEnd(lines, at);
    const taken = [lines[at]!];
    while (lines[at + 1] && lines[at + 1]!.to <= end) taken.push(lines[(at += 1)]!);
    statements.push(statementOf(taken.filter((line, index) => index === 0 || (line.tokens.some(isCode) && continuesBlock(line)))));
  }
  return statements;
}

function behindNames(names: Iterable<string>, pool: Statement[]): Statement[] {
  const found = new Set<Statement>();
  const seen = new Set<string>();
  const queue = [...names];
  for (const name of queue) {
    if (seen.has(name)) continue;
    seen.add(name);
    for (const statement of pool) {
      if (found.has(statement) || !statement.defines.has(name)) continue;
      found.add(statement);
      queue.push(...statement.reads);
    }
  }
  return pool.filter((statement) => found.has(statement));
}

const headCall = (statement: Statement) => {
  const [name, open] = tokensOf(statement.lines.slice(0, 1));
  return name?.kind === "name" && open?.text === "(" ? name.text : null;
};

const rangeOf = ({ from, to }: { from: number; to: number }): Range => ({ start: from, end: to });

const within = (token: { from: number; to: number }, { start, end }: Range) => start <= token.from && token.to <= end;

function onlyStatement(source: string, statements: Statement[], calls: CodeCall[], name: string): Statement | null | "unreadable" {
  const written = calls.filter((call) => call.name === name);
  if (written.length === 0) return null;
  const statement = statements.find((item) => headCall(item) === name);
  return written.length === 1 && statement && source.slice(statement.from, written[0]!.from).trim() === "" ? statement : "unreadable";
}

const BAR_PERIOD_WHEN_UNWRITTEN = "1D";

function barPeriod(source: string) {
  const call = codeCalls(source).find((item) => item.name === "strategy");
  const written = call?.args.find((arg) => arg.keyword === "period");
  const code = written ? source.slice(written.from, written.to).replace(/^(["'])(.*)\1$/, "$2") : BAR_PERIOD_WHEN_UNWRITTEN;
  return { code, written, call };
}

function periodEdits(target: string, donor: string) {
  const from = barPeriod(donor).code;
  const into = barPeriod(target);
  if (into.code === from) return [];
  if (into.written) return [{ start: into.written.from, end: into.written.to, text: JSON.stringify(from) }];
  const after = into.call?.args[0]?.to;
  return after === undefined ? [] : [{ start: after, end: after, text: `, period=${JSON.stringify(from)}` }];
}

function readBuyPart(source: string): Reading {
  const statements = statementsOf(source);
  const calls = codeCalls(source);
  const buy = onlyStatement(source, statements, calls, "buy");
  if (buy === null) return { ok: false, reason: "코드에 사는 조건(buy)이 없어 살 때만 바꿀 수 없습니다" };
  if (buy === "unreadable") return { ok: false, reason: "사는 조건(buy)이 여러 개이거나 블록 안에 있어 살 때만 바꿀 수 없습니다" };
  const call = calls.find((item) => item.name === "buy")!;
  const condition = call.args.find((arg) => arg.keyword === "when") ?? call.args.find((arg) => arg.keyword === null);
  if (!condition) return { ok: false, reason: "buy에서 사는 조건(when)을 찾지 못해 살 때만 바꿀 수 없습니다" };
  const universe = onlyStatement(source, statements, calls, "universe");
  if (universe === "unreadable") return { ok: false, reason: "대상 종목(universe)이 여러 개이거나 블록 안에 있어 살 때만 바꿀 수 없습니다" };
  const when = { start: condition.from, end: condition.to };
  const roots = [...namesRead(condition.tokens).map((token) => token.text), ...(universe?.reads ?? [])];
  const behind = behindNames(roots, statements.filter((item) => item !== buy && item !== universe));
  return { ok: true, part: { statements, buy, when, universe, behind } };
}

function ownedByBuyOnly({ statements, buy, when, universe, behind }: BuyPart): Statement[] {
  const rest = statements.filter((item) => item !== buy && item !== universe && !behind.includes(item));
  const otherArguments = namesRead(tokensOf(buy.lines).filter((token) => !within(token, when))).map((token) => token.text);
  const shared = behindNames([...rest.flatMap((item) => [...item.reads]), ...otherArguments], behind);
  return behind.filter((item) => !shared.includes(item));
}

function renamed(source: string, range: Range, names: ReadonlyMap<string, string>): string {
  const tokens = codeLines(source.slice(range.start, range.end)).flatMap((line) => line.tokens.filter(isCode));
  const read = namesRead(tokens).filter((token) => names.has(token.text));
  const text = source.slice(range.start, range.end);
  return read.reduceRight((next, token) => next.slice(0, token.from) + names.get(token.text)! + next.slice(token.to), text);
}

const namesIn = (tokens: readonly CodeToken[]) => tokens.flatMap((token) => (token.kind === "name" ? [token.text] : []));

function freshNames(taken: ReadonlySet<string>, wanted: ReadonlySet<string>): Map<string, string> {
  const used = new Set([...taken, ...wanted]);
  const names = new Map<string, string>();
  for (const name of wanted) {
    if (!taken.has(name)) continue;
    let at = 2;
    while (used.has(`${name}_${at}`)) at += 1;
    used.add(`${name}_${at}`);
    names.set(name, `${name}_${at}`);
  }
  return names;
}

export function withBuyPart(target: string, donor: string): BuyPartSwap {
  const into = readBuyPart(target);
  if (!into.ok) return into;
  const from = readBuyPart(donor);
  if (!from.ok) return from;
  const dropped = [...ownedByBuyOnly(into.part), ...(into.part.universe ? [into.part.universe] : [])].sort((a, b) => a.from - b.from);
  const stays = codeLines(target).flatMap((line) => line.tokens.filter(isCode)).filter((token) => !within(token, into.part.when) && !dropped.some((item) => within(token, rangeOf(item))));
  const names = freshNames(new Set(namesIn(stays)), new Set(from.part.behind.flatMap((item) => [...item.defines])));
  const write = (range: Range) => renamed(donor, range, names);
  const head = from.part.universe ? `${write(rangeOf(from.part.universe))}\n\n` : "";
  const body = from.part.behind.map((item) => `${write(rangeOf(item))}\n`).join("");
  const block = body === "" ? head : `${head}${body}\n`;
  const at = Math.min(dropped[0]?.from ?? into.part.buy.from, into.part.buy.from);
  const edits = [
    { start: at, end: at, text: block },
    ...dropped.map((item) => ({ start: item.from, end: Math.min(target.length, item.to + 1), text: "" })),
    { ...into.part.when, text: write(from.part.when) },
    ...periodEdits(target, donor),
  ].sort((a, b) => b.start - a.start || b.end - a.end);
  const source = edits.reduce((text, edit) => text.slice(0, edit.start) + edit.text + text.slice(edit.end), target);
  return { ok: true, source: source.replace(/\n{3,}/g, "\n\n") };
}

function canonical(source: string, { buy, when, universe, behind }: BuyPart): string {
  const userNames = new Set(behind.flatMap((item) => [...item.defines, ...item.locals]));
  const ids = new Map<string, string>();
  const queued = new Set<Statement>();
  const queue: Statement[] = [];
  const spell = (token: CodeToken) => {
    if (token.kind === "number") return String(Number(token.text.replaceAll("_", "")));
    if (token.kind === "string") return JSON.stringify(token.text.slice(1, -1));
    if (token.kind !== "name" || !userNames.has(token.text)) return token.text;
    const id = ids.get(token.text) ?? `@${ids.size}`;
    ids.set(token.text, id);
    for (const item of behind) {
      if (queued.has(item) || !item.defines.has(token.text)) continue;
      queued.add(item);
      queue.push(item);
    }
    return id;
  };
  const spelled = (tokens: readonly CodeToken[]) => tokens.filter((token, at) => !(token.text === "," && /^[)\]]$/.test(tokens[at + 1]?.text ?? ""))).map(spell).join(" ");
  const statement = (item: Statement) => {
    const indents: number[] = [];
    return item.lines.map((line) => {
      const indent = /^[ \t]*/.exec(source.slice(line.from, line.to))![0].length;
      while (indents.length > 0 && indents.at(-1)! >= indent) indents.pop();
      indents.push(indent);
      return `${indents.length} ${spelled(line.tokens.filter(isCode))}`;
    });
  };
  const condition = tokensOf(buy.lines).filter((token) => within(token, when));
  const out = [...(universe ? statement(universe) : []), spelled(condition)];
  for (const item of queue) out.push(...statement(item));
  return out.join("\n");
}

export function sameBuyPart(one: string, other: string): boolean {
  const a = readBuyPart(one);
  const b = readBuyPart(other);
  return a.ok && b.ok && barPeriod(one).code === barPeriod(other).code && canonical(one, a.part) === canonical(other, b.part);
}

export function sellsOnlyAfter(source: string, bars: number): boolean {
  const exits = codeCalls(source).filter((call) => EXIT_CALLS.has(call.name));
  const [only] = exits;
  return exits.length === 1 && only!.name === "time_stop" && only!.args.length === 1 && only!.args[0]!.tokens.length === 1 && only!.args[0]!.tokens[0]!.text === String(bars);
}

const EXIT_CALLS = new Set(["sell", "stop_loss", "take_profit", "trailing_stop", "time_stop", "rebalance"]);
