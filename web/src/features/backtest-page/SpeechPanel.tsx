import { useCallback, useEffect, useRef, useState } from "react";
import { AssistRefusedError, askAssist, fetchAssistStatus } from "../../api/scriptAssist";
import { withReadRetry } from "../../api/retry";
import type { ScriptAssistResponse } from "../../api/generated/ScriptAssistResponse";
import { AssistPreview } from "./AssistPreview";
import {
  availabilityFromError,
  availabilityFromRefusal,
  availabilityFromStatus,
  copyFor,
  kstLabel,
  REQUEST_DEADLINE_SECONDS,
  secondsLeft,
  stageLabel,
  withUsage,
  type Availability,
  type Turn,
} from "./assistState";
import { diffLines, EDIT_EXAMPLES, EXAMPLES, interpret, type DiffLine, type SpeechMode } from "./offline";

export interface SpeechOutcome {
  understood: string[];
  unread: string[];
  diff: DiffLine[];
  ai: string | null;
}

function aiNote(response: ScriptAssistResponse): string {
  switch (response.kind) {
    case "done":
      return response.attempts > 1 ? `AI가 고쳤습니다(${response.attempts}번째 답이 컴파일 검사를 통과)` : "AI가 고쳤습니다";
    case "failed":
      return `AI가 고치지 못해 코드를 바꾸지 않았습니다: ${response.reason}`;
    case "limited":
      return `AI에게 묻지 않았습니다: ${response.reason}${response.retryAt === null ? "" : `. ${kstLabel(response.retryAt)}부터 다시 물을 수 있습니다`}`;
    case "unavailable":
      return `AI에게 묻지 못했습니다: ${response.reason}`;
  }
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

export interface SpeechRequest {
  id: number;
  sentence: string;
  mode: SpeechMode;
}

const REPORT_EXAMPLES: readonly string[] = ["손절 10%로 바꿔줘", "최대 3종목", "RSI 70 이하 조건 추가", "트레일링 스톱 12%"];

interface Props {
  source: string;
  canUndo?: boolean;
  onApply: (next: string, mode: SpeechMode) => void;
  onUndo?: () => void;
  variant?: "sheet" | "report";
  request?: SpeechRequest | null;
  onFocusCode?: () => void;
}

export function SpeechPanel({ source, canUndo = false, onApply, onUndo, variant = "sheet", request = null, onFocusCode }: Props) {
  const report = variant === "report";
  const [text, setText] = useState("");
  const [outcome, setOutcome] = useState<SpeechOutcome | null>(null);
  const [availability, setAvailability] = useState<Availability>({ kind: "loading" });
  const [turn, setTurn] = useState<Turn>({ kind: "idle" });
  const panel = useRef<HTMLElement>(null);
  const controller = useRef<AbortController | null>(null);
  const statusAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const latest = useRef(source);
  latest.current = source;
  const asking = turn.kind === "asking";
  const loadStatus = useCallback(() => {
    if (!mountedRef.current) return;
    statusAbortRef.current?.abort();
    const status = new AbortController();
    statusAbortRef.current = status;
    withReadRetry((s) => fetchAssistStatus(s), status.signal)
      .then((next) => {
        if (!status.signal.aborted) setAvailability(availabilityFromStatus(next));
      })
      .catch((error: unknown) => {
        if (!status.signal.aborted) setAvailability(availabilityFromError(error));
      });
  }, []);
  useEffect(() => {
    mountedRef.current = true;
    loadStatus();
    return () => {
      mountedRef.current = false;
      statusAbortRef.current?.abort();
      statusAbortRef.current = null;
      controller.current?.abort();
    };
  }, [loadStatus]);
  const now = useNow(asking || availability.kind === "paused");
  const waitLeft = availability.kind === "paused" ? secondsLeft(availability.retryAt, now) : 0;
  const pausedUntilReady = availability.kind === "paused" && availability.retryAt !== null;
  useEffect(() => {
    if (pausedUntilReady && waitLeft === 0) loadStatus();
  }, [pausedUntilReady, waitLeft, loadStatus]);
  const askAi = (sentence: string, mode: SpeechMode, understood: string[], unread: string[]) => {
    const asked = source;
    const wasReady = availability.kind === "ready";
    const ask = new AbortController();
    controller.current = ask;
    setTurn({ kind: "asking", stage: "asking", attempt: 1, startedAt: Date.now() });
    askAssist(
      { source: asked, sentence, mode },
      { signal: ask.signal, onProgress: (progress) => setTurn((current) => (current.kind === "asking" ? { ...current, stage: progress.stage, attempt: progress.attempt } : current)) },
    )
      .then((response) => {
        if ("usage" in response) setAvailability((current) => withUsage(current, response.usage));
        if (response.kind === "limited" || !wasReady) loadStatus();
        if (response.kind !== "done") {
          setOutcome({ understood, unread, diff: [], ai: aiNote(response) });
          setTurn({ kind: "idle" });
          return;
        }
        if (latest.current !== asked) {
          setOutcome({ understood, unread, diff: [], ai: "기다리는 동안 코드가 바뀌어 AI의 답을 적용하지 않았습니다" });
          setTurn({ kind: "idle" });
          return;
        }
        setOutcome({ understood: [], unread: [], diff: [], ai: aiNote(response) });
        setTurn({ kind: "preview", mode, source: response.source, diff: diffLines(asked, response.source), attempts: response.attempts, askedFrom: asked });
      })
      .catch((error: unknown) => {
        setTurn({ kind: "idle" });
        if (ask.signal.aborted) {
          setOutcome({ understood, unread, diff: [], ai: "취소했습니다. 이미 보낸 1회는 사용량에 들어갑니다" });
          loadStatus();
          return;
        }
        if (error instanceof AssistRefusedError) {
          const next = availabilityFromRefusal(error.refusal);
          if (next !== null) setAvailability(next);
          else if (!wasReady) loadStatus();
          setOutcome({ understood, unread, diff: [], ai: wasReady || next === null ? `AI에게 묻지 않았습니다: ${error.refusal.message}` : null });
          return;
        }
        const reason = error instanceof Error ? error.message : "연결에 실패했습니다";
        setOutcome({ understood, unread, diff: [], ai: `AI에게 묻지 못했습니다: ${reason}` });
        loadStatus();
      })
      .finally(() => {
        if (controller.current === ask) controller.current = null;
      });
  };
  const speak = (sentence: string, mode: SpeechMode) => {
    if (sentence.trim() === "" || asking) return;
    setTurn({ kind: "idle" });
    const result = interpret(sentence, source, mode);
    if (!result.ok && (availability.kind === "ready" || availability.kind === "disabled" || availability.kind === "budget")) {
      setOutcome({ understood: result.understood, unread: result.unread, diff: [], ai: "못 읽은 말이 있어 AI에게 묻는 중입니다" });
      askAi(sentence, mode, result.understood, result.unread);
      return;
    }
    setOutcome({ understood: result.understood, unread: result.unread, diff: result.ok ? diffLines(source, result.source) : [], ai: null });
    if (result.ok) onApply(result.source, mode);
  };
  const applyPreview = () => {
    if (turn.kind !== "preview" || turn.askedFrom !== source) return;
    onApply(turn.source, turn.mode);
    setOutcome({ understood: [], unread: [], diff: turn.diff, ai: turn.attempts > 1 ? `AI가 고쳤습니다(${turn.attempts}번째 답이 컴파일 검사를 통과)` : "AI가 고쳤습니다" });
    setTurn({ kind: "idle" });
  };
  const discardPreview = () => {
    setTurn({ kind: "idle" });
    setOutcome({ understood: [], unread: [], diff: [], ai: "AI의 답을 버렸습니다. 코드는 그대로입니다" });
  };
  const handled = useRef(0);
  useEffect(() => {
    if (!request || handled.current === request.id) return;
    handled.current = request.id;
    setText(request.sentence);
    speak(request.sentence, request.mode);
  });
  const focusCode = () => (onFocusCode ? onFocusCode() : panel.current?.closest(".bt-code-pane")?.querySelector<HTMLElement>('[role="textbox"]')?.focus());
  const copy = copyFor(availability);
  const elapsed = turn.kind === "asking" ? Math.max(0, Math.floor((now - turn.startedAt) / 1000)) : 0;
  const changed = outcome?.diff.filter((line) => line.kind !== "same") ?? [];
  return (
    <section className="bt-speech" aria-label="말하기" ref={panel}>
      <form
        className="bt-speech-row"
        onSubmit={(event) => {
          event.preventDefault();
          speak(text, "edit");
        }}
      >
        <input className="bt-speech-input" aria-label={report ? "말로 고치기" : "말로 쓰기"} placeholder={report ? "말로 고치기. 예: 5일선 이탈 손절 추가해줘" : "예: 5일선 이탈 손절 추가해줘"} value={text} onChange={(event) => setText(event.target.value)} />
        <button type="submit" className={report ? "btn" : "bt-tool"} disabled={asking}>
          {report ? "고치기" : "지금 코드 고치기"}
        </button>
        {!report && (
          <>
            <button type="button" className="bt-tool" disabled={asking} onClick={() => speak(text, "new")}>
              새 전략으로 시작
            </button>
            <button type="button" className="bt-tool" disabled={!canUndo} onClick={onUndo}>
              되돌리기
            </button>
          </>
        )}
      </form>
      <p className="bt-ai-usage" data-tone={copy.tone} aria-label="AI 사용량" title="컴파일 검사에 떨어져 다시 물으면 1회를 더 씁니다">
        {copy.chip}
      </p>
      {copy.note !== null && availability.kind !== "quota" && availability.kind !== "budget" && <p className="bt-ai-note">{copy.note}</p>}
      {(availability.kind === "quota" || availability.kind === "budget") && (
        <div className={availability.kind === "quota" ? "bt-banner bt-banner-warning" : "bt-banner bt-banner-danger"} aria-label="AI 한도 안내">
          <p>{copy.note}</p>
          {availability.kind === "quota" && (
            <div className="bt-ai-actions">
              <button type="button" className="bt-tool" onClick={focusCode}>
                코드 직접 고치기
              </button>
            </div>
          )}
        </div>
      )}
      {availability.kind === "paused" && availability.retryAt !== null && waitLeft > 0 && <p className="bt-ai-note">{waitLeft}초 뒤에 다시 확인합니다</p>}
      {turn.kind === "asking" && (
        <div className="bt-ai-progress" role="status" aria-label="AI 진행">
          <span>{stageLabel(turn.stage, turn.attempt)}</span>
          <span className="bt-num">
            {elapsed}초 / 최대 {REQUEST_DEADLINE_SECONDS}초
          </span>
          <button type="button" className="bt-tool" onClick={() => controller.current?.abort()}>
            취소
          </button>
        </div>
      )}
      {turn.kind === "preview" && <AssistPreview diff={turn.diff} attempts={turn.attempts} stale={turn.askedFrom !== source} onApply={applyPreview} onDiscard={discardPreview} />}
      <div className="bt-examples" role="group" aria-label="예시 문장">
        {(report ? [] : EXAMPLES).map((example) => (
          <button key={example} type="button" className="bt-example" data-mode="new" onClick={() => { setText(example); speak(example, "new"); }}>
            {example}
          </button>
        ))}
        {(report ? REPORT_EXAMPLES : EDIT_EXAMPLES).map((example) => (
          <button key={example} type="button" className="bt-example" data-mode="edit" onClick={() => { setText(example); speak(example, "edit"); }}>
            {example}
          </button>
        ))}
      </div>
      {outcome && (
        <div className="bt-speech-result select-text">
          {outcome.understood.length > 0 && (
            <ul className="bt-understood" aria-label="읽은 것">
              {outcome.understood.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
          {outcome.unread.length > 0 && outcome.ai === null && (
            <p className="bt-banner bt-banner-warning" role="alert">
              못 읽은 부분이 있어 코드를 바꾸지 않았습니다: {outcome.unread.join(", ")}
            </p>
          )}
          {outcome.ai !== null && (
            <p className="bt-banner bt-banner-info" role="status" aria-label="AI" aria-busy={asking}>
              {outcome.ai}
            </p>
          )}
          {changed.length > 0 && (
            <ul className="bt-diff" aria-label="바뀐 줄">
              {changed.map((line, index) => (
                <li key={index} data-kind={line.kind} className="bt-num">
                  {line.kind === "add" ? "+ " : "- "}
                  {line.text}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
