import { ApiRequestError, responseError } from "../../api/http";
import { withReadRetry } from "../../api/retry";
import { useServerClock } from "../../api/serverClock";
import { decodeHogaSpan, type DecodedSpanPayload } from "../../replay/hogaDecode";

interface WorkerRequest {
  readonly id: number;
  readonly url: string;
}

interface WorkerSuccess {
  readonly id: number;
  readonly payload: DecodedSpanPayload;
}

interface WorkerFailure {
  readonly id: number;
  readonly error: string;
}

interface WorkerScopeLike {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerSuccess | WorkerFailure, transfer?: Transferable[]): void;
}

const workerScope = self as unknown as WorkerScopeLike;

workerScope.onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
  try {
    const buffer = await withReadRetry(async (signal) => {
      let response: Response;
      try {
        response = await fetch(data.url, { credentials: "same-origin", signal });
      } catch (error) {
        if (signal?.aborted) throw error;
        throw new ApiRequestError("network", "서버에 연결하지 못했습니다");
      }
      useServerClock.getState().observe(response.headers.get("Date"), performance.now());
      if (!response.ok) {
        throw await responseError(response);
      }
      return response.arrayBuffer();
    });
    const payload = decodeHogaSpan(buffer);
    const message: WorkerSuccess = { id: data.id, payload };
    workerScope.postMessage(message, [payload.buffer, payload.eventRecvMs, payload.eventKind, payload.eventRow]);
  } catch (error) {
    const message: WorkerFailure = { id: data.id, error: String(error instanceof Error ? error.message : error) };
    workerScope.postMessage(message);
  }
};
