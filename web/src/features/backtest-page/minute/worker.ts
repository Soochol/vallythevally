import init, { runBacktest } from "../../../wasm/script/script.js";
import wasmUrl from "../../../wasm/script/script_bg.wasm?url";
import { flatten, type FromRunner, type ToRunner } from "./protocol";

const post = (m: FromRunner) => (self as unknown as { postMessage(m: FromRunner): void }).postMessage(m);

const ready = init({ module_or_path: wasmUrl }).then(
  () => true,
  (e: unknown) => {
    post({ type: "fatal", message: `분봉 실행기를 시작하지 못했습니다: ${e instanceof Error ? e.message : String(e)}` });
    return false;
  },
);

self.onmessage = (e: MessageEvent<ToRunner>) => {
  const msg = e.data;
  void ready.then((ok) => {
    if (!ok) return;
    const started = performance.now();
    const f = flatten(msg.stocks);
    const run = runBacktest(msg.source, Uint16Array.from(msg.params.map((p) => p.id)), Float64Array.from(msg.params.map((p) => p.value)), f.codes, f.offsets, f.t, f.o, f.h, f.l, f.c, f.v, f.viOffsets, f.vi);
    post({ type: "done", id: msg.id, run, elapsedMs: Math.round(performance.now() - started) });
  });
};
