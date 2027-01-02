import { type MutableRefObject, useEffect, useRef } from "react";
import { acceptCompletion, autocompletion, closeCompletion, completionKeymap, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, foldService, indentService, indentUnit } from "@codemirror/language";
import { lintGutter, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { EditorState, Prec, RangeSetBuilder, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, hoverTooltip, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, ViewPlugin, type DecorationSet, type Tooltip, type ViewUpdate } from "@codemirror/view";
import type { BacktestDiagnostic } from "../../api/generated/BacktestDiagnostic";
import type { ScriptEntry } from "../../wasm/script/script";
import { changeBetween } from "../custom-indicator/code/change";
import { userNames } from "../custom-indicator/code/lexer";
import { barsOfLoopAt, highlightLine, offsetAt } from "./codeTokens";
import { accept, nameAt, prefixAt } from "./completion";
import { type EditPace, paceOf } from "./editPace";
import type { LanguageService } from "./languageService";
import "./codeEditor.css";
import { NAME_PATTERN } from "../../lib/codeName";

export interface EditorDiagnostic {
  line: number;
  col: number;
  endLine?: number;
  endCol?: number;
  category: BacktestDiagnostic["category"];
  message: string;
}

const CATEGORY_LABEL: Record<BacktestDiagnostic["category"], string> = {
  blocked: "막힘",
  outside_subset: "서브셋 밖",
  syntax: "문법",
  invalid: "검사",
  limit: "한도",
  not_yet: "아직 지원 안 함",
};

const setErrorLines = StateEffect.define<ReadonlySet<number>>();

const errorLinesField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setErrorLines)) {
        const builder = new RangeSetBuilder<Decoration>();
        const sorted = [...effect.value].filter((n) => n >= 1 && n <= tr.state.doc.lines).sort((a, b) => a - b);
        for (const lineNo of sorted) {
          const line = tr.state.doc.line(lineNo);
          builder.add(line.from, line.from, Decoration.line({ attributes: { "data-error": "" }, class: "bt-line-error" }));
        }
        next = builder.finish();
      }
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function buildSyntaxDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const own = userNames(view.state.doc.toString());
  let lastLine = -1;
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = view.state.doc.lineAt(pos);
      if (line.number > lastLine) {
        lastLine = line.number;
        let cursor = line.from;
        for (const token of highlightLine(line.text, own.at(line.from))) {
          const end = cursor + token.text.length;
          if (token.kind !== "plain" && end > cursor) {
            builder.add(cursor, end, Decoration.mark({ class: `bt-tok-${token.kind}` }));
          }
          cursor = end;
        }
      }
      if (line.to >= to) break;
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

const syntaxHighlighter = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildSyntaxDecorations(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = buildSyntaxDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

const indentFold = foldService.of((state, lineStart) => {
  const startLine = state.doc.lineAt(lineStart);
  if (startLine.text.trim() === "") return null;
  const baseIndent = startLine.text.length - startLine.text.trimStart().length;
  let end = startLine.to;
  for (let lineNo = startLine.number + 1; lineNo <= state.doc.lines; lineNo++) {
    const line = state.doc.line(lineNo);
    const trimmed = line.text.trim();
    if (trimmed === "") continue;
    const indent = line.text.length - line.text.trimStart().length;
    if (indent <= baseIndent) break;
    end = line.to;
  }
  return end > startLine.to ? { from: startLine.to, to: end } : null;
});

const INDENT = "    ";
const OPENS_BLOCK = /:\s*$/;
const COMMENT = /#.*$/;

const blockIndent = indentService.of((context, pos) => {
  const before = context.lineAt(pos, -1).text;
  return OPENS_BLOCK.test(before.replace(COMMENT, "")) ? before.length - before.trimStart().length + INDENT.length : undefined;
});

function createTooltipDom(entry: ScriptEntry): HTMLElement {
  const box = document.createElement("div");
  box.className = "bt-cm-tip";
  const sig = document.createElement("code");
  sig.className = "bt-num";
  sig.textContent = entry.signature;
  const doc = document.createElement("p");
  doc.textContent = entry.doc;
  box.append(sig, doc);
  return box;
}

function completionType(kind: ScriptEntry["kind"]): string {
  if (kind === "function" || kind === "strategy" || kind === "user_function") return "function";
  if (kind === "keyword") return "keyword";
  return "variable";
}

export interface EditorLanguage extends Pick<LanguageService, "complete" | "describe"> {
  wordStart?(source: string, caret: number): number | null;
}

const NAME_WORD = new RegExp(NAME_PATTERN);

const hiddenByUser = (entry: ScriptEntry, own: ReadonlySet<string>) => entry.kind !== "user_function" && entry.kind !== "user_variable" && own.has(entry.name);

function toCompletion(entry: ScriptEntry): Completion {
  return {
    label: entry.name,
    detail: entry.signature,
    type: completionType(entry.kind),
    info: () => createTooltipDom(entry),
    apply(view, _completion, start, to) {
      const doc = view.state.doc.toString();
      const done = accept(doc, to, entry, start);
      const inserted = done.source.slice(start, done.caret);
      view.dispatch({
        changes: { from: start, to, insert: inserted },
        selection: { anchor: start + inserted.length },
      });
    },
  };
}

function toCmDiagnostics(source: string, diagnostics: ReadonlyArray<EditorDiagnostic>): Diagnostic[] {
  const length = source.length;
  return diagnostics.map((d) => {
    const from = Math.min(length, offsetAt(source, d.line, d.col));
    const rawEnd = d.endLine !== undefined && d.endCol !== undefined ? offsetAt(source, d.endLine, d.endCol) : from;
    let to = Math.min(length, Math.max(from, rawEnd));
    if (to === from && from < length) {
      const lineEnd = source.indexOf("\n", from);
      to = lineEnd < 0 ? length : Math.max(from + 1, lineEnd);
    }
    return {
      from,
      to,
      severity: "error",
      source: CATEGORY_LABEL[d.category],
      message: d.message.replaceAll("`", ""),
    };
  });
}

const FILTERED_DEFAULT_KEYMAP = defaultKeymap.filter((binding) => binding.key !== "Mod-Enter");

const insertSpaces = (view: EditorView): boolean => {
  view.dispatch(view.state.replaceSelection("    "));
  return true;
};

const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--bg)",
    color: "var(--text)",
    fontFamily: "var(--font-mono)",
    fontSize: "var(--fs-s)",
    lineHeight: "1.6",
  },
  ".cm-scroller": {
    overflow: "auto",
    fontFamily: "var(--font-mono)",
    lineHeight: "1.6",
  },
  ".cm-content": {
    padding: "var(--s2) 0",
    caretColor: "var(--accent)",
  },
  ".cm-line": {
    padding: "0 var(--s3)",
  },
  ".cm-line.bt-line-error": {
    backgroundColor: "var(--danger-soft)",
  },
  ".cm-activeLine": {
    backgroundColor: "color-mix(in srgb, var(--raised) 45%, transparent)",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "color-mix(in srgb, var(--raised) 55%, transparent)",
    color: "var(--text)",
  },
  ".cm-gutters": {
    backgroundColor: "var(--surface)",
    color: "var(--text-3)",
    borderRight: "1px solid var(--line-subtle)",
    fontSize: "var(--fs-xs)",
  },
  ".cm-lineNumbers .cm-gutterElement": {
    padding: "0 var(--s2) 0 var(--s1)",
    minWidth: "34px",
  },
  ".cm-foldGutter .cm-gutterElement": {
    padding: "0 var(--s0)",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--accent)",
    borderLeftWidth: "2px",
  },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {
    backgroundColor: "var(--accent-soft)",
  },
  ".cm-matchingBracket": {
    backgroundColor: "var(--accent-soft)",
    outline: "1px solid var(--accent)",
  },
  ".cm-completionLabel": {
    color: "var(--text)",
    fontWeight: "600",
  },
  ".cm-completionDetail": {
    marginLeft: "auto",
    color: "var(--text-3)",
    fontStyle: "normal",
    fontSize: "var(--fs-xs)",
  },
  ".cm-diagnostic-error": {
    borderLeft: "2px solid var(--danger)",
    padding: "var(--s1) var(--s2)",
    fontSize: "var(--fs-xs)",
  },
  ".cm-lintRange-error": {
    textDecorationLine: "underline",
    textDecorationStyle: "wavy",
    textDecorationColor: "var(--danger)",
    backgroundImage: "none",
  },
  ".cm-lint-marker-error": {
    width: "10px",
    height: "10px",
  },
  "&.cm-focused": {
    outline: "none",
  },
});

const PHRASES = EditorState.phrases.of({
  Completions: "자동 완성",
  Diagnostics: "코드 오류",
  "No diagnostics": "오류 없음",
  close: "닫기",
});

type Travel = "undo" | "redo";

export type EditorMemory = MutableRefObject<unknown>;

export interface CodeEditorProps {
  source: string;
  onChange: (next: string, pace: EditPace) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  diagnostics: ReadonlyArray<EditorDiagnostic>;
  service: EditorLanguage | null;
  formatTick?: number;
  ariaLabel?: string;
  extensions?: readonly Extension[];
  editorRef?: MutableRefObject<EditorView | null>;
  memory?: EditorMemory;
}

export function CodeEditor({ source, onChange, onUndo, onRedo, diagnostics, service, formatTick = 0, ariaLabel = "전략 코드", extensions: added = [], editorRef, memory }: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const serviceRef = useRef<EditorLanguage | null>(service);
  const onChangeRef = useRef(onChange);
  const sourceRef = useRef(source);
  const travel = useRef({ undo: onUndo, redo: onRedo });
  const travelling = useRef(false);
  const rendered = useRef(source);
  const awaited = useRef<Travel | null>(null);

  useEffect(() => {
    serviceRef.current = service;
  }, [service]);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    travel.current = { undo: onUndo, redo: onRedo };
  }, [onUndo, onRedo]);

  useEffect(() => {
    sourceRef.current = source;
    rendered.current = source;
  }, [source]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const completeSource = (context: CompletionContext): CompletionResult | null => {
      const current = serviceRef.current;
      if (!current) return null;
      const doc = context.state.doc.toString();
      const from = current.wordStart?.(doc, context.pos);
      const word = from === undefined ? context.matchBefore(NAME_WORD) : from === null ? null : { from, to: context.pos, text: doc.slice(from, context.pos) };
      if (!word || (word.from === word.to && !context.explicit)) return null;
      const own = userNames(doc).at(word.from);
      const entries = current.complete(doc, word.text.normalize("NFC")).filter((entry) => !hiddenByUser(entry, own));
      if (entries.length === 0) return null;
      return {
        from: word.from,
        options: entries.map(toCompletion),
        filter: false,
      };
    };

    const scriptHover = hoverTooltip((view, pos): Tooltip | null => {
      const current = serviceRef.current;
      if (!current) return null;
      const doc = view.state.doc.toString();
      const name = nameAt(doc, pos);
      if (!name) return null;
      const from = pos - prefixAt(doc, pos).length;
      const line = view.state.doc.lineAt(from);
      if (name === "bars" && barsOfLoopAt(line.text) !== from - line.from) return null;
      const entry = current.describe(doc, name.normalize("NFC"));
      if (!entry || hiddenByUser(entry, userNames(doc).at(pos))) return null;
      return {
        pos: from,
        end: from + name.length,
        above: true,
        create: () => ({ dom: createTooltipDom(entry) }),
      };
    });

    const go = (way: Travel) => (view: EditorView): boolean => {
      if (view.state.doc.toString() === rendered.current) {
        travelling.current = true;
        travel.current[way]?.();
      } else awaited.current = way;
      return true;
    };

    const extensions: Extension[] = [
      PHRASES,
      editorTheme,
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      bracketMatching(),
      indentFold,
      indentUnit.of(INDENT),
      blockIndent,
      foldGutter(),
      lintGutter(),
      errorLinesField,
      syntaxHighlighter,
      scriptHover,
      autocompletion({
        override: [completeSource],
        activateOnTyping: true,
        icons: false,
      }),
      Prec.highest(
        keymap.of([
          ...completionKeymap,
          { key: "Tab", run: acceptCompletion },
        ]),
      ),
      keymap.of([
        { key: "Mod-z", run: go("undo"), preventDefault: true },
        { key: "Mod-Shift-z", run: go("redo"), preventDefault: true },
        { key: "Mod-y", run: go("redo"), preventDefault: true },
        ...foldKeymap,
        ...FILTERED_DEFAULT_KEYMAP,
        { key: "Tab", run: insertSpaces },
      ]),
      EditorView.contentAttributes.of({
        "aria-label": ariaLabel,
        spellcheck: "false",
        autocapitalize: "off",
        autocorrect: "off",
        autocomplete: "off",
      }),
      Prec.highest(EditorView.domEventHandlers({
        keydown(event, view) {
          if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey || event.key.toLowerCase() !== "z") return false;
          event.preventDefault();
          return go("redo")(view);
        },
      })),
      EditorView.domEventHandlers({
        beforeinput(event, view) {
          const way = event.inputType === "historyUndo" ? "undo" : event.inputType === "historyRedo" ? "redo" : null;
          if (way === null) return false;
          event.preventDefault();
          return go(way)(view);
        },
      }),
      EditorView.updateListener.of((update) => {
        if (!update.docChanged) return;
        const next = update.state.doc.toString();
        if (next !== sourceRef.current) {
          sourceRef.current = next;
          travelling.current = false;
          onChangeRef.current(next, paceOf(update.transactions));
        }
      }),
      ...added,
    ];

    const state = memory?.current
      ? EditorState.fromJSON(memory.current, { extensions })
      : EditorState.create({ doc: sourceRef.current, extensions });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    if (editorRef) editorRef.current = view;

    return () => {
      if (memory) memory.current = view.state.toJSON();
      view.destroy();
      viewRef.current = null;
      if (editorRef) editorRef.current = null;
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === source) return;
    const changes = changeBetween(current, source);
    view.dispatch({ changes, ...(travelling.current ? { selection: { anchor: changes.from + changes.insert.length }, scrollIntoView: true } : {}) });
    travelling.current = false;
    closeCompletion(view);
  }, [source]);

  useEffect(() => {
    const way = awaited.current;
    if (way === null || viewRef.current?.state.doc.toString() !== source) return;
    awaited.current = null;
    travelling.current = true;
    travel.current[way]?.();
  });

  useEffect(() => {
    const view = viewRef.current;
    if (!view || formatTick === 0) return;
    closeCompletion(view);
  }, [formatTick]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const doc = view.state.doc.toString();
    const errorLines = new Set(diagnostics.map((d) => d.line));
    const diagSpec = setDiagnostics(view.state, toCmDiagnostics(doc, diagnostics));
    view.dispatch({
      effects: [...(Array.isArray(diagSpec.effects) ? diagSpec.effects : diagSpec.effects ? [diagSpec.effects] : []), setErrorLines.of(errorLines)],
    });
  }, [diagnostics, source]);

  return <div ref={hostRef} className="bt-editor" />;
}
