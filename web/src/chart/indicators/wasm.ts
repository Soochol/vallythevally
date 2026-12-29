import type { Period } from "../../api/generated/Period";
import type { SpecValidation, WasmEngine } from "../../wasm/indicators/indicators";
import type { IndicatorRun } from "../../wasm/script/script";
import type { MaterialColumns, MaterialValues } from "./materials";
import type { Columns, EngineBar, Frames, ScriptRequest } from "./protocol";
import { EngineFailure, type ScriptRuntime, type Wasm } from "./engines";

export interface WasmModule {
  WasmEngine: typeof WasmEngine;
  validateSpec(specJson: string): SpecValidation;
  futureBarStarts(period: string, lastStart: number, n: number): Float64Array;
}

const FRAME_COLUMNS = ["t", "o", "h", "l", "c", "v", "value"] as const satisfies readonly (keyof Columns)[];

function splitBar([t, o, h, l, c, v, value, materials]: EngineBar) {
  return { candle: [t, o, h, l, c, v] as const, value, materials };
}

function technicalArguments(bar: EngineBar) {
  const { candle, value } = splitBar(bar);
  return [...candle, value] as const;
}

export function sideBySide(names: ScriptRequest["materials"], columns: MaterialColumns, bars: number): Float64Array {
  const flat = new Float64Array(names.length * bars).fill(Number.NaN);
  names.forEach((name, index) => {
    const column = columns[name];
    if (column) flat.set(column, index * bars);
  });
  return flat;
}

function frameColumns(frames: Frames) {
  const periods = Object.keys(frames);
  const lengths = Uint32Array.from(periods, (period) => frames[period]!.t.length);
  const flat = new Float64Array(lengths.reduce((sum, length) => sum + length * FRAME_COLUMNS.length, 0));
  let at = 0;
  for (const period of periods) {
    for (const column of FRAME_COLUMNS) {
      flat.set(frames[period]![column], at);
      at += frames[period]!.t.length;
    }
  }
  return { periods, lengths, flat, forming: Uint8Array.from(periods, (period) => (frames[period]!.forming ? 1 : 0)) };
}

function refusing<T>(run: () => T): T {
  try {
    return run();
  } catch (e) {
    if (e instanceof Error && e.name === "Error") throw new EngineFailure("refused", e.message);
    throw e;
  }
}

export function wasmAdapter(m: WasmModule): Wasm {
  return {
    specErrors: (json) => {
      const r = m.validateSpec(json);
      return r.ok ? null : r.errors.map((e) => (e.field ? `${e.field}: ${e.message}` : e.message));
    },
    newEngine: (json: string, c: Columns) => {
      const engine = new m.WasmEngine(json, c.t, c.o, c.h, c.l, c.c, c.v, c.value);
      return {
        lines: () => engine.lines(),
        shift: (index) => engine.shift(index),
        line: (index) => engine.line(index),
        preview: (...bar) => engine.preview(...technicalArguments(bar)),
        pushConfirmed: (...bar) => engine.pushConfirmed(...technicalArguments(bar)),
        free: () => engine.free(),
      };
    },
    futureBarStarts: (period: Period, lastStart: number, n: number) => m.futureBarStarts(period, lastStart, n),
  };
}

export function scriptArguments(source: string, params: ScriptRequest["params"], names: ScriptRequest["materials"], c: Columns, columns: MaterialColumns, base: Period, frames: Frames): ConstructorParameters<typeof IndicatorRun> {
  const higher = frameColumns(frames);
  return [source, Object.keys(params), Float64Array.from(Object.values(params)), c.t, c.o, c.h, c.l, c.c, c.v, c.value, names, sideBySide(names, columns, c.t.length), base, higher.periods, higher.lengths, higher.flat, higher.forming];
}

export function scriptAdapter(m: { IndicatorRun: typeof IndicatorRun }): ScriptRuntime {
  return {
    newEngine: (request: ScriptRequest, c: Columns, columns: MaterialColumns, base: Period, frames: Frames) => {
      const names = request.materials;
      const valuesOf = (materials: MaterialValues) => Float64Array.from(names, (name) => materials[name] ?? Number.NaN);
      const run = refusing(() => new m.IndicatorRun(...scriptArguments(request.source, request.params, names, c, columns, base, frames)));
      return {
        lines: () => request.lines.map((line) => line.id),
        shift: (index) => request.lines[index]!.shift,
        line: (index) => run.line(index),
        preview: (...bar) => {
          const { candle, value, materials } = splitBar(bar);
          return refusing(() => run.preview(...candle, value, valuesOf(materials)));
        },
        pushConfirmed: (...bar) => {
          const { candle, value, materials } = splitBar(bar);
          return refusing(() => run.pushConfirmed(...candle, value, valuesOf(materials)));
        },
        advanceSymbol: (code, confirmed, bar) => refusing(() => run.advanceSymbol(code, confirmed, ...bar)),
        free: () => run.free(),
      };
    },
  };
}
