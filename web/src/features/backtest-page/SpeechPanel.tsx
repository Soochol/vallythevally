import { useEffect, useRef, useState } from "react";
import { askAssist, fetchAssistStatus } from "../../api/scriptAssist";
import type { AssistUsage } from "../../api/generated/AssistUsage";
import type { ScriptAssistStatus } from "../../api/generated/ScriptAssistStatus";
import type { ScriptAssistResponse } from "../../api/generated/ScriptAssistResponse";
import { ApiRequestError } from "../../api/http";
import { diffLines, EDIT_EXAMPLES, EXAMPLES, interpret, type DiffLine, type SpeechMode } from "./offline";

export interface SpeechOutcome {
  understood: string[];
  unread: string[];
  diff: DiffLine[];
  ai: string | null;
}

interface Assist {
  enabled: boolean;
  usage: AssistUsage;
}

function aiNote(response: ScriptAssistResponse): string {
  switch (response.kind) {
    case "done":
      return response.attempts > 1 ? `AI가 고쳤습니다(${response.attempts}번째 답이 컴파일 검사를 통과)` : "AI가 고쳤습니다";
    case "failed":
      return `AI가 고치지 못해 코드를 바꾸지 않았습니다: ${response.reason}`;
    case "limited":
      return `AI에게 묻지 않았습니다: ${response.reason}${response.retryAt === null ? "" : `. ${response.retryAt}부터 다시 물을 수 있습니다`}`;
    case "unavailable":
      return `AI에게 묻지 못했습니다: ${response.reason}`;
  }
}

interface Props {
  source: string;
  canUndo: boolean;
  onApply: (next: string) => void;
  onUndo: () => void;
}

export function SpeechPanel({ source, canUndo, onApply, onUndo }: Props) {
  const [text, setText] = useState("");
  const [outcome, setOutcome] = useState<SpeechOutcome | null>(null);
  const [assist, setAssist] = useState<Assist | null>(null);
  const [asking, setAsking] = useState(false);
  const latest = useRef(source);
  latest.current = source;
  useEffect(() => {
    const controller = new AbortController();
    fetchAssistStatus(controller.signal)
      .then((status: ScriptAssistStatus) => setAssist(status.availability === "disabled" || status.usage === null ? null : { enabled: status.availability === "ready", usage: status.usage }))
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  const askAi = (sentence: string, mode: SpeechMode, understood: string[], unread: string[]) => {
    const asked = source;
    setAsking(true);
    askAssist({ source: asked, sentence, mode })
      .then((response) => {
        if ("usage" in response) setAssist((current) => (current ? { ...current, usage: response.usage } : current));
        if (response.kind !== "done") {
          setOutcome({ understood, unread, diff: [], ai: aiNote(response) });
          return;
        }
        if (latest.current !== asked) {
          setOutcome({ understood, unread, diff: [], ai: "기다리는 동안 코드가 바뀌어 AI의 답을 적용하지 않았습니다" });
          return;
        }
        setOutcome({ understood: [], unread: [], diff: diffLines(asked, response.source), ai: aiNote(response) });
        onApply(response.source);
      })
      .catch((error: unknown) => {
        const reason = error instanceof ApiRequestError ? error.message : "연결에 실패했습니다";
        setOutcome({ understood, unread, diff: [], ai: `AI에게 묻지 못했습니다: ${reason}` });
      })
      .finally(() => setAsking(false));
  };
  const speak = (sentence: string, mode: SpeechMode) => {
    if (sentence.trim() === "" || asking) return;
    const result = interpret(sentence, source, mode);
    if (!result.ok && assist?.enabled) {
      setOutcome({ understood: result.understood, unread: result.unread, diff: [], ai: "못 읽은 말이 있어 AI에게 묻는 중입니다" });
      askAi(sentence, mode, result.understood, result.unread);
      return;
    }
    setOutcome({ understood: result.understood, unread: result.unread, diff: result.ok ? diffLines(source, result.source) : [], ai: null });
    if (result.ok) onApply(result.source);
  };
  const changed = outcome?.diff.filter((line) => line.kind !== "same") ?? [];
  return (
    <section className="bt-speech" aria-label="말하기">
      <form
        className="bt-speech-row"
        onSubmit={(event) => {
          event.preventDefault();
          speak(text, "edit");
        }}
      >
        <input className="bt-speech-input" aria-label="말로 쓰기" placeholder="예: 5일선 이탈 손절 추가해줘" value={text} onChange={(event) => setText(event.target.value)} />
        <button type="submit" className="bt-tool" disabled={asking}>
          지금 코드 고치기
        </button>
        <button type="button" className="bt-tool" disabled={asking} onClick={() => speak(text, "new")}>
          새 전략으로 시작
        </button>
        <button type="button" className="bt-tool" disabled={!canUndo} onClick={onUndo}>
          되돌리기
        </button>
      </form>
      {assist?.enabled && (
        <p className="bt-ai-usage" aria-label="AI 사용량">
          AI 오늘 {assist.usage.spent.dayCalls}/{assist.usage.limits.dayCalls}회 · 이번 달 {assist.usage.spent.monthCalls}/{assist.usage.limits.monthCalls}회
        </p>
      )}
      <div className="bt-examples" role="group" aria-label="예시 문장">
        {EXAMPLES.map((example) => (
          <button key={example} type="button" className="bt-example" data-mode="new" onClick={() => { setText(example); speak(example, "new"); }}>
            {example}
          </button>
        ))}
        {EDIT_EXAMPLES.map((example) => (
          <button key={example} type="button" className="bt-example" data-mode="edit" onClick={() => { setText(example); speak(example, "edit"); }}>
            {example}
          </button>
        ))}
      </div>
      {outcome && (
        <div className="bt-speech-result">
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
