import { isolateHistory } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { WindowId } from "../../layout/kinds";
import { adjustCodePanelLayout, DEFAULT_CODE_PANEL_LAYOUT, keepCodePanelLayout, useCodePanelLayout } from "../../persist/codePanelLayout";
import { indicatorCssColor, isIndicatorColor } from "../../chart/indicators/kinds";
import type { ScriptDiagnostic, ScriptIndicator, ScriptIndicatorAnalysis, ScriptSpan, ScriptSummaryLine } from "../../wasm/script/script";
import { outputKey } from "../../lib/customCondition";
import { ChevronIcon, CloseIcon, MoreIcon, UndoIcon } from "../../ui/icons";
import { CodeEditor } from "../backtest-page/CodeEditor";
import { offsetAt } from "../backtest-page/codeText";
import { plainMessage } from "../backtest-page/report/plainMessage";
import { useLasting } from "../backtest-page/useLasting";
import { Menu, type MenuItem } from "../menu/Menu";
import { Select } from "../menu/Select";
import { TextButton } from "../ui/WindowRows";
import { argHelpAt } from "./argHelp";
import { changeBetween, type CodeChange } from "./code/change";
import { fixFor } from "./code/fix";
import { definedNames } from "./code/lexer";
import { convertPine, looksLikePine } from "./code/pine/convert";
import type { PineConversion } from "./code/pine/types";
import { alertCalls, addPlotLine, drawCalls, MAX_PLOTS, removeDrawn, type NumberEdit } from "./code/plots";
import { drawnLabels } from "./drawnLabels";
import { planInsert, type SnippetPlan } from "./code/snippet";
import { FunctionDictionary } from "./dictionary/FunctionDictionary";
import type { DictionaryEntry } from "./dictionary/types";
import { indicatorExtensions, showDrop, type EditorHooks, type PastedRange } from "./editorExtensions";
import { Knobs } from "./Knobs";
import { useIndicatorLanguage } from "./language";
import { drawnOn, LineLookPopover } from "./LineTools";
import { MAX_DESCRIPTION_CHARS, MAX_NAME_CHARS } from "./panelSession";
import { nextColor } from "./plotColors";
import { saveText, type SaveView } from "./saveStatus";
import { SplitHandle } from "./SplitHandle";
import type { Place, PlotLook } from "./types";
import { showUsedLines, usedLines } from "./usedLines";
import { useLineValues } from "./useLineValues";
import { createValueColumn, type LineLook } from "./valueColumn";
import "./indicatorEditor.css";

const ERROR_DELAY_MS = 700;
const NO_DIAGNOSTICS: readonly ScriptDiagnostic[] = [];
const MIN_CODE_WIDTH = 300;
const MIN_DICTIONARY_WIDTH = 200;
const PLACES = [{ value: "auto", label: "저절로" }, { value: "price", label: "봉 위" }, { value: "own", label: "아래 패널" }] as const;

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
  used?: ReadonlySet<string>;
  screenUse?: ReactNode;
  reveal?: ScriptSpan;
  params: Readonly<Record<string, number>>;
  onParam(key: string, value: number, phase: "preview" | "commit"): void;
  plots: readonly PlotLook[];
  onPlotLook(label: string, patch: Partial<PlotLook>): void;
  place: Place;
  onPlace(place: Place): void;
  onTune(index: number, value: number): boolean;
  onFill(name: string, description: string): void;
  loading: boolean;
  onLoading(open: boolean): void;
  load(anchor: RefObject<HTMLButtonElement | null>): ReactNode;
  onClose(): void;
}

interface Drawn {
  readonly indicator: ScriptIndicator;
  readonly source: string;
  readonly summary: readonly ScriptSummaryLine[];
}

function useLastDrawn(analysis: ScriptIndicatorAnalysis | null, source: string): Drawn | null {
  const [last, setLast] = useState<Drawn | null>(null);
  if (!analysis?.ok) return last;
  if (last?.indicator !== analysis.indicator || last.source !== source) setLast({ indicator: analysis.indicator, source, summary: analysis.summary });
  return { indicator: analysis.indicator, source, summary: analysis.summary };
}

type PineTalk = { readonly kind: "ask"; readonly pasted: PastedRange } | { readonly kind: "done"; readonly summary: string };

const conversionSummary = ({ movedLines, refusedLines, differingLines }: PineConversion): string =>
  [
    movedLines > 0 && `${movedLines}줄을 바꿨습니다`,
    refusedLines > 0 && `옮기지 못한 ${refusedLines}줄은 이유와 함께 주석으로 남겼습니다`,
    differingLines > 0 && `${differingLines}줄은 파인과 계산이 다릅니다`,
  ].filter(Boolean).join(". ");

function rewrite(view: EditorView, change: CodeChange, userEvent: string) {
  view.dispatch({ changes: change, userEvent, annotations: isolateHistory.of("full") });
  view.focus();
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
  const [pine, setPine] = useState<PineTalk | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [startedEmpty] = useState(() => source.trim() === "");
  const dictionaryOpen = useCodePanelLayout((s) => s.dictionaryOpen) ?? startedEmpty;
  const dictionaryWidth = useCodePanelLayout((s) => s.dictionaryWidth);

  const drawn = useLastDrawn(analysis, source);
  const broken = analysis !== null && !analysis.ok;
  const showError = useLasting(broken, ERROR_DELAY_MS);
  const diagnostics = useMemo(() => (showError && analysis && !analysis.ok ? analysis.diagnostics : NO_DIAGNOSTICS), [showError, analysis]);
  const diagnostic = diagnostics[0];
  const fix = diagnostic ? fixFor(source, diagnostic) : null;
  const aligned = drawn !== null && drawn.source.split("\n").length === source.split("\n").length;
  const meaning = aligned ? drawn.summary.find((line) => line.line === cursor.line)?.text : undefined;
  const looks = useMemo(() => new Map(aligned ? source.split("\n").flatMap((_, index): [number, LineLook][] => {
    const [first, ...others] = drawnOn(drawn.indicator, index + 1).filter(({ at }) => at === index + 1);
    if (!first) return [];
    const look = plots.find((one) => one.label === first.label);
    const color = isIndicatorColor(look?.color) ? look.color : first.ownColor;
    return [[index + 1, { name: [first, ...others].map((item) => item.label).join(", "), color: color === undefined ? "var(--text-3)" : indicatorCssColor(color), hidden: look?.view === "hidden" }]];
  }) : []), [aligned, drawn, source, plots]);
  const params = aligned ? drawn.indicator.params.filter(({ at }) => at.line <= cursor.line && cursor.line <= at.endLine) : [];
  const drawnCount = drawn ? drawnLabels(drawn.indicator).length : 0;
  const arg = useMemo(() => argHelpAt(source, cursor.offset)?.slots.find((slot) => slot.active), [source, cursor.offset]);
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

  const applyFix = (fixed: string) => {
    const view = editor.current;
    if (view) rewrite(view, changeBetween(view.state.doc.toString(), fixed), "input.fix");
  };

  const convert = ({ from, to, text }: PastedRange) => {
    const view = editor.current;
    if (!view || !language) return;
    const { doc } = view.state;
    const outside = `${doc.sliceString(0, from)}\n${doc.sliceString(to)}`;
    const converted = convertPine(text, { analyze: language.analyze, takenNames: definedNames(outside), takenLabels: new Set(drawCalls(outside).map((one) => one.label)), takenAlerts: new Set(alertCalls(outside).map((one) => one.label)) });
    if (!converted.fits) {
      setPine({ kind: "done", summary: "바꾼 코드가 너무 길어 바꾸지 않았습니다" });
      view.focus();
      return;
    }
    const lead = from > doc.lineAt(from).from && !converted.source.startsWith("\n") ? "\n" : "";
    const tail = to < doc.lineAt(to).to && !converted.source.endsWith("\n") ? "\n" : "";
    rewrite(view, { from, to, insert: `${lead}${converted.source}${tail}` }, "input.convert");
    setPine({ kind: "done", summary: conversionSummary(converted) });
    if (outside.trim() !== "") return;
    if (converted.title !== null) props.onFill(converted.title, "");
    if (converted.overlay !== null) props.onPlace(converted.overlay ? "price" : "own");
  };

  const keepPasted = () => {
    setPine(null);
    editor.current?.focus();
  };

  const hooks = useRef<EditorHooks>(null!);
  hooks.current = {
    onEdit: (pasted) => setPine(pasted && looksLikePine(pasted.text) ? { kind: "ask", pasted } : null),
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
  const [picked, setPicked] = useState<number | null>(null);
  const pickedButton = useRef<HTMLElement | null>(null);
  const pickedItems = picked !== null && aligned ? drawnOn(drawn.indicator, picked).filter(({ at }) => at === picked) : [];
  const [column] = useState(() => createValueColumn((line, button) => {
    pickedButton.current = button;
    setPicked((now) => (now === line ? null : line));
  }));
  const [extensions] = useState(() => [indicatorExtensions(hooks), column.extension, usedLines, EditorView.lineWrapping]);
  useLineValues(column, { cellId: props.cellId, language, drawn, source, broken, params: props.params, plots });

  useLayoutEffect(() => column.label(looks, picked), [column, looks, picked]);

  const usedAt = aligned && props.used ? drawn.indicator.choices.filter((choice) => props.used!.has(outputKey(choice))).map((choice) => choice.line) : [];
  const usedKey = usedAt.join(",");
  useEffect(() => {
    editor.current?.dispatch({ effects: showUsedLines.of(usedKey === "" ? [] : usedKey.split(",").map(Number)) });
  }, [usedKey]);

  const { reveal } = props;
  useEffect(() => {
    const view = editor.current;
    if (!view || !reveal) return;
    const end = view.state.doc.length;
    view.dispatch({ selection: { anchor: Math.min(end, offsetAt(source, reveal.line, reveal.col)), head: Math.min(end, offsetAt(source, reveal.endLine, reveal.endCol)) }, scrollIntoView: true });
    view.focus();
  }, [reveal]);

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

  const sayPine = () => {
    if (pine?.kind === "done") return pine.summary === "" ? null : <div className="ci-pine"><p>{pine.summary}</p></div>;
    if (!pine || !language) return null;
    return (
      <div className="ci-pine">
        <p>파인스크립트로 보입니다. 지표 코드로 바꿀까요?</p>
        <span className="ci-pine-actions">
          <button type="button" className="btn btn-sm" onClick={() => convert(pine.pasted)}>바꾸기</button>
          <button type="button" className="btn btn-sm" onClick={keepPasted}>그대로 두기</button>
        </span>
      </div>
    );
  };

  const sayProblem = () => {
    if (diagnostic) {
      return (
        <div className="ci-error">
          <button type="button" className="ci-error-text" onClick={() => goTo(diagnostic)}>{diagnostic.line}줄: {plainMessage(diagnostic.message)}</button>
          {fix && <button type="button" className="btn btn-sm" onClick={() => applyFix(fix.source)}>{fix.label}</button>}
        </div>
      );
    }
    if (refusedAt === source) return <p>{drawnCount >= MAX_PLOTS ? `선·표시·채움은 합쳐 ${MAX_PLOTS}개까지 그릴 수 있습니다` : "이 자리에는 넣을 수 없습니다"}</p>;
    return null;
  };

  const say = () => {
    if (dropLabel !== null) return <p>놓으면: {dropLabel}</p>;
    const [talk, problem] = [sayPine(), sayProblem()];
    return talk || problem ? <>{talk}{problem}</> : null;
  };

  const message = say();
  const saved = props.copied ? `복사본을 만들었습니다 · ${saveText(view)}` : saveText(view);
  const more: MenuItem[] = [
    ...(props.onCopy ? [{ kind: "action", label: "복사본 만들기", onSelect: props.onCopy } satisfies MenuItem] : []),
    ...(props.restore ? [{ kind: "action", label: "처음 코드로", disabled: !props.restore.changed, onSelect: props.restore.run } satisfies MenuItem] : []),
  ];

  return (
    <div className="ci">
      <header className="ci-head">
        <div className="ci-head-line">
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
          <button ref={loadButton} type="button" className="icon-btn" aria-label="불러오기" title="불러오기와 새로 만들기" aria-haspopup="dialog" aria-expanded={props.loading} onClick={() => props.onLoading(!props.loading)}><ChevronIcon /></button>
          <span className="ci-saved" data-state={view.kind} role="status" title={saved}>{saved}</span>
          <span className="ci-head-actions" data-icon-tooltips="">
            {view.kind === "failed" && <button type="button" className="btn btn-sm" onClick={props.onRetry}>다시 시도</button>}
            {props.onLogin && <button type="button" className="btn btn-sm" onClick={props.onLogin}>저장</button>}
            <button type="button" className="icon-btn" aria-label="되돌리기" title="되돌리기" disabled={!props.canUndo} onClick={props.onUndo}><UndoIcon /></button>
            <TextButton pressed={dictionaryOpen} onClick={() => keepCodePanelLayout({ dictionaryOpen: !dictionaryOpen })}>함수 사전</TextButton>
            {more.length > 0 && <button ref={moreButton} type="button" className="icon-btn" aria-label="더 보기" title="더 보기" aria-haspopup="menu" aria-expanded={moreOpen} onClick={() => setMoreOpen(!moreOpen)}><MoreIcon /></button>}
            <button type="button" className="icon-btn" aria-label="닫기" title="닫기 (Esc)" onClick={props.onClose}><CloseIcon size={14} /></button>
          </span>
        </div>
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
      </header>
      {props.loading && props.load(loadButton)}
      {moreOpen && <Menu label="더 보기" items={more} root={moreButton} onClose={() => setMoreOpen(false)} />}
      <div ref={body} className="ci-body">
        <div className="ci-code">
          <div className="ci-editor">
            <CodeEditor source={source} onChange={props.onSource} diagnostics={diagnostics} service={language} ariaLabel="지표 코드" extensions={extensions} editorRef={editor} />
          </div>
          <div className="ci-under">
            <div className="ci-say" aria-live="polite">{message}</div>
            {message === null && (arg ? <p className="ci-help"><b>{arg.label}</b>{arg.help}</p> : <p className="ci-help">{meaning}</p>)}
            <Knobs params={params} values={props.params} onParam={props.onParam} />
            {props.screenUse}
          </div>
          {drawnCount > 0 && (
            <div className="ci-foot">
              {growable && <button type="button" className="btn btn-sm btn-ghost" disabled={broken} onClick={addLine}>＋ 선 추가</button>}
              <span className="ci-place">
                그리는 자리
                <Select label="그리는 자리" className="ci-select" value={props.place} options={PLACES} placement="top" onChange={props.onPlace} />
              </span>
            </div>
          )}
        </div>
        {dictionaryOpen && (
          <>
            <SplitHandle
              label="코드와 함수 사전 경계"
              value={dictionaryWidth}
              grows="left"
              measure={() => {
                const pane = body.current?.querySelector(".ci-dictionary");
                if (!body.current || !pane) return null;
                return { size: pane.getBoundingClientRect().width, min: MIN_DICTIONARY_WIDTH, max: Math.max(MIN_DICTIONARY_WIDTH, body.current.clientWidth - MIN_CODE_WIDTH) };
              }}
              onSize={(size) => adjustCodePanelLayout({ dictionaryWidth: size })}
              onReset={() => adjustCodePanelLayout({ dictionaryWidth: DEFAULT_CODE_PANEL_LAYOUT.dictionaryWidth })}
            />
            <div className="ci-dictionary" style={{ width: dictionaryWidth }}>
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
          </>
        )}
      </div>
      {pickedItems.length > 0 && (
        <LineLookPopover
          key={picked}
          anchor={pickedButton}
          items={pickedItems}
          plots={plots}
          removable={!broken && drawnCount > 1}
          onLook={props.onPlotLook}
          onRemove={(label) => {
            setPicked(null);
            if (language) apply(removeDrawn(source, label, language.accepts));
          }}
          onClose={() => setPicked(null)}
        />
      )}
    </div>
  );
}
