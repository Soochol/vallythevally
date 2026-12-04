import type { AssistProgress } from "./generated/AssistProgress";
import type { AssistRefusal } from "./generated/AssistRefusal";
import type { ScriptAssistRequest } from "./generated/ScriptAssistRequest";
import type { ScriptAssistResponse } from "./generated/ScriptAssistResponse";
import type { ScriptAssistStatus } from "./generated/ScriptAssistStatus";
import { ApiRequestError, getJson, responseError } from "./http";

export const fetchAssistStatus = (signal?: AbortSignal): Promise<ScriptAssistStatus> => getJson<ScriptAssistStatus>("/api/script/assist", signal);

export class AssistRefusedError extends Error {
  constructor(
    readonly refusal: AssistRefusal,
    readonly status: number,
  ) {
    super(refusal.message);
    this.name = "AssistRefusedError";
  }
}

export interface AssistFrame {
  event: string;
  data: string;
}

export function parseFrames(buffer: string): { frames: AssistFrame[]; rest: string } {
  const frames: AssistFrame[] = [];
  const blocks = buffer.split(/\r?\n\r?\n/);
  const rest = blocks.pop() ?? "";
  for (const block of blocks) {
    let event = "message";
    const data: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    if (data.length > 0) frames.push({ event, data: data.join("\n") });
  }
  return { frames, rest };
}

function isRefusal(body: unknown): body is AssistRefusal {
  return typeof body === "object" && body !== null && typeof (body as { code?: unknown }).code === "string" && (body as { code: string }).code.startsWith("ai_");
}

export interface AskOptions {
  signal?: AbortSignal;
  onProgress?: (progress: AssistProgress) => void;
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function refusalOf(response: Response): Promise<Error> {
  const body = parsedJson(await response.clone().text());
  return isRefusal(body) ? new AssistRefusedError(body, response.status) : responseError(response);
}

export async function askAssist(request: ScriptAssistRequest, options: AskOptions = {}): Promise<ScriptAssistResponse> {
  let response: Response;
  try {
    response = await fetch("/api/script/assist", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(request),
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ApiRequestError("network", "서버에 연결하지 못했습니다");
  }
  if (!response.ok) throw await refusalOf(response);
  if (!response.body) throw new ApiRequestError("network", "AI 답이 비었습니다");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let result: ScriptAssistResponse | null = null;
  for (;;) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const parsed = parseFrames(done ? `${buffer}\n\n` : buffer);
    buffer = parsed.rest;
    for (const frame of parsed.frames) {
      if (frame.event === "progress") options.onProgress?.(JSON.parse(frame.data) as AssistProgress);
      else if (frame.event === "result") result = JSON.parse(frame.data) as ScriptAssistResponse;
    }
    if (done) break;
  }
  if (result === null) throw new ApiRequestError("network", "AI 답이 끝나기 전에 연결이 끊겼습니다");
  return result;
}
