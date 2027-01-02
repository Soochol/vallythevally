import { EditorView } from "@codemirror/view";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { BacktestDiagnostic } from "../../../api/generated/BacktestDiagnostic";
import type { StrategyCodeHost } from "../../../lib/strategyCodeHost";
import { GlyphIcon, MoreIcon, UndoIcon } from "../../../ui/icons";
import type { ScriptAnalysis } from "../../../wasm/script/script";
import { CodeEditor, type EditorMemory } from "../../code-editor/CodeEditor";
import { offsetAt } from "../../code-editor/codeTokens";
import type { EditPace } from "../../code-editor/editPace";
import { ERROR_DELAY_MS } from "../../code-editor/errorDelay";
import type { LanguageService } from "../../code-editor/languageService";
import { plainMessage } from "../../code-editor/plainMessage";
import type { Loaded } from "../../code-editor/useLoaded";
import { useLasting } from "../../code-editor/useLasting";
import { CodeHead } from "../../code-panel/CodeHead";
import { useCopiedCode } from "../../code-panel/useCopiedCode";
import { argHelpAt } from "../../custom-indicator/argHelp";
import { changeBetween } from "../../custom-indicator/code/change";
import { fixFor } from "../../custom-indicator/code/fix";
import { planInsert } from "../../custom-indicator/code/snippet";
import { FunctionDictionary } from "../../custom-indicator/dictionary/FunctionDictionary";
import type { DictionaryEntry } from "../../custom-indicator/dictionary/types";
import { DictionaryPane, useDictionaryPlace } from "../../custom-indicator/DictionaryPane";
import { Menu, type MenuItem } from "../../menu/Menu";
import { MenuGlyph } from "../../menu/MenuGlyph";
import { TextButton } from "../../ui/WindowRows";
import { nameOf } from "../drawer";
import { strategyBook, strategyLine } from "../strategyBook";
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

const NO_PROBLEMS: ReadonlyArray<Problem> = [];
const NO_EXAMPLES = () => [];

interface Props {
  source: string;
  diagnostics: ReadonlyArray<Problem>;
  analysis: ScriptAnalysis | null;
  language: Loaded<LanguageService>;
  formatTick: number;
  memory: EditorMemory;
  request: StrategyCodeHost["request"];
  onClose: () => void;
  canUndo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onChange: (source: string, pace: EditPace) => void;
  onFormat: () => void;
}

export function EditorPane({ source, diagnostics: found, analysis, language, formatTick, memory, request, onClose, canUndo, onUndo, onRedo, onChange, onFormat }: Props) {
  const service = language.value;
  const [readbackOpen, setReadbackOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [caret, setCaret] = useState(0);
  const [refusedAt, setRefusedAt] = useState<string | null>(null);
  const editor = useRef<EditorView | null>(null);
  const touched = useRef(false);
  const body = useRef<HTMLDivElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const dictionary = useDictionaryPlace(body, false);
  const copiedCode = useCopiedCode(source);
  const [extensions] = useState(() => [
    EditorView.updateListener.of((update) => {
      if (update.selectionSet || update.docChanged) setCaret(update.state.selection.main.head);
    }),
    EditorView.domEventHandlers({
      focus() {
        touched.current = true;
        return false;
      },
    }),
  ]);
  const book = useMemo(() => (service ? strategyBook(service) : null), [service]);
  const arg = useMemo(() => (book ? argHelpAt(source, caret, book.find)?.slots.find((slot) => slot.active) : undefined), [book, source, caret]);
  const showErrors = useLasting(found.length > 0, ERROR_DELAY_MS);
  const diagnostics = showErrors ? found : NO_PROBLEMS;
  const fix = showErrors && analysis && !analysis.ok && analysis.diagnostics[0] ? fixFor(source, analysis.diagnostics[0]) : null;

  const goTo = ({ line, col }: Pick<Problem, "line" | "col">) => {
    const view = editor.current;
    if (!view) return;
    view.dispatch({ selection: { anchor: Math.min(view.state.doc.length, offsetAt(view.state.doc.toString(), line, col)) }, scrollIntoView: true });
    view.focus();
  };

  useEffect(() => {
    const view = editor.current;
    if (!view || request?.caret === undefined) return;
    if (request.caret === "keep") view.focus();
    else goTo(request.caret);
  }, [request]);

  const applyFix = (fixed: string) => {
    const view = editor.current;
    if (!view) return;
    view.dispatch({ changes: changeBetween(view.state.doc.toString(), fixed), userEvent: "input.fix" });
    view.focus();
  };

  const insert = (entry: DictionaryEntry) => {
    const view = editor.current;
    if (!view || !service) return;
    const doc = view.state.doc.toString();
    const { from, to } = touched.current ? view.state.selection.main : { from: doc.length, to: doc.length };
    const plan = planInsert(doc, { from, to }, entry, (next) => service.analyze(next).ok, strategyLine);
    setRefusedAt(plan ? null : doc);
    if (!plan) return;
    touched.current = true;
    view.dispatch({ changes: plan.changes, selection: { anchor: plan.caret }, scrollIntoView: true });
  };

  const firstError = diagnostics[0];
  const lines = source.split("\n").length;
  const strategyName = nameOf(source);
  const more: MenuItem[] = [
    { kind: "action", label: "서식 맞추기", icon: <MenuGlyph name="list" />, shortcut: "Ctrl+Shift+F", disabled: !service, onSelect: onFormat },
    { kind: "action", label: "코드 전체 복사", icon: <GlyphIcon name="code" />, disabled: source.trim() === "", onSelect: copiedCode.copy },
  ];

  const statusText = (): string => {
    if (copiedCode.said !== null) return copiedCode.said;
    if (firstError) return `오류 ${diagnostics.length}건 · ${firstError.line}줄 ${firstError.col}칸 ${plainMessage(firstError.message)}`;
    if (language.failed) return "코드를 검사하지 못했습니다";
    if (found.length > 0) return `${lines}줄`;
    return service ? `오류 없음 · ${lines}줄` : "코드 검사를 준비하는 중";
  };

  const under = (): ReactNode => {
    if (diagnostics.length > 0) {
      return (
        <ul className="bt-diagnostics" aria-label="코드 오류">
          {diagnostics.map((d, i) => (
            <li key={i} data-line={d.line} data-category={d.category}>
              <button type="button" className="bt-diag-go" onClick={() => goTo(d)}>
                <span className="bt-diag-at">
                  {d.line}줄 {d.col}칸
                </span>
                <span className="bt-diag-kind">{CATEGORY_LABEL[d.category]}</span>
                <span>{plainMessage(d.message)}</span>
              </button>
              {i === 0 && fix && <button type="button" className="btn btn-sm" onClick={() => applyFix(fix.source)}>{fix.label}</button>}
            </li>
          ))}
        </ul>
      );
    }
    if (refusedAt === source) return <p className="ci-help" role="status">이 자리에는 넣을 수 없습니다</p>;
    const help = arg && <p className="ci-help"><b>{arg.label}</b>{arg.help}</p>;
    const readback = readbackOpen && analysis?.ok && (
      <section className="bt-readback" aria-label="읽은 대로">
        <ol>
          {analysis.summary.map((line, index) => (
            <li key={index} data-line={line.line}>
              {line.line > 0 && <span className="bt-readback-at">{line.line}줄</span>}
              <span>{line.text}</span>
            </li>
          ))}
        </ol>
      </section>
    );
    return help || readback ? <>{help}{readback}</> : null;
  };

  return (
    <section className="ci" aria-label="전략 코드 편집">
      <CodeHead
        name={<span className="ci-title" title={strategyName} data-hover-tooltip="">{strategyName}</span>}
        status={
          <>
            <span className="bt-code-status" data-error={firstError || language.failed ? "" : undefined}>{statusText()}</span>
            {language.failed && <button type="button" className="btn btn-sm" onClick={language.retry}>다시 시도</button>}
          </>
        }
        inline={!firstError && !language.failed}
        actions={
          <>
            <button type="button" className="icon-btn" aria-label="되돌리기" title="되돌리기 (Ctrl+Z)" disabled={!canUndo} onClick={onUndo}><UndoIcon /></button>
            <TextButton expanded={readbackOpen} disabled={!analysis?.ok} onClick={() => setReadbackOpen((open) => !open)}>읽은 대로</TextButton>
            <TextButton pressed={dictionary.open} onClick={dictionary.toggle}>함수 사전</TextButton>
            <button ref={moreButton} type="button" className="icon-btn" aria-label="더 보기" title="더 보기" aria-haspopup="menu" aria-expanded={moreOpen} onClick={() => setMoreOpen(!moreOpen)}><MoreIcon /></button>
          </>
        }
        onClose={onClose}
      />
      {moreOpen && <Menu label="더 보기" className="ci-more" items={more} root={moreButton} onClose={() => setMoreOpen(false)} />}
      <div ref={body} className="ci-body" data-stacked={dictionary.stacked || undefined}>
        <div className="ci-code">
          <div className="ci-editor">
            <CodeEditor source={source} onChange={onChange} onUndo={onUndo} onRedo={onRedo} diagnostics={diagnostics} service={service} formatTick={formatTick} extensions={extensions} editorRef={editor} memory={memory} />
          </div>
          <div className="ci-under">{under()}</div>
        </div>
        {dictionary.open && book && (
          <DictionaryPane body={body} stacked={dictionary.stacked}>
            <FunctionDictionary book={book} initialTab="do" runExample={NO_EXAMPLES} onInsert={insert} />
          </DictionaryPane>
        )}
      </div>
    </section>
  );
}
