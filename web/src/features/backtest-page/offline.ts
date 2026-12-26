import { object, subject } from "../../lib/josa";
import { callSpans, setCallArg } from "./codeText";

export type SpeechMode = "new" | "edit";

export interface Interpretation {
  ok: boolean;
  source: string;
  understood: string[];
  unread: string[];
}

export interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
}

type PeriodCode = "1D" | "1W" | "1M";

interface Draft {
  period: PeriodCode | null;
  entries: Array<{ expr: string; label: string }>;
  sells: Array<{ expr: string; label: string }>;
  stop: number | null;
  take: number | null;
  trail: number | null;
  time: number | null;
  maxPositions: number | null;
  removals: Set<"stop_loss" | "take_profit" | "trailing_stop" | "time_stop">;
}

interface Rule {
  pattern: RegExp;
  apply: (match: RegExpMatchArray, draft: Draft) => string;
}

const NUM = String.raw`(\d+(?:\.\d+)?)`;
const num = (text: string | undefined) => Number(text);

const RULES: Rule[] = [
  {
    pattern: new RegExp(String.raw`(손절|익절|트레일링(?:\s*스톱)?|시간\s*청산)\s*(?:을|를|은|는)?\s*(?:빼|없애|지워|제거)\S*`, "g"),
    apply: (m, d) => {
      const kind = m[1]!.startsWith("손절") ? "stop_loss" : m[1]!.startsWith("익절") ? "take_profit" : m[1]!.startsWith("트레일링") ? "trailing_stop" : "time_stop";
      d.removals.add(kind);
      return `${m[1]} 빼기`;
    },
  },
  {
    pattern: new RegExp(String.raw`(\d+)\s*일\s*선\s*이탈\S*(?:\s*(?:시|하면|이면))?(?:\s*(?:손절|매도|청산))?`, "g"),
    apply: (m, d) => {
      const n = num(m[1]);
      d.sells.push({ expr: `cross_down(close, sma(close, ${n}))`, label: `${n}일선 이탈` });
      return `${n}일선 이탈에 매도`;
    },
  },
  {
    pattern: new RegExp(String.raw`손절\s*(?:은|을|를|가)?\s*${NUM}\s*%\S*`, "g"),
    apply: (m, d) => {
      d.stop = num(m[1]);
      return `손절 ${m[1]}%`;
    },
  },
  {
    pattern: new RegExp(String.raw`익절\s*(?:은|을|를|가)?\s*${NUM}\s*%\S*`, "g"),
    apply: (m, d) => {
      d.take = num(m[1]);
      return `익절 ${m[1]}%`;
    },
  },
  {
    pattern: new RegExp(String.raw`트레일링(?:\s*스톱)?\s*(?:은|을|를|가)?\s*${NUM}\s*%\S*`, "g"),
    apply: (m, d) => {
      d.trail = num(m[1]);
      return `트레일링 스톱 ${m[1]}%`;
    },
  },
  {
    pattern: new RegExp(String.raw`(\d+)\s*(?:일|봉)\s*(?:보유|뒤\s*(?:청산|매도)|지나면\s*(?:청산|매도)?)\S*`, "g"),
    apply: (m, d) => {
      d.time = num(m[1]);
      return `${m[1]}봉 보유 뒤 청산`;
    },
  },
  {
    pattern: new RegExp(String.raw`(?:최대\s*)?(\d+)\s*종목\S*`, "g"),
    apply: (m, d) => {
      d.maxPositions = num(m[1]);
      return `최대 ${m[1]}종목`;
    },
  },
  {
    pattern: /(주봉|월봉|일봉)\s*(?:기준|으로|로)?\S*/g,
    apply: (m, d) => {
      d.period = m[1] === "주봉" ? "1W" : m[1] === "월봉" ? "1M" : "1D";
      return `${m[1]} 전략`;
    },
  },
  {
    pattern: new RegExp(String.raw`(\d+)\s*일\s*신고가\S*`, "g"),
    apply: (m, d) => {
      d.entries.push({ expr: `close > shift(highest(high, ${m[1]}), 1)`, label: `${m[1]}일 신고가 돌파` });
      return `${m[1]}일 신고가 돌파`;
    },
  },
  {
    pattern: new RegExp(String.raw`(\d+)\s*일\s*신저가\S*`, "g"),
    apply: (m, d) => {
      d.entries.push({ expr: `close < shift(lowest(low, ${m[1]}), 1)`, label: `${m[1]}일 신저가 이탈` });
      return `${m[1]}일 신저가 이탈`;
    },
  },
  {
    pattern: new RegExp(String.raw`(?:(\d+)\s*일\s*선(?:이|과|와)?\s*(\d+)\s*일\s*선(?:을|를)?\s*)?(골든|데드)\s*크로스\S*`, "g"),
    apply: (m, d) => {
      const [fast, slow] = [m[1] ? num(m[1]) : 5, m[2] ? num(m[2]) : 20];
      const up = m[3] === "골든";
      d.entries.push({ expr: `${up ? "cross_up" : "cross_down"}(sma(close, ${fast}), sma(close, ${slow}))`, label: `${fast}일선·${slow}일선 ${up ? "골든" : "데드"}크로스` });
      return `${fast}일선·${slow}일선 ${up ? "골든" : "데드"}크로스`;
    },
  },
  {
    pattern: new RegExp(String.raw`RSI\s*(?:\(\s*(\d+)\s*\)\s*)?(?:이|가)?\s*${NUM}\s*(이하|미만|아래|이상|초과|위)\S*`, "gi"),
    apply: (m, d) => {
      const length = m[1] ? num(m[1]) : 14;
      const below = ["이하", "미만", "아래"].includes(m[3]!);
      const op = m[3] === "이하" ? "<=" : m[3] === "이상" ? ">=" : below ? "<" : ">";
      d.entries.push({ expr: `rsi(close, ${length}) ${op} ${m[2]}`, label: `RSI ${m[2]} ${m[3]}` });
      return `RSI(${length}) ${m[2]} ${m[3]}`;
    },
  },
  {
    pattern: new RegExp(String.raw`(거래대금|거래량)\s*(?:이|가)?\s*(?:(\d+)\s*일\s*평균의?\s*)?${NUM}\s*배\S*`, "g"),
    apply: (m, d) => {
      const field = m[1] === "거래대금" ? "value" : "volume";
      const n = m[2] ? num(m[2]) : 20;
      d.entries.push({ expr: `${field} > sma(${field}, ${n}) * ${m[3]}`, label: `${m[1]} ${n}일 평균의 ${m[3]}배` });
      return `${subject(m[1]!)} ${n}일 평균의 ${m[3]}배 넘음`;
    },
  },
  {
    pattern: /(?:이평\s*)?정배열\S*/g,
    apply: (_m, d) => {
      d.entries.push({ expr: "sma(close, 5) > sma(close, 20) and sma(close, 20) > sma(close, 60)", label: "5·20·60일선 정배열" });
      return "5·20·60일선 정배열";
    },
  },
  {
    pattern: new RegExp(String.raw`(\d+)\s*일\s*선\s*(?:위|돌파|상향\s*돌파)\S*`, "g"),
    apply: (m, d) => {
      d.entries.push({ expr: `close > sma(close, ${m[1]})`, label: `종가가 ${m[1]}일선 위` });
      return `종가가 ${m[1]}일선 위`;
    },
  },
];

const FILLER = new Set(
  [
    "매수", "매수해", "매수해줘", "매수하고", "매수하면", "매수,", "사", "산다", "사줘", "사고", "살", "매도", "팔고", "판다", "팔아",
    "하면", "이면", "면", "때", "일", "시", "에서", "에", "로", "으로", "을", "를", "이", "가", "은", "는", "와", "과", "및", "그리고", "고", "하고",
    "해줘", "해", "줘", "주세요", "추가", "추가해줘", "추가해", "넣어줘", "넣어", "바꿔줘", "바꿔", "변경", "변경해줘", "조건", "조건으로", "조건을", "전략",
    "돌파하면", "돌파", "넘으면", "넘고", "되면", "기준", "기준으로", "만들어줘", "만들어", "시작", "하는", "하자", "할", "때에", "경우", "으면", "고르고",
  ],
);

function leftovers(rest: string): string[] {
  return rest
    .split(/[\s,.!?·]+/)
    .map((w) => w.trim())
    .filter((w) => w.length > 0 && !FILLER.has(w));
}

function emptyDraft(): Draft {
  return { period: null, entries: [], sells: [], stop: null, take: null, trail: null, time: null, maxPositions: null, removals: new Set() };
}

function read(sentence: string): { draft: Draft; understood: string[]; unread: string[] } {
  const draft = emptyDraft();
  const understood: string[] = [];
  let rest = ` ${sentence} `;
  for (const rule of RULES) {
    rest = rest.replace(rule.pattern, (...args) => {
      const match = args.slice(0, -2) as unknown as RegExpMatchArray;
      understood.push(rule.apply(match, draft));
      return " ";
    });
  }
  return { draft, understood, unread: leftovers(rest) };
}

const wholeNumber = (value: number) => (Number.isInteger(value) ? String(value) : String(value));

function quote(text: string): string {
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function build(draft: Draft, name: string): string {
  const lines = [`strategy(${quote(name)}, period="${draft.period ?? "1D"}")`, ""];
  draft.entries.forEach((entry, index) => lines.push(`c${index + 1} = ${entry.expr}`));
  lines.push("");
  const when = draft.entries.map((_, index) => `c${index + 1}`).join(" and ");
  lines.push(`buy(when=${when}, max_positions=${draft.maxPositions ?? 10})`);
  for (const sell of draft.sells) lines.push(`sell(when=${sell.expr}, label=${quote(sell.label)})`);
  if (draft.stop !== null) lines.push(`stop_loss(${wholeNumber(draft.stop)})`);
  if (draft.take !== null) lines.push(`take_profit(${wholeNumber(draft.take)})`);
  if (draft.trail !== null) lines.push(`trailing_stop(${wholeNumber(draft.trail)})`);
  if (draft.time !== null) lines.push(`time_stop(${wholeNumber(draft.time)})`);
  return `${lines.join("\n")}\n`;
}

const CALL_LINE = (name: string) => new RegExp(String.raw`^(\s*)${name}\(.*\)\s*(#.*)?$`);

function setCallLine(lines: string[], name: string, text: string): string[] {
  const at = lines.findIndex((line) => CALL_LINE(name).test(line));
  if (at >= 0) return lines.map((line, i) => (i === at ? text : line));
  return appendAction(lines, text);
}

function setHoldLine(lines: string[], bars: number): string[] {
  const at = lines.findIndex((line) => CALL_LINE("time_stop").test(line));
  if (at < 0) return appendAction(lines, `time_stop(${wholeNumber(bars)})`);
  return lines.map((line, i) => (i === at ? setCallArg(line, callSpans(line, "time_stop")[0]!, { name: "bars", position: 0 }, wholeNumber(bars)) : line));
}

function appendAction(lines: string[], text: string): string[] {
  let end = lines.length;
  while (end > 0 && lines[end - 1]!.trim() === "") end -= 1;
  return [...lines.slice(0, end), text, ...lines.slice(end)];
}

function argEnd(line: string, from: number): number {
  let depth = 0;
  let quoteChar: string | null = null;
  for (let i = from; i < line.length; i += 1) {
    const c = line[i]!;
    if (quoteChar) {
      if (c === "\\") i += 1;
      else if (c === quoteChar) quoteChar = null;
      continue;
    }
    if (c === '"' || c === "'") quoteChar = c;
    else if (c === "(") depth += 1;
    else if (c === ")") {
      if (depth === 0) return i;
      depth -= 1;
    } else if (c === "," && depth === 0) return i;
  }
  return -1;
}

function editBuy(lines: string[], change: (line: string) => string | null): { lines: string[]; failed: boolean } {
  const at = lines.findIndex((line) => /^\s*buy\(/.test(line));
  if (at < 0) return { lines, failed: true };
  const changed = change(lines[at]!);
  if (changed === null) return { lines, failed: true };
  return { lines: lines.map((line, i) => (i === at ? changed : line)), failed: false };
}

function addEntry(line: string, expr: string): string | null {
  const when = line.indexOf("when=");
  if (when < 0) return null;
  const end = argEnd(line, when + 5);
  if (end < 0) return null;
  return `${line.slice(0, end)} and (${expr})${line.slice(end)}`;
}

function setMaxPositions(line: string, n: number): string | null {
  if (/max_positions\s*=\s*[^,)]+/.test(line)) return line.replace(/max_positions\s*=\s*[^,)]+/, `max_positions=${n}`);
  const close = line.lastIndexOf(")");
  if (close < 0) return null;
  return `${line.slice(0, close)}, max_positions=${n}${line.slice(close)}`;
}

function setPeriod(lines: string[], code: PeriodCode): string[] {
  const at = lines.findIndex((line) => /^\s*strategy\(/.test(line));
  if (at < 0) return [`strategy("내 전략", period="${code}")`, ...lines];
  const line = lines[at]!;
  const next = /period\s*=\s*"[^"]*"/.test(line) ? line.replace(/period\s*=\s*"[^"]*"/, `period="${code}"`) : line.replace(/\)\s*$/, `, period="${code}")`);
  return lines.map((l, i) => (i === at ? next : l));
}

function edit(source: string, draft: Draft): { source: string; failures: string[] } {
  let lines = source.replace(/\n$/, "").split("\n");
  const failures: string[] = [];
  if (draft.period) lines = setPeriod(lines, draft.period);
  for (const entry of draft.entries) {
    const result = editBuy(lines, (line) => addEntry(line, entry.expr));
    if (result.failed) failures.push(`매수 조건에 ${object(`"${entry.label}"`)} 넣을 한 줄짜리 buy(when=…)를 찾지 못했습니다`);
    lines = result.lines;
  }
  if (draft.maxPositions !== null) {
    const result = editBuy(lines, (line) => setMaxPositions(line, draft.maxPositions!));
    if (result.failed) failures.push("한 줄짜리 buy(…)를 찾지 못해 종목 수를 바꾸지 못했습니다");
    lines = result.lines;
  }
  for (const sell of draft.sells) {
    const text = `sell(when=${sell.expr}, label=${quote(sell.label)})`;
    const at = lines.findIndex((line) => /^\s*sell\(/.test(line) && line.includes(quote(sell.label)));
    lines = at >= 0 ? lines.map((line, i) => (i === at ? text : line)) : appendAction(lines, text);
  }
  if (draft.stop !== null) lines = setCallLine(lines, "stop_loss", `stop_loss(${wholeNumber(draft.stop)})`);
  if (draft.take !== null) lines = setCallLine(lines, "take_profit", `take_profit(${wholeNumber(draft.take)})`);
  if (draft.trail !== null) lines = setCallLine(lines, "trailing_stop", `trailing_stop(${wholeNumber(draft.trail)})`);
  if (draft.time !== null) lines = setHoldLine(lines, draft.time);
  for (const name of draft.removals) {
    const before = lines.length;
    lines = lines.filter((line) => !CALL_LINE(name).test(line));
    if (lines.length === before) failures.push(`지울 ${name}(…) 줄이 없습니다`);
  }
  return { source: `${lines.join("\n")}\n`, failures };
}

export function interpret(sentence: string, source: string, mode: SpeechMode): Interpretation {
  const { draft, understood, unread } = read(sentence);
  if (understood.length === 0) return { ok: false, source, understood, unread: unread.length > 0 ? unread : [sentence.trim()] };
  if (unread.length > 0) return { ok: false, source, understood, unread };
  if (mode === "new") {
    if (draft.entries.length === 0) return { ok: false, source, understood, unread: ["매수 조건(예: 60일 신고가, 골든크로스, RSI 30 이하)을 찾지 못했습니다"] };
    return { ok: true, source: build(draft, sentence.trim().slice(0, 40)), understood, unread: [] };
  }
  const edited = edit(source, draft);
  if (edited.failures.length > 0) return { ok: false, source, understood, unread: edited.failures };
  return { ok: true, source: edited.source, understood, unread: [] };
}

export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.replace(/\n$/, "").split("\n");
  const b = after.replace(/\n$/, "").split("\n");
  const table: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ kind: "same", text: a[i]! });
      i += 1;
      j += 1;
    } else if (i < a.length && (j >= b.length || table[i + 1]![j]! >= table[i]![j + 1]!)) {
      out.push({ kind: "del", text: a[i]! });
      i += 1;
    } else {
      out.push({ kind: "add", text: b[j]! });
      j += 1;
    }
  }
  return out;
}

export const EXAMPLES: readonly string[] = [
  "60일 신고가를 거래대금 2배로 돌파하면 매수, 손절 8%",
  "5일선이 20일선을 골든크로스하면 매수, 익절 15% 손절 7%, 최대 5종목",
  "RSI 30 이하에서 매수하고 20일 보유, 손절 10%",
  "주봉 기준 정배열이면 매수, 20일선 이탈 시 매도",
];

export const EDIT_EXAMPLES: readonly string[] = [
  "5일선 이탈 손절 추가해줘",
  "손절 10%로 바꿔줘",
  "익절 20% 추가",
  "손절 빼줘",
  "최대 3종목",
  "주봉으로 바꿔줘",
  "RSI 70 이하 조건 추가",
  "트레일링 스톱 12%",
];
