import type { Request } from "@playwright/test";
import type { AssistProgress } from "../../src/api/generated/AssistProgress";
import type { AssistRefusal } from "../../src/api/generated/AssistRefusal";
import type { AssistUsage } from "../../src/api/generated/AssistUsage";
import type { ScriptAssistResponse } from "../../src/api/generated/ScriptAssistResponse";
import type { ScriptAssistStatus } from "../../src/api/generated/ScriptAssistStatus";
import type { FixtureReply, Scenario } from "./scenario";

export const LIMITS = { dayCalls: 30, monthCalls: 300, dayTokens: 300_000, monthTokens: 3_000_000 };
export const usageOf = (calls: number): AssistUsage => ({ spent: { dayCalls: calls, monthCalls: calls, dayTokens: calls * 900, monthTokens: calls * 900 }, limits: LIMITS });

export const statusOf = (patch: Partial<ScriptAssistStatus> = {}): ScriptAssistStatus => ({
  availability: "ready",
  usage: usageOf(0),
  dayResetAt: "2026-12-02T00:00:00+09:00",
  monthResetAt: "2027-01-01T00:00:00+09:00",
  retryAt: null,
  ...patch,
});

export function eventStream(result: ScriptAssistResponse, progress: AssistProgress[] = [{ stage: "asking", attempt: 1 }, { stage: "checking", attempt: 1 }]): FixtureReply {
  const frames = [...progress.map((item) => `event: progress\ndata: ${JSON.stringify(item)}\n\n`), `event: result\ndata: ${JSON.stringify(result)}\n\n`];
  return { text: frames.join("") };
}

export const refusalReply = (status: number, refusal: Partial<AssistRefusal> & Pick<AssistRefusal, "code" | "message">): FixtureReply => ({
  status,
  body: { retryAt: null, scope: null, usage: null, ...refusal } satisfies AssistRefusal,
});

export const disabledAssistRefusal = (): FixtureReply => refusalReply(503, { code: "ai_disabled", message: "AI 보조가 꺼져 있습니다" });

export function disabledAssistBaseline(path: string, method: string): FixtureReply | null {
  if (path !== "/api/script/assist") return null;
  if (method === "GET") return { body: statusOf({ availability: "disabled", usage: null, dayResetAt: "2026-11-10T00:00:00+09:00", monthResetAt: "2026-12-01T00:00:00+09:00" }) };
  if (method === "POST") return disabledAssistRefusal();
  return null;
}

export const isAssistPost = (url: URL, request: Request) => url.pathname === "/api/script/assist" && request.method() === "POST";

export function serveAssist(scenario: Scenario, status: () => FixtureReply, answer: (body: { source: string; sentence: string; mode: string }) => FixtureReply) {
  const asked: { source: string; sentence: string; mode: string }[] = [];
  scenario.on("/api/script/assist", (request: Request) => {
    if (request.method() === "GET") return status();
    const body = request.postDataJSON() as { source: string; sentence: string; mode: string };
    asked.push(body);
    return answer(body);
  });
  return asked;
}
