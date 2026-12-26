import { EditorView } from "@codemirror/view";
import { type ReactNode, type RefObject, useMemo, useRef, useState } from "react";
import type { WindowId } from "../../layout/kinds";
import type { ScriptDiagnostic, ScriptIndicator, ScriptIndicatorAnalysis } from "../../wasm/script/script";
import { CloseIcon } from "../../ui/icons";
import { CodeEditor } from "../backtest-page/CodeEditor";
import { offsetAt } from "../backtest-page/codeText";
import { plainMessage } from "../backtest-page/report/plainMessage";
import { useLasting } from "../backtest-page/useLasting";
import { argHelpAt } from "./argHelp";
import { changeBetween } from "./code/change";
import { fixFor } from "./code/fix";
import { addPlotLine, codeNumbers, MAX_PLOTS, removeDrawn, setNumber, type CodeNumber, type NumberEdit } from "./code/plots";
import { drawnLabels } from "./drawnLabels";
import { planInsert, type SnippetPlan } from "./code/snippet";
import { FunctionDictionary } from "./dictionary/FunctionDictionary";
import type { DictionaryEntry } from "./dictionary/types";
import { indicatorExtensions, showDrop, type EditorHooks } from "./editorExtensions";
import { HeadNumbers } from "./HeadNumbers";
import { Knobs } from "./Knobs";
import { useIndicatorLanguage } from "./language";
import { MAX_DESCRIPTION_CHARS, MAX_NAME_CHARS } from "./panelSession";
import { nextColor, PlotRows } from "./PlotRows";
import { saveText, type SaveView } from "./saveStatus";
import type { Place, PlotLook } from "./types";
import { useLineValues } from "./useLineValues";
import { createValueColumn } from "./valueColumn";
import "./indicatorEditor.css";

const ERROR_DELAY_MS = 700;
const NO_DIAGNOSTICS: readonly ScriptDiagnostic[] = [];

export interface IndicatorEditorProps {
  cellId: WindowId;
  name: string;
  onRename(name: string): void;
  base: { readonly label: string; readonly about: string } | null;
  description: string;
  onDescribe(description: string): void;
  view: SaveView;
  copied: boolean;
  onRetry(): void;
  onLogin: (() => void) | null;
  restore: { readonly changed: boolean; run(): void } | null;
  canUndo: boolean;
  onUndo(): void;
  onCopy: (() => void) | null;
  source: string;
  onSource(source: string): void;
  analysis: ScriptIndicatorAnalysis | null;
  params: Readonly<Record<string, number>>;
  onParam(key: string, value: number, phase: "preview" | "commit"): void;
  plots: readonly PlotLook[];
  onPlotLook(label: string, patch: Partial<PlotLook>): void;
  place: Place;
  onPlace(place: Place): void;
  numberKeys: readonly (string | null)[] | null;
  onTune(index: number, value: number): boolean;
  onFill(name: string, description: string): void;
  onNew(): void;
  loading: boolean;
  onLoading(open: boolean): void;
  load(anchor: RefObject<HTMLButtonElement | null>): ReactNode;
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
  const { name, base, source, analysis, plots, view } = props;
  const language = useIndicatorLanguage();
  const editor = useRef<EditorView | null>(null);
  const touched = useRef(false);
  const dragged = useRef<DictionaryEntry | null>(null);
  const [draftName, setDraftName] = useState<string | null>(null);
  const [draftDescription, setDraftDescription] = useState<string | null>(null);
  const loadButton = useRef<HTMLButtonElement>(null);
  const [cursor, setCursor] = useState({ line: 1, offset: 0 });
  const [dropLabel, setDropLabel] = useState<string | null>(null);
  const [refusedAt, setRefusedAt] = useState<string | null>(null);

  const drawn = useLastDrawn(analysis, source);
  const broken = analysis !== null && !analysis.ok;
  const showError = useLasting(broken, ERROR_DELAY_MS);
  const diagnostics = useMemo(() => (showError && analysis && !analysis.ok ? analysis.diagnostics : NO_DIAGNOSTICS), [showError, analysis]);
  const diagnostic = diagnostics[0];
  const fix = diagnostic ? fixFor(source, diagnostic) : null;
  const numbers = useMemo(() => codeNumbers(drawn?.source ?? ""), [drawn?.source]);
  const meaning = analysis?.ok ? analysis.summary.find((line) => line.line === cursor.line)?.text : undefined;
  const argHelp = useMemo(() => argHelpAt(source, cursor.offset), [source, cursor.offset]);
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
    if (!language || props.onTune(numbers.indexOf(number), value)) return;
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
    const plan = planInsert(doc, { from, to }, entry, language.accepts);
    applyPlan(plan);
    if (plan) fillFrom(entry, doc);
  };

  const fillFrom = (entry: DictionaryEntry, before: string) => {
    if (entry.kind === "recipe" && before.trim() === "") props.onFill(entry.ko, entry.description);
  };

  const hooks = useRef<EditorHooks>(null!);
  hooks.current = {
    dragged: () => dragged.current,
    accepts: () => language?.accepts ?? null,
    onDropPreview: setDropLabel,
    onDropPlan: (plan, entry) => {
      const before = editor.current?.state.doc.toString() ?? "";
      applyPlan(plan);
      if (plan) fillFrom(entry, before);
    },
    onNumberRenamed: carryRename,
    onTune: (index, value) => props.onTune(index, value),
    onCursor: (line, offset) => setCursor({ line, offset }),
    onFocus: () => {
      touched.current = true;
    },
  };
  const [column] = useState(createValueColumn);
  const [extensions] = useState(() => [indicatorExtensions(hooks), column.extension, EditorView.lineWrapping]);
  useLineValues(column, { cellId: props.cellId, language, drawn, source, broken, params: props.params, plots });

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
    if (meaning) return <p><b>{cursor.line}줄의 뜻</b> {meaning}</p>;
    return <p className="ci-hint">{source.trim() === "" ? "하고 싶은 것을 아래에서 고르면 이름과 설명까지 채워집니다" : "줄을 누르면 그 줄의 뜻을 보여 줍니다"}</p>;
  };

  return (
    <div className="ci">
      <div className="ci-head">
        {base ? <span className="ci-title">{base.label}</span> : (
          <input
            className="ci-title"
            aria-label="지표 이름"
            maxLength={MAX_NAME_CHARS}
            value={draftName ?? name}
            onChange={(event) => {
              setDraftName(event.target.value);
              if (event.target.value.trim() !== "") props.onRename(event.target.value);
            }}
            onBlur={() => setDraftName(null)}
          />
        )}
        <HeadNumbers numbers={numbers} keys={props.numberKeys} frozen={broken} onNumber={(index, value) => changeNumber(numbers[index]!, value)} />
        <span className="ci-head-actions">
          <button ref={loadButton} type="button" className="btn btn-sm btn-ghost" aria-haspopup="dialog" aria-expanded={props.loading} onClick={() => props.onLoading(!props.loading)}>불러오기</button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={props.onNew}>새로 만들기</button>
          <button type="button" className="icon-btn" aria-label="닫기" onClick={props.onClose}><CloseIcon size={14} /></button>
        </span>
      </div>
      {props.loading && props.load(loadButton)}
      {base ? <p className="ci-about">{base.about}</p> : (
        <input
          className="ci-about"
          aria-label="지표 설명"
          maxLength={MAX_DESCRIPTION_CHARS}
          placeholder="설명 적기. 불러올 때 이름 아래에 보입니다"
          value={draftDescription ?? props.description}
          onChange={(event) => {
            setDraftDescription(event.target.value);
            props.onDescribe(event.target.value);
          }}
          onBlur={() => setDraftDescription(null)}
        />
      )}
      <div className="ci-state">
        <span className="ci-saved" data-state={view.kind} role="status">{props.copied ? `복사본을 만들었습니다 · ${saveText(view)}` : saveText(view)}</span>
        <span className="ci-state-actions">
          {view.kind === "failed" && <button type="button" className="btn btn-sm" onClick={props.onRetry}>다시 시도</button>}
          {props.onLogin && <button type="button" className="btn btn-sm" onClick={props.onLogin}>저장</button>}
          {props.restore && <button type="button" className="btn btn-sm btn-ghost" disabled={!props.restore.changed} onClick={props.restore.run}>처음 코드로</button>}
          {(props.canUndo || (!base && props.onCopy)) && <button type="button" className="btn btn-sm btn-ghost" disabled={!props.canUndo} onClick={props.onUndo}>되돌리기</button>}
          {props.onCopy && <button type="button" className={base ? "btn btn-sm btn-primary" : "btn btn-sm btn-ghost"} onClick={props.onCopy}>복사본 만들기</button>}
        </span>
      </div>
      <div className="ci-editor">
        <CodeEditor source={source} onChange={props.onSource} diagnostics={diagnostics} service={language} ariaLabel="지표 코드" extensions={extensions} editorRef={editor} />
      </div>
      <div className="ci-controls">
        <Knobs params={drawn?.indicator.params ?? []} values={props.params} onParam={props.onParam} />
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
      <div className="ci-say" aria-live="polite">
        {say()}
        {argHelp && dropLabel === null && (
          <p className="ci-args">
            <b>{argHelp.ko}</b>
            {argHelp.slots.map((slot) => (
              <span key={slot.label} data-active={slot.active || undefined} aria-current={slot.active || undefined}>{slot.label}<small>{slot.help}</small></span>
            ))}
          </p>
        )}
      </div>
      <div className="ci-dictionary">
        {language && (
          <FunctionDictionary
            initialTab={source.trim() === "" ? "do" : "fn"}
            runExample={language.runExample}
            onInsert={insert}
            onDragStart={(entry) => {
              dragged.current = entry;
            }}
            onDragEnd={endDrag}
          />
        )}
      </div>
    </div>
  );
}
