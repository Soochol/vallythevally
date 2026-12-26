import type { Period } from "../../api/generated/Period";
import type { SpecValidation, WasmEngine } from "../../wasm/indicators/indicators";
import type { IndicatorRun } from "../../wasm/script/script";
import type { MaterialColumns, MaterialValues } from "./materials";
import type { BarTuple, Columns, EngineBar, ScriptRequest } from "./protocol";
import type { ScriptRuntime, Wasm } from "./engines";

export interface WasmModule {
  WasmEngine: typeof WasmEngine;
  validateSpec(specJson: string): SpecValidation;
  futureBarStarts(period: string, lastStart: number, n: number): Float64Array;
}

function splitBar([t, o, h, l, c, v, materials]: EngineBar): { candle: BarTuple; materials: MaterialValues } {
  return { candle: [t, o, h, l, c, v], materials };
}

export function sideBySide(names: ScriptRequest["materials"], columns: MaterialColumns, bars: number): Float64Array {
  const flat = new Float64Array(names.length * bars).fill(Number.NaN);
  names.forEach((name, index) => {
    const column = columns[name];
    if (column) flat.set(column, index * bars);
  });
  return flat;
}

export function wasmAdapter(m: WasmModule): Wasm {
  return {
    specErrors: (json) => {
      const r = m.validateSpec(json);
      return r.ok ? null : r.errors.map((e) => (e.field ? `${e.field}: ${e.message}` : e.message));
    },
    newEngine: (json: string, c: Columns) => {
      const engine = new m.WasmEngine(json, c.t, c.o, c.h, c.l, c.c, c.v);
      return {
        lines: () => engine.lines(),
        shift: (index) => engine.shift(index),
        line: (index) => engine.line(index),
        preview: (...bar) => engine.preview(...splitBar(bar).candle),
        pushConfirmed: (...bar) => engine.pushConfirmed(...splitBar(bar).candle),
        free: () => engine.free(),
      };
    },
    futureBarStarts: (period: Period, lastStart: number, n: number) => m.futureBarStarts(period, lastStart, n),
  };
}

export function scriptAdapter(m: { IndicatorRun: typeof IndicatorRun }): ScriptRuntime {
  return {
    newEngine: (request: ScriptRequest, c: Columns, columns: MaterialColumns) => {
      const names = request.materials;
      const valuesOf = (materials: MaterialValues) => Float64Array.from(names, (name) => materials[name] ?? Number.NaN);
      const run = new m.IndicatorRun(request.source, Object.keys(request.params), Float64Array.from(Object.values(request.params)), c.t, c.o, c.h, c.l, c.c, c.v, names, sideBySide(names, columns, c.t.length));
      return {
        lines: () => request.lines.map((line) => line.id),
        shift: (index) => request.lines[index]!.shift,
        line: (index) => run.line(index),
        preview: (...bar) => {
          const { candle, materials } = splitBar(bar);
          return run.preview(...candle, valuesOf(materials));
        },
        pushConfirmed: (...bar) => {
          const { candle, materials } = splitBar(bar);
          return run.pushConfirmed(...candle, valuesOf(materials));
        },
        free: () => run.free(),
      };
    },
  };
}
