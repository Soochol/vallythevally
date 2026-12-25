import type { Period } from "../../api/generated/Period";
import type { SpecValidation, WasmEngine } from "../../wasm/indicators/indicators";
import type { IndicatorRun } from "../../wasm/script/script";
import type { Columns, ScriptRequest } from "./protocol";
import type { ScriptRuntime, Wasm } from "./engines";

export interface WasmModule {
  WasmEngine: typeof WasmEngine;
  validateSpec(specJson: string): SpecValidation;
  futureBarStarts(period: string, lastStart: number, n: number): Float64Array;
}

export function wasmAdapter(m: WasmModule): Wasm {
  return {
    specErrors: (json) => {
      const r = m.validateSpec(json);
      return r.ok ? null : r.errors.map((e) => (e.field ? `${e.field}: ${e.message}` : e.message));
    },
    newEngine: (json: string, c: Columns) => new m.WasmEngine(json, c.t, c.o, c.h, c.l, c.c, c.v),
    futureBarStarts: (period: Period, lastStart: number, n: number) => m.futureBarStarts(period, lastStart, n),
  };
}

export function scriptAdapter(m: { IndicatorRun: typeof IndicatorRun }): ScriptRuntime {
  return {
    newEngine: (request: ScriptRequest, c: Columns, program: Float64Array) => {
      const run = new m.IndicatorRun(request.source, Object.keys(request.params), Float64Array.from(Object.values(request.params)), c.t, c.o, c.h, c.l, c.c, c.v, program);
      return {
        lines: () => request.lines.map((line) => line.id),
        shift: (index) => request.lines[index]!.shift,
        line: (index) => run.line(index),
        preview: (...bar) => run.preview(...bar),
        pushConfirmed: (...bar) => run.pushConfirmed(...bar),
        free: () => run.free(),
      };
    },
  };
}
