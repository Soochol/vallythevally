import type { PlotLineId } from "./kinds";
import type { Bar } from "../../api/generated/Bar";
import type { Period } from "../../api/generated/Period";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { ChartMaterial, MaterialColumns, MaterialValues } from "./materials";

export type BarTuple = [t: UnixSeconds, o: number, h: number, l: number, c: number, v: number, value: number];

export type EngineBar = [...BarTuple, materials: MaterialValues];

export interface MaterialFeed {
  cols: MaterialColumns;
  current: MaterialValues;
}

export interface ScriptRequest {
  source: string;
  params: Record<string, number>;
  materials: ChartMaterial[];
  reads: string[];
  lines: OutputLine[];
  alerts: AlertColumn[];
}

export interface AlertColumn {
  label: string;
  column: number;
}

export interface AlertedIndicator {
  id: string;
  labels: string[];
}

export type OutputId = PlotLineId | `mark:${string}` | `fill:${string}:${"a" | "b"}` | `background:${string}` | `bar_color:${string}` | `number:${string}`;

export interface OutputLine {
  id: OutputId;
  shift: number;
  candle: boolean;
  column: number;
  color: number | null;
}

export type EngineRequest = { id: string; spec: string } | { id: string; script: ScriptRequest };

export interface Columns {
  t: Float64Array;
  o: Float64Array;
  h: Float64Array;
  l: Float64Array;
  c: Float64Array;
  v: Float64Array;
  value: Float64Array;
}

export interface FrameColumns extends Columns {
  forming?: true;
}

export type Frames = Record<string, FrameColumns>;

export interface ScriptInputs {
  readonly bars: readonly Bar[];
  readonly materials: MaterialColumns;
  readonly frames: Frames;
}

export interface ChartScriptInputs extends ScriptInputs {
  readonly period: Period;
  readonly symbol: SymbolCode;
}

export interface Point {
  t: UnixSeconds;
  v: number;
  up?: boolean;
  break?: true;
  dim?: true;
}

export type LineDraw = { op: "set"; points: Point[] } | { op: "update"; point: Point } | { op: "none" };

export interface LineInfo {
  id: OutputId;
  shift: number;
}

export type EngineErrorKind = "spec" | "calc" | "refused";

export type ToWorker =
  | {
      type: "create";
      chart: number;
      gen: number;
      period: Period;
      cols: Columns;
      current: BarTuple | null;
      engines: EngineRequest[];
      materials?: MaterialFeed;
      frames?: Frames;
    }
  | { type: "bar"; chart: number; kind: "preview" | "confirm"; bar: BarTuple; materials?: MaterialValues }
  | { type: "symbol"; chart: number; symbol: string; kind: "preview" | "confirm"; bar: BarTuple }
  | { type: "drop"; chart: number; ids: string[] | "all" }
  | { type: "judge"; chart: number; ask: number; t: UnixSeconds; ids: string[] };

export type EngineResult =
  | { id: string; gen: number; ok: true; draws: LineDraw[] }
  | { id: string; gen: number; ok: false; error: EngineErrorKind; message: string };

export type Failed = Extract<EngineResult, { ok: false }>;
export type Created = Extract<EngineResult, { ok: true }> & { lines: LineInfo[] };

export type FromWorker =
  | { type: "created"; chart: number; results: (Created | Failed)[] }
  | { type: "tail"; chart: number; results: EngineResult[] }
  | { type: "judged"; chart: number; ask: number; t: UnixSeconds; hits: AlertedIndicator[] }
  | { type: "fatal"; message: string };
