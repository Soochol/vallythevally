import { useState } from "react";
import { diffLines, EDIT_EXAMPLES, EXAMPLES, interpret, type DiffLine, type SpeechMode } from "./offline";

export interface SpeechOutcome {
  understood: string[];
  unread: string[];
  diff: DiffLine[];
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
  const speak = (sentence: string, mode: SpeechMode) => {
    if (sentence.trim() === "") return;
    const result = interpret(sentence, source, mode);
    setOutcome({ understood: result.understood, unread: result.unread, diff: result.ok ? diffLines(source, result.source) : [] });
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
        <button type="submit" className="bt-tool">
          지금 코드 고치기
        </button>
        <button type="button" className="bt-tool" onClick={() => speak(text, "new")}>
          새 전략으로 시작
        </button>
        <button type="button" className="bt-tool" disabled={!canUndo} onClick={onUndo}>
          되돌리기
        </button>
      </form>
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
          {outcome.unread.length > 0 && (
            <p className="bt-banner bt-banner-warning" role="alert">
              못 읽은 부분이 있어 코드를 바꾸지 않았습니다: {outcome.unread.join(", ")}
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
