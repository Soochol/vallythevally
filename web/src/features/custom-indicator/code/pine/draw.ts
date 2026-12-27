import { LEVEL, namesIn, type Expr } from "../expression";
import { MAX_PLOTS, quoted } from "../plots";
import { freshName } from "../names";
import { bindCall, negated, translate, type PineEnv } from "./translate";
import type { BoundCall, PinePair } from "./call";
import { stringValue } from "./input";
import { differs, informs, refuse, shared, wrap, type Note, type Operand } from "./operand";
import { paintedWhen, type Shade } from "./shade";
import type { CallNode } from "./statement";

export interface Handle {
  readonly value: Operand;
  readonly offset: number;
  readonly names: readonly string[];
  readonly notes: readonly Note[];
  readonly at: number;
}

export interface Drawn {
  readonly code: string;
  readonly notes: readonly Note[];
  readonly label: string;
  readonly handle: Handle | null;
  readonly hidden: boolean;
}

export interface DrawContext {
  readonly env: PineEnv;
  readonly at: number;
  readonly used: ReadonlySet<string>;
  changingColor(node: Expr): boolean;
  handle(name: string): Handle;
  shade(name: string): Shade | null;
}

const shape = (params: readonly string[]): PinePair => ({ ours: "plot", differs: null, params });

const SHAPES: Readonly<Record<string, PinePair>> = {
  plot: shape(["series", "title", "color", "linewidth", "style", "trackprice", "histbase", "offset", "join", "editable", "show_last", "display", "format", "precision", "force_overlay", "linestyle"]),
  hline: shape(["price", "title", "color", "linestyle", "linewidth", "editable", "display"]),
  plotshape: shape(["series", "title", "style", "location", "color", "offset", "text", "textcolor", "editable", "size", "show_last", "display", "format", "precision", "force_overlay"]),
  fill: shape(["plot1", "plot2", "color", "title", "editable", "show_last", "fillgaps", "display"]),
  bgcolor: shape(["color", "offset", "editable", "show_last", "title", "display", "force_overlay"]),
  barcolor: shape(["color", "offset", "editable", "show_last", "title", "display"]),
};
const PAINTS = { bgcolor: { ours: "background", stem: "배경색" }, barcolor: { ours: "bar_color", stem: "봉 색" } } as const;
const GRADIENT = ["top_value", "bottom_value", "top_color", "bottom_color"];
const HLINE_NAMES: Readonly<Record<string, string>> = { hline1: "plot1", hline2: "plot2" };
const BARE_NAME = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;

const FIXED_COLOR = informs("조건에 따라 바뀌는 색은 옮기지 않았습니다");
const EVERY_BAR = informs("마지막 몇 봉만 그리는 설정(show_last)은 옮기지 않았습니다");
const NOT_PAST_END = informs("마지막 봉 뒤는 칠하지 않습니다");

export const isDraw = (name: string) => Object.hasOwn(SHAPES, name);

const titleOf = (node: Expr | null) => stringValue(node)?.replace(/\s+/g, " ").trim() || null;

function hidden(node: Expr | null): boolean {
  if (!node) return false;
  if (node.kind === "name") return node.name !== "display.all" && node.name !== "display.pane";
  return !(node.kind === "binary" && node.op === "-" && !hidden(node.left) && !namesIn(node.right).includes("display.pane"));
}

function transparent(node: Expr | null): boolean {
  if (node?.kind === "name") return node.name === "na";
  if (node?.kind === "color") return node.text.length === 9 && node.text.endsWith("00");
  if (node?.kind !== "call" || node.callee.kind !== "name") return false;
  const { name } = node.callee;
  if (name === "color") return transparent(node.args[0]?.value ?? null);
  const position = name === "color.new" ? 1 : name === "color.rgb" ? 3 : null;
  if (position === null) return false;
  const transp = (node.args.find((arg) => arg.name === "transp") ?? node.args.filter((arg) => arg.name === null)[position])?.value;
  return transp?.kind === "number" && Number(transp.text) === 100;
}

const unseen = (call: BoundCall) => hidden(call.expr("display")) || transparent(call.expr("color"));

const lastBarsNotes = (call: BoundCall): Note[] => (call.has("show_last") ? [EVERY_BAR] : []);

const styleNotes = (call: BoundCall, context: DrawContext): Note[] => {
  const color = call.expr("color");
  return [...(color && context.changingColor(color) ? [FIXED_COLOR] : []), ...lastBarsNotes(call)];
};

function room(used: ReadonlySet<string>): void {
  if (used.size >= MAX_PLOTS) refuse(`선·표시·면·배경색·봉 색은 합쳐서 ${MAX_PLOTS}개까지 그립니다`);
}

function claimed(used: ReadonlySet<string>, title: string | null, stem: string): string {
  room(used);
  if (title !== null) return freshName(title, used);
  let count = 1;
  while (used.has(`${stem} ${count}`)) count += 1;
  return `${stem} ${count}`;
}

function line(value: Operand, title: string | null, shift: number, context: DrawContext): { code: string; label: string } {
  const lone = title === null && BARE_NAME.test(value.text) && value.text !== "True" && value.text !== "False" && !context.used.has(value.text);
  room(context.used);
  const label = lone ? value.text : claimed(context.used, title, "선");
  const args = [value.text, ...(lone ? [] : [quoted(label)]), ...(shift === 0 ? [] : [`shift=${shift}`])];
  return { code: `plot(${args.join(", ")})`, label };
}

function shiftOf(call: BoundCall): { shift: number; notes: readonly Note[] } {
  const offset = call.optional("offset");
  if (!offset) return { shift: 0, notes: [] };
  if (offset.varies) refuse("`offset`이 봉마다 달라지는 줄은 옮길 수 없습니다");
  const shift = offset.atDefault;
  if (shift === null || !Number.isInteger(shift)) refuse("`offset`은 정수로 정해지는 값만 옮길 수 있습니다");
  const fixed = offset.fromInput ? [differs(`\`offset\`은 ${shift}로 고정해, 입력을 바꾸면 파인과 다릅니다`)] : [];
  return { shift: shift || 0, notes: [...offset.notes, ...fixed] };
}

function plotted(call: BoundCall, param: "series" | "price", context: DrawContext): Drawn {
  const value = call.value(param);
  const { shift, notes: shifted } = param === "series" ? shiftOf(call) : { shift: 0, notes: [] };
  const notes = [...value.notes, ...shifted, ...styleNotes(call, context)];
  const names = namesIn(call.expr(param)!);
  const handle: Handle = { value, offset: shift, names, notes: [...value.notes, ...shifted], at: context.at };
  if (unseen(call)) return { code: "", notes, label: "", handle, hidden: true };
  return { ...line(value, titleOf(call.expr("title")), shift, context), notes, handle, hidden: false };
}

function isShifted(call: BoundCall): boolean {
  const offset = call.optional("offset");
  return offset !== null && (offset.varies || offset.fromInput || offset.atDefault !== 0);
}

function marked(call: BoundCall, context: DrawContext): Drawn {
  if (unseen(call)) refuse("화면에 그리지 않는 표시입니다");
  const location = call.expr("location");
  const where = location ? (location.kind === "name" ? location.name : "") : "location.abovebar";
  const at = where === "location.abovebar" ? "above" : where === "location.belowbar" ? "below" : refuse("봉 위·아래가 아닌 자리의 표시는 옮길 수 없습니다");
  if (isShifted(call)) refuse("`offset`이 있는 표시는 옮길 수 없습니다");
  const value = call.value("series");
  if (value.type !== "bool") refuse("조건이 아닌 값의 `plotshape`는 옮길 수 없습니다");
  const label = claimed(context.used, titleOf(call.expr("title")) ?? titleOf(call.expr("text")), "표시");
  return { code: `mark(${value.text}, ${quoted(label)}, at="${at}")`, notes: [...value.notes, ...styleNotes(call, context)], label, handle: null, hidden: false };
}

function filled(node: CallNode, call: BoundCall, context: DrawContext): Drawn {
  const positional = node.args.filter((arg) => arg.name === null).map((arg) => arg.value);
  const gradient = GRADIENT.some((name) => call.has(name)) || (positional[3] !== undefined && positional[3].kind !== "string") || positional[2]?.kind === "number";
  if (gradient) refuse("값에 따라 색이 번지는 채우기는 옮길 수 없습니다");
  if (unseen(call)) refuse("화면에 그리지 않는 면입니다");
  const sides = ["plot1", "plot2"].map((param) => {
    const written = call.expr(param);
    if (written?.kind !== "name") return refuse("`fill`은 위에서 만든 plot·hline 이름 둘을 받아야 옮길 수 있습니다");
    const handle = context.handle(written.name);
    if (handle.offset < 0) refuse("왼쪽으로 민 선 사이의 면은 옮길 수 없습니다");
    const value = shared(handle.value);
    const text = handle.offset === 0 ? value.text : `${wrap(value, LEVEL.atom)}[${handle.offset}]`;
    return { handle, text };
  });
  const label = claimed(context.used, titleOf(call.expr("title")), "면");
  const notes = [...sides.flatMap((side) => side.handle.notes), ...styleNotes(call, context), ...(sides.some((side) => side.handle.offset > 0) ? [NOT_PAST_END] : [])];
  return { code: `fill(${sides.map((side) => side.text).join(", ")}, ${quoted(label)})`, notes, label, handle: null, hidden: false };
}

function painted(name: keyof typeof PAINTS, call: BoundCall, context: DrawContext): Drawn {
  const { ours, stem } = PAINTS[name];
  if (hidden(call.expr("display"))) refuse("화면에 그리지 않는 색입니다");
  if (isShifted(call)) refuse("`offset`이 있는 배경색·봉 색은 옮길 수 없습니다");
  const color = call.expr("color") ?? refuse(`\`${name}\`에 \`color\` 인수가 없습니다`);
  const { test, when } = paintedWhen(color, context.env, context.shade);
  const condition = translate(test, context.env);
  if (condition.type !== "bool") refuse("조건이 아닌 값으로 고르는 배경색·봉 색은 옮길 수 없습니다");
  const value = when ? condition : negated(condition);
  const label = claimed(context.used, titleOf(call.expr("title")), stem);
  return { code: `${ours}(${value.text}, ${quoted(label)})`, notes: [...value.notes, ...lastBarsNotes(call)], label, handle: null, hidden: false };
}

export function draw(name: string, node: CallNode, context: DrawContext): Drawn {
  const pair = SHAPES[name]!;
  const args = name === "fill" ? node.args.map((arg) => (arg.name !== null && Object.hasOwn(HLINE_NAMES, arg.name) ? { ...arg, name: HLINE_NAMES[arg.name]! } : arg)) : node.args;
  const known = name === "fill" ? { ...pair, ignored: GRADIENT } : pair;
  const call = bindCall(known, name, args, context.env);
  switch (name) {
    case "plot":
      return plotted(call, "series", context);
    case "hline":
      return plotted(call, "price", context);
    case "plotshape":
      return marked(call, context);
    case "bgcolor":
    case "barcolor":
      return painted(name, call, context);
    default:
      return filled(node, call, context);
  }
}
