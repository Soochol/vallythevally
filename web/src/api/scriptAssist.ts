import type { ScriptAssistRequest } from "./generated/ScriptAssistRequest";
import type { ScriptAssistResponse } from "./generated/ScriptAssistResponse";
import type { ScriptAssistStatus } from "./generated/ScriptAssistStatus";
import { getJson, sendJson } from "./http";

export const fetchAssistStatus = (signal?: AbortSignal): Promise<ScriptAssistStatus> => getJson<ScriptAssistStatus>("/api/script/assist", signal);

export const askAssist = (request: ScriptAssistRequest, signal?: AbortSignal): Promise<ScriptAssistResponse> =>
  sendJson<ScriptAssistResponse>("POST", "/api/script/assist", JSON.stringify(request), { signal });
