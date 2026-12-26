import type { EditorView } from "@codemirror/view";
import { useMemo, useRef, useState } from "react";
import type { ScriptDiagnostic, ScriptIndicator, ScriptIndicatorAnalysis } from "../../wasm/script/script";
import { CodeEditor } from "../backtest-page/CodeEditor";
import { offsetAt } from "../backtest-page/codeText";
import { plainMessage } from "../backtest-page/report/plainMessage";
import { useLasting } from "../backtest-page/useLasting";
import { changeBetween } from "./code/change";
import { fixFor } from "./code/fix";
import { addPlotLine, codeNumbers, MAX_PLOTS, ownNumber, removeDrawn, setNumber, type CodeNumber, type NumberEdit } from "./code/plots";
import { drawnLabels } from "./drawnLabels";
import { planInsert, type SnippetPlan } from "./code/snippet";
import { FunctionDictionary } from "./dictionary/FunctionDictionary";
import type { DictionaryEntry } from "./dictionary/types";
import { indicatorExtensions, showDrop, type EditorHooks } from "./editorExtensions";
import { Knobs } from "./Knobs";
import { useIndicatorLanguage } from "./language";
import { nextColor, PlotRows } from "./PlotRows";
import type { Place, PlotLook } from "./types";
import "./indicatorEditor.css";

const ERROR_DELAY_MS = 700;
const MAX_NAME_CHARS = 40;
const NO_DIAGNOSTICS: readonly ScriptDiagnostic[] = [];
const SAVE_STATE = { saved: "저장됨", saving: "저장하는 중", failed: "저장하지 못했습니다" } as const;

export interface IndicatorEditorProps {
  title: string;
  onRename(name: string): void;
  source: string;
  onSource(source: string): void;
  notice: string | null;
  analysis: ScriptIndicatorAnalysis | null;
  params: Readonly<Record<string, number>>;
  onParam(key: string, value: number, phase: "preview" | "commit"): void;
  plots: readonly PlotLook[];
  onPlotLook(label: string, patch: Partial<PlotLook>): void;
  place: Place;
  onPlace(place: Place): void;
  canUndo: boolean;
  onUndo(): void;
  save: { kind: "auto"; state: keyof typeof SAVE_STATE | null } | { kind: "login"; onSave(): void };
  onClose(): void;
}

interface Drawn {
  readonly indicator: ScriptIndicator;
  readonly source: string;
}

function useLastDrawn(analysis: ScriptIndicatorAnalysis | null, source: string): Drawn | null {
  const [last, setLast] = useState<Drawn | null>(null);
  if (!analysis?.ok) return last;
  if (last?.indicator !== analysis.indicator || last.source !== source) setLast({ indicator: analysis.indicator, source });
  return { indicator: analysis.indicator, source };
}

export function IndicatorEditor(props: IndicatorEditorProps) {
  const { title, source, analysis, plots, notice, save } = props;
  const language = useIndicatorLanguage();
  const editor = useRef<EditorView | null>(null);
  const touched = useRef(false);
  const dragged = useRef<DictionaryEntry | null>(null);
  const [draftName, setDraftName] = useState<string | null>(null);
  const [showDictionary, setShowDictionary] = useState(true);
  const [cursorLine, setCursorLine] = useState(1);
  const [dropLabel, setDropLabel] = useState<string | null>(null);
  const [refusedAt, setRefusedAt] = useState<string | null>(null);

  const drawn = useLastDrawn(analysis, source);
  const broken = analysis !== null && !analysis.ok;
  const showError = useLasting(broken, ERROR_DELAY_MS);
  const diagnostics = useMemo(() => (showError && analysis && !analysis.ok ? analysis.diagnostics : NO_DIAGNOSTICS), [showError, analysis]);
  const diagnostic = diagnostics[0];
  const fix = diagnostic ? fixFor(source, diagnostic) : null;
  const numbers = useMemo(() => codeNumbers(drawn?.source ?? ""), [drawn?.source]);
  const loose = numbers.filter((number) => number.plot === null || ownNumber(numbers, number.plot) !== number);
  const meaning = analysis?.ok ? analysis.summary.find((line) => line.line === cursorLine)?.text : undefined;
  const growable = useMemo(() => language !== null && drawn !== null && addPlotLine(drawn.source, language.accepts) !== null, [language, drawn?.source]);

  const apply = (next: string) => {
    const view = editor.current;
    if (!view) props.onSource(next);
    else view.dispatch({ changes: changeBetween(view.state.doc.toString(), next) });
  };

  const carryLook = (from: string, to: string, patch: Partial<PlotLook> = {}) => {
    const look = plots.find((one) => one.label === from);
    const { color = null, width = null, view = null, dashed } = look ?? {};
    props.onPlotLook(to, { color, width, view, ...(dashed ? { dashed } : {}), ...patch });
  };

  const carryRename = (edit: NumberEdit) => {
    if (edit.renamed) carryLook(edit.renamed.from, edit.renamed.to);
  };

  const changeNumber = (number: CodeNumber, value: number) => {
    if (!language) return;
    const edit = setNumber(source, number, value, language.accepts);
    apply(edit.source);
    carryRename(edit);
  };

  const addLine = () => {
    const added = language && addPlotLine(source, language.accepts);
    if (!added) return;
    apply(added.source);
    const used = new Set(plots.map((one) => one.color));
    let color = nextColor(plots.find((one) => one.label === added.copiedFrom)?.color ?? null);
    for (let tries = 0; used.has(color) && tries < used.size; tries += 1) color = nextColor(color);
    carryLook(added.copiedFrom, added.label, { color });
  };

  const applyPlan = (plan: SnippetPlan | null) => {
    const view = editor.current;
    if (!view) return;
    setRefusedAt(plan ? null : view.state.doc.toString());
    if (!plan) return;
    touched.current = true;
    view.dispatch({ changes: plan.changes, selection: { anchor: plan.caret }, scrollIntoView: true });
  };

  const insert = (entry: DictionaryEntry) => {
    const view = editor.current;
    if (!view || !language) return;
    const doc = view.state.doc.toString();
    const { from, to } = touched.current ? view.state.selection.main : { from: doc.length, to: doc.length };
    applyPlan(planInsert(doc, { from, to }, entry, language.accepts));
  };

  const hooks = useRef<EditorHooks>(null!);
  hooks.current = {
    dragged: () => dragged.current,
    accepts: () => language?.accepts ?? null,
    onDropPreview: setDropLabel,
    onDropPlan: applyPlan,
    onNumberRenamed: carryRename,
    onCursor: setCursorLine,
    onFocus: () => {
      touched.current = true;
    },
  };
  const [extensions] = useState(() => indicatorExtensions(hooks));

  const goTo = (at: ScriptDiagnostic) => {
    const view = editor.current;
    if (!view) return;
    view.dispatch({ selection: { anchor: Math.min(view.state.doc.length, offsetAt(source, at.line, at.col)) }, scrollIntoView: true });
    view.focus();
  };

  const endDrag = () => {
    dragged.current = null;
    setDropLabel(null);
    editor.current?.dispatch({ effects: showDrop.of(null) });
  };

  const say = () => {
    if (dropLabel !== null) return <p>놓으면: {dropLabel}</p>;
    if (diagnostic) {
      return (
        <div className="ci-error">
          <button type="button" className="ci-error-text" onClick={() => goTo(diagnostic)}>{diagnostic.line}줄: {plainMessage(diagnostic.message)}</button>
          {fix && <button type="button" className="btn btn-sm" onClick={() => apply(fix.source)}>{fix.label}</button>}
        </div>
      );
    }
    if (refusedAt === source) return <p>{(drawn ? drawnLabels(drawn.indicator).length : 0) >= MAX_PLOTS ? `선·표시·채움은 합쳐 ${MAX_PLOTS}개까지 그릴 수 있습니다` : "이 자리에는 넣을 수 없습니다"}</p>;
    if (meaning) return <p><span>이 줄의 뜻</span> {meaning}</p>;
    return <p>{source.trim() === "" ? "함수 사전에서 하나를 골라 넣으면 바로 그려집니다" : "재료와 함수는 한글로 쳐도 찾습니다"}</p>;
  };

  return (
    <div className="ci" data-dictionary={showDictionary || undefined}>
      <div className="ci-body">
        <div className="ci-code">
          <div className="ci-head">
            <input
              className="ci-title"
              aria-label="지표 이름"
              maxLength={MAX_NAME_CHARS}
              value={draftName ?? title}
              onChange={(event) => {
                setDraftName(event.target.value);
                if (event.target.value.trim() !== "") props.onRename(event.target.value);
              }}
              onBlur={() => setDraftName(null)}
            />
            {save.kind === "auto" && save.state !== null && <span className="ci-saved" data-state={save.state} role="status">{SAVE_STATE[save.state]}</span>}
            <button type="button" className="btn btn-sm btn-ghost" disabled={!props.canUndo} onClick={props.onUndo}>되돌리기</button>
            <button type="button" className="btn btn-sm btn-ghost" aria-pressed={showDictionary} onClick={() => setShowDictionary(!showDictionary)}>사전</button>
            {save.kind === "login" && <button type="button" className="btn btn-sm" onClick={save.onSave}>저장</button>}
            <button type="button" className="btn btn-sm btn-primary" onClick={props.onClose}>닫기</button>
          </div>
          {notice !== null && <p className="ci-notice">{notice}</p>}
          <div className="ci-editor">
            <CodeEditor source={source} onChange={props.onSource} diagnostics={diagnostics} service={language} ariaLabel="지표 코드" extensions={extensions} editorRef={editor} />
          </div>
          <div className="ci-say" aria-live="polite">{say()}</div>
          <div className="ci-controls">
            <Knobs params={drawn?.indicator.params ?? []} values={props.params} loose={loose} frozen={broken} onParam={props.onParam} onNumber={changeNumber} />
            <PlotRows
              plots={drawn?.indicator.plots ?? []}
              marks={drawn?.indicator.marks ?? []}
              fills={drawn?.indicator.fills ?? []}
              looks={plots}
              numbers={numbers}
              frozen={broken}
              place={props.place}
              onPlotLook={props.onPlotLook}
              onNumber={changeNumber}
              onRemove={(label) => language && apply(removeDrawn(source, label, language.accepts))}
              onAdd={growable ? addLine : null}
              onPlace={props.onPlace}
            />
          </div>
        </div>
        {showDictionary && (
          <div className="ci-dictionary">
            {language && (
              <FunctionDictionary
                runExample={language.runExample}
                onInsert={insert}
                onDragStart={(entry) => {
                  dragged.current = entry;
                }}
                onDragEnd={endDrag}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
