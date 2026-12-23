import { useId, useMemo, useState } from "react";
import type { ScriptAnalysis } from "../../../wasm/script/script";
import { DialogFrame } from "../../../ui/DialogParts";
import { EXAMPLES, interpret } from "../offline";
import { GROUP_LABEL, PHASE2_TEMPLATES, TEMPLATES, type TemplateGroup } from "../templates";
import { BLANK_SOURCE } from "./blankStrategy";

interface Props {
  analyze: ((source: string) => ScriptAnalysis) | null;
  onPick: (source: string) => void;
  onSay: (sentence: string) => void;
  onWriteCode: (source: string) => void;
  onClose: () => void;
}

export function NewStrategyDialog({ analyze, onPick, onSay, onWriteCode, onClose }: Props) {
  const titleId = useId();
  const [sentence, setSentence] = useState("");
  const read = useMemo(() => (sentence.trim() === "" ? null : interpret(sentence, "", "new")), [sentence]);
  const preview = useMemo(() => {
    if (!read?.ok || !analyze) return null;
    const analysis = analyze(read.source);
    return analysis.ok ? analysis.summary.filter((line) => !line.text.startsWith("「")) : null;
  }, [read, analyze]);
  const start = () => {
    if (!read) return;
    if (read.ok) onPick(read.source);
    else onSay(sentence);
  };
  const groups = Object.keys(GROUP_LABEL) as TemplateGroup[];
  return (
    <DialogFrame solid panelClassName="bt-dialog" labelledBy={titleId} onClose={onClose} width="w-[min(960px,calc(100vw-32px))] h-[min(760px,88dvh)]">
      <div className="bt-dialog-head">
        <h2 id={titleId}>새 전략</h2>
        <span className="bt-muted">지금 전략은 되돌리기로 돌아옵니다.</span>
        <button type="button" className="btn" onClick={onClose}>
          닫기
        </button>
      </div>
      <div className="bt-dialog-body bt-new">
        <section aria-label="말로 쓰기" className="bt-new-say">
          <h3 className="page-part-title">말로 쓰기</h3>
          <form
            className="bt-new-say-row"
            onSubmit={(event) => {
              event.preventDefault();
              start();
            }}
          >
            <input className="bt-field" aria-label="새 전략을 말로 쓰기" placeholder="언제 사고 언제 팔지 적으세요" value={sentence} onChange={(event) => setSentence(event.target.value)} />
            <button type="submit" className="btn btn-primary" disabled={read === null}>
              이 전략으로 시작
            </button>
          </form>
          <div className="bt-new-examples" role="group" aria-label="새 전략 예시 문장">
            {EXAMPLES.slice(0, 3).map((example) => (
              <button key={example} type="button" className="bt-example" onClick={() => setSentence(example)}>
                {example}
              </button>
            ))}
          </div>
          <div className="bt-new-preview" aria-live="polite">
            {read === null ? (
              <p className="bt-muted">적는 대로 읽어서 어떤 전략이 되는지 바로 보여 줍니다.</p>
            ) : preview ? (
              <ul aria-label="이렇게 읽었습니다">
                {preview.map((line, index) => (
                  <li key={index}>{line.text}</li>
                ))}
              </ul>
            ) : read.ok ? (
              <p className="bt-muted">{read.understood.join(", ")}</p>
            ) : (
              <p className="bt-muted">아직 다 읽지 못했습니다: {read.unread.join(", ")}. 시작하면 AI에게도 물어봅니다.</p>
            )}
          </div>
        </section>
        <section aria-label="예시에서 고르기" className="bt-new-templates">
          <h3 className="page-part-title">예시에서 고르기</h3>
          {groups.map((group) => (
            <section key={group} className="bt-template-group" aria-label={GROUP_LABEL[group]}>
              <h4>{GROUP_LABEL[group]}</h4>
              <ul>
                {TEMPLATES.filter((template) => template.group === group).map((template) => (
                  <li key={template.id} data-template={template.id}>
                    <button type="button" className="bt-template-card" aria-label={`${template.name} 템플릿 쓰기`} onClick={() => onPick(template.source)}>
                      <b>{template.name}</b>
                      <span>{template.summary}</span>
                    </button>
                  </li>
                ))}
                {PHASE2_TEMPLATES.filter((template) => template.group === group).map((upcoming) => (
                  <li key={upcoming.id} data-template={upcoming.id} data-phase="2">
                    <button type="button" className="bt-template-card" disabled aria-label={`${upcoming.name} (${upcoming.stage} 예정)`}>
                      <b>{upcoming.name}</b>
                      <span>{upcoming.summary}</span>
                      <span>{upcoming.stage} 계열이 들어오면 열립니다.</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </section>
        <section aria-label="코드로 시작" className="bt-new-blank">
          <h3 className="page-part-title">코드로 시작</h3>
          <button type="button" className="btn" onClick={() => onWriteCode(BLANK_SOURCE)}>
            짧은 코드에서 시작
          </button>
        </section>
      </div>
    </DialogFrame>
  );
}
