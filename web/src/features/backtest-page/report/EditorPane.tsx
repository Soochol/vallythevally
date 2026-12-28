import { useState } from "react";
import type { BacktestDiagnostic } from "../../../api/generated/BacktestDiagnostic";
import type { ScriptAnalysis } from "../../../wasm/script/script";
import { CodeEditor } from "../../code-editor/CodeEditor";
import type { LanguageService } from "../../code-editor/languageService";

import { plainMessage } from "../../code-editor/plainMessage";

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
  onChange: (source: string) => void;
  onFormat: () => void;
}

export function EditorPane({ source, diagnostics, analysis, service, formatTick, onChange, onFormat }: Props) {
  const [readbackOpen, setReadbackOpen] = useState(false);
  const firstError = diagnostics[0];
  const lines = source.split("\n").length;
  return (
    <section className="bt-code-pane" aria-label="전략 코드 편집">
      <h2 className="page-part-title">전략 코드</h2>
      <CodeEditor source={source} onChange={onChange} diagnostics={diagnostics} service={service} formatTick={formatTick} />
      <div className="bt-editor-status">
        <div className="bt-status-line" data-error={firstError ? "" : undefined}>
          <span className="bt-dot" data-tone={firstError ? "bad" : "ok"} aria-hidden="true" />
          <span className="bt-status-text bt-num">
            {firstError ? `오류 ${diagnostics.length}건 · ${firstError.line}줄 ${firstError.col}칸 ${plainMessage(firstError.message)}` : `오류 없음 · ${lines}줄`}
          </span>
          <div className="bt-status-actions">
            <button type="button" className="btn btn-ghost btn-sm" aria-expanded={readbackOpen} disabled={!analysis?.ok} onClick={() => setReadbackOpen((open) => !open)}>
              읽은 대로
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={!service} onClick={onFormat}>
              서식 맞추기
            </button>
          </div>
        </div>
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
          readbackOpen &&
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
    </section>
  );
}
