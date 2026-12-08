import init, { computeForensics } from "../wasm/journal/journal.js";
import wasmUrl from "../wasm/journal/journal_bg.wasm?url";
import type { ExecutionForensics } from "../api/generated/ExecutionForensics";
import type { FromForensicsWorker, ToForensicsWorker } from "./forensicsProtocol";

const post = (message: FromForensicsWorker) =>
  (self as unknown as { postMessage(m: FromForensicsWorker): void }).postMessage(message);

const ready = init({ module_or_path: wasmUrl }).then(
  () => true,
  (error: unknown) => {
    post({
      type: "fatal",
      message: `체결 분석 모듈을 시작하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`,
    });
    return false;
  },
);

self.onmessage = (event: MessageEvent<ToForensicsWorker>) => {
  const message = event.data;
  void ready.then((ok) => {
    if (!ok) return;
    try {
      const result = computeForensics(message.inputJson) as ExecutionForensics;
      post({ type: "done", id: message.id, result });
    } catch (error: unknown) {
      post({
        type: "error",
        id: message.id,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
};
