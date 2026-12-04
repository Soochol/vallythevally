import type { AssistProgress } from "./generated/AssistProgress";
import type { ScriptAssistRequest } from "./generated/ScriptAssistRequest";
import type { ScriptAssistResponse } from "./generated/ScriptAssistResponse";
import type { ScriptAssistStatus } from "./generated/ScriptAssistStatus";
import { getJson, postStream } from "./http";

export const fetchAssistStatus = (signal?: AbortSignal): Promise<ScriptAssistStatus> => getJson<ScriptAssistStatus>("/api/script/assist", signal);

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

export interface AskOptions {
  signal?: AbortSignal;
  onProgress?: (progress: AssistProgress) => void;
}

export async function askAssist(request: ScriptAssistRequest, options: AskOptions = {}): Promise<ScriptAssistResponse> {
  const response = await postStream("/api/script/assist", JSON.stringify(request), { signal: options.signal });
  if (!(response.headers.get("content-type") ?? "").includes("text/event-stream")) return (await response.json()) as ScriptAssistResponse;
  if (!response.body) throw new Error("AI 답이 비었습니다");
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
  if (result === null) throw new Error("AI 답이 끝나기 전에 연결이 끊겼습니다");
  return result;
}
