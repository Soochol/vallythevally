import { EditorView } from "@codemirror/view";
import { useEffect, useRef, useState } from "react";
import type { BacktestDiagnostic } from "../../../api/generated/BacktestDiagnostic";
import { useCodePanel } from "../../../stores/codePanel";
import { UndoIcon } from "../../../ui/icons";
import type { ScriptAnalysis } from "../../../wasm/script/script";
import { CodeEditor, type EditorMemory } from "../../code-editor/CodeEditor";
import { offsetAt } from "../../code-editor/codeTokens";
import type { LanguageService } from "../../code-editor/languageService";
import { plainMessage } from "../../code-editor/plainMessage";
import { CodeHead } from "../../code-panel/CodeHead";
import { TextButton } from "../../ui/WindowRows";
import "../../custom-indicator/indicatorEditor.css";

export type Problem = Pick<BacktestDiagnostic, "line" | "col" | "category" | "message">;

const CATEGORY_LABEL: Record<BacktestDiagnostic["category"], string> = {
  blocked: "막힘",
  outside_subset: "서브셋 밖",
  syntax: "문법",
  invalid: "검사",
  limit: "한도",
  not_yet: "아직 지원 안 함",
};

interface Props {
  source: string;
  diagnostics: ReadonlyArray<Problem>;
  analysis: ScriptAnalysis | null;
  service: LanguageService | null;
  formatTick: number;
  memory: EditorMemory;
  canUndo: boolean;
  onUndo: () => void;
  onChange: (source: string) => void;
  onFormat: () => void;
}

export function EditorPane({ source, diagnostics, analysis, service, formatTick, memory, canUndo, onUndo, onChange, onFormat }: Props) {
  const [readbackOpen, setReadbackOpen] = useState(false);
  const editor = useRef<EditorView | null>(null);
  const target = useCodePanel((s) => s.target);
  useEffect(() => {
    const view = editor.current;
    if (!view || target?.kind !== "strategy" || target.caret === undefined) return;
    if (target.caret !== "keep") {
      const at = offsetAt(view.state.doc.toString(), target.caret.line, target.caret.col);
      view.dispatch({ selection: { anchor: Math.min(view.state.doc.length, at) }, scrollIntoView: true });
    }
    view.focus();
  }, [target]);
  const firstError = diagnostics[0];
  const lines = source.split("\n").length;
  return (
    <section className="ci" aria-label="전략 코드 편집">
      <CodeHead
        name={<span className="ci-title">전략 코드</span>}
        status={
          <span className="bt-code-status bt-num" data-error={firstError ? "" : undefined}>
            {firstError ? `오류 ${diagnostics.length}건 · ${firstError.line}줄 ${firstError.col}칸 ${plainMessage(firstError.message)}` : `오류 없음 · ${lines}줄`}
          </span>
        }
        inline={!firstError}
        actions={
          <>
            <button type="button" className="icon-btn" aria-label="되돌리기" title="되돌리기" disabled={!canUndo} onClick={onUndo}><UndoIcon /></button>
            <TextButton expanded={readbackOpen} disabled={!analysis?.ok} onClick={() => setReadbackOpen((open) => !open)}>읽은 대로</TextButton>
            <TextButton disabled={!service} onClick={onFormat}>서식 맞추기</TextButton>
          </>
        }
        onClose={() => useCodePanel.getState().close()}
      />
      <div className="ci-body">
        <div className="ci-code">
          <div className="ci-editor">
            <CodeEditor source={source} onChange={onChange} diagnostics={diagnostics} service={service} formatTick={formatTick} editorRef={editor} memory={memory} />
          </div>
          {(diagnostics.length > 0 || (readbackOpen && analysis?.ok)) && (
            <div className="ci-under">
              {diagnostics.length > 0 ? (
                <ul className="bt-diagnostics" aria-label="코드 오류">
                  {diagnostics.map((d, i) => (
                    <li key={i} data-line={d.line} data-category={d.category}>
                      <span className="bt-diag-at">
                        {d.line}줄 {d.col}칸
                      </span>
                      <span className="bt-diag-kind">{CATEGORY_LABEL[d.category]}</span>
                      <span>{plainMessage(d.message)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                analysis?.ok && (
                  <section className="bt-readback" aria-label="읽은 대로">
                    <ol>
                      {analysis.summary.map((line, index) => (
                        <li key={index} data-line={line.line}>
                          {line.line > 0 && <span className="bt-readback-at bt-num">{line.line}줄</span>}
                          <span>{line.text}</span>
                        </li>
                      ))}
                    </ol>
                  </section>
                )
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
