import { StateEffect, StateField, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, placeholder, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { scrubbedNumber } from "../../chart/indicators/scrubValue";
import { keptValid, type Accepts } from "./code/accepts";
import { applyChanges, changeBetween } from "./code/change";
import { codeNumbers, isOwnNumber, relabelForNumber, type CodeNumber, type NumberEdit } from "./code/plots";
import { entryOfSnippet, planDrop, type DropSpot, type SnippetPlan } from "./code/snippet";
import { type DictionaryEntry, SNIPPET_MIME } from "./dictionary/types";

const PLACEHOLDER = "함수 사전에서 예시를 넣거나 여기에 바로 적으세요";
const DRAG_THRESHOLD_PX = 3;

export interface PastedRange {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

export interface EditorHooks {
  onEdit(pasted: PastedRange | null): void;
  dragged(): DictionaryEntry | null;
  accepts(): Accepts | null;
  onDropPreview(label: string | null): void;
  onDropPlan(plan: SnippetPlan | null, entry: DictionaryEntry): void;
  onNumberRenamed(edit: NumberEdit): void;
  onTune(index: number, value: number): boolean;
  onCursor(line: number, offset: number): void;
  onFocus(): void;
}

export interface HooksRef {
  readonly current: EditorHooks;
}

export const showDrop = StateEffect.define<SnippetPlan | null>();

class Ghost extends WidgetType {
  constructor(private readonly label: string, private readonly code: string, private readonly block: boolean) {
    super();
  }

  eq(other: Ghost) {
    return other.label === this.label && other.code === this.code && other.block === this.block;
  }

  toDOM() {
    const box = document.createElement(this.block ? "div" : "span");
    box.className = "ci-ghost";
    const tag = document.createElement("span");
    tag.className = "ci-ghost-tag";
    tag.textContent = this.label;
    const code = document.createElement("code");
    code.textContent = this.code;
    box.append(tag, code);
    return box;
  }
}

function previewOf(plan: SnippetPlan | null, length: number): DecorationSet {
  const change = plan?.changes[0];
  if (!plan || !change) return Decoration.none;
  const marks: Range<Decoration>[] = [];
  if (plan.kind === "replace" || plan.kind === "wrap") {
    marks.push(Decoration.mark({ class: "ci-drop-target" }).range(change.from, change.to));
    marks.push(Decoration.widget({ widget: new Ghost(plan.label, "", false), side: 1 }).range(change.to));
  } else {
    const block = plan.kind === "line";
    const above = change.insert.endsWith("\n") || (!change.insert.startsWith("\n") && change.from < length);
    const at = block && !above ? change.to : change.from;
    marks.push(Decoration.widget({ widget: new Ghost(plan.label, change.insert.replace(/^\n|\n$/g, ""), block), block, side: above ? -1 : 1 }).range(at));
  }
  return Decoration.set(marks, true);
}

const dropField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    let next = value.map(transaction.changes);
    if (transaction.docChanged) next = Decoration.none;
    for (const effect of transaction.effects) if (effect.is(showDrop)) next = previewOf(effect.value, transaction.state.doc.length);
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function spotAt(view: EditorView, x: number, y: number): DropSpot {
  const offset = view.posAtCoords({ x, y }, false);
  const line = view.state.doc.lineAt(offset);
  const start = view.coordsAtPos(line.from);
  const end = view.coordsAtPos(line.to);
  const onText = start !== null && end !== null && x >= start.left && x <= end.right && y >= start.top && y <= end.bottom;
  return { offset, onText };
}

const carriesSnippet = (event: DragEvent) => event.dataTransfer?.types.includes(SNIPPET_MIME) === true;

function dropHandlers(hooks: HooksRef): Extension {
  let shown = "";
  const planFor = (view: EditorView, event: DragEvent, entry: DictionaryEntry) => {
    const accepts = hooks.current.accepts();
    return accepts ? planDrop(view.state.doc.toString(), spotAt(view, event.clientX, event.clientY), entry, accepts) : null;
  };
  const show = (view: EditorView, plan: SnippetPlan | null) => {
    const key = plan ? `${plan.label}\n${plan.source}` : "";
    if (key === shown) return;
    shown = key;
    view.dispatch({ effects: showDrop.of(plan) });
    hooks.current.onDropPreview(plan?.label ?? null);
  };
  return EditorView.domEventHandlers({
    dragover(event, view) {
      const entry = hooks.current.dragged();
      if (!entry && !carriesSnippet(event)) return false;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      if (entry) show(view, planFor(view, event, entry));
      return true;
    },
    dragleave(event, view) {
      if (!(event.relatedTarget instanceof Node) || !view.dom.contains(event.relatedTarget)) show(view, null);
      return false;
    },
    dragend(_event, view) {
      show(view, null);
      return false;
    },
    drop(event, view) {
      const entry = hooks.current.dragged() ?? entryOfSnippet(event.dataTransfer?.getData(SNIPPET_MIME) ?? "");
      if (!entry) return false;
      event.preventDefault();
      const plan = planFor(view, event, entry);
      shown = "";
      view.dispatch({ effects: showDrop.of(null) });
      hooks.current.onDropPreview(null);
      hooks.current.onDropPlan(plan, entry);
      return true;
    },
  });
}

function numberUnder(view: EditorView, event: MouseEvent): CodeNumber | null {
  const target = event.target instanceof Element ? event.target.closest(".ci-num") : null;
  if (!target) return null;
  const offset = view.posAtDOM(target);
  return codeNumbers(view.state.doc.toString()).find((number) => number.from <= offset && offset < number.to) ?? null;
}

function scrubNumbers(hooks: HooksRef): Extension {
  return EditorView.domEventHandlers({
    mousedown(event, view) {
      if (event.button !== 0 || event.detail > 1 || event.shiftKey) return false;
      const number = numberUnder(view, event);
      if (!number) return false;
      event.preventDefault();
      const startX = event.clientX;
      const own = isOwnNumber(view.state.doc.toString(), number);
      const caret = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
      let to = number.to;
      let value = number.value;
      let moved = false;
      let tuned = false;
      const index = codeNumbers(view.state.doc.toString()).findIndex((one) => one.from === number.from);
      const move = (next: MouseEvent) => {
        const dx = next.clientX - startX;
        if (!moved && Math.abs(dx) < DRAG_THRESHOLD_PX) return;
        moved = true;
        const wanted = scrubbedNumber(number.field, number.value, dx);
        if (wanted === value) return;
        if (hooks.current.onTune(index, wanted)) {
          tuned = true;
          value = wanted;
          return;
        }
        const change = { from: number.from, to, insert: String(wanted) };
        const doc = view.state.doc.toString();
        const accepts = hooks.current.accepts();
        if (accepts && !keptValid(doc, applyChanges(doc, [change]), accepts)) return;
        value = wanted;
        view.dispatch({ changes: change, userEvent: "input.scrub" });
        to = number.from + change.insert.length;
      };
      const up = () => {
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", up);
        if (!moved) {
          view.focus();
          view.dispatch({ selection: { anchor: caret } });
          return;
        }
        if (tuned || !own || number.plot === null || value === number.value) return;
        const doc = view.state.doc.toString();
        const edit = relabelForNumber(doc, number.plot, number.value, value);
        if (!edit.renamed) return;
        view.dispatch({ changes: changeBetween(doc, edit.source), userEvent: "input.scrub" });
        hooks.current.onNumberRenamed(edit);
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
      return true;
    },
  });
}

function numberMarks(view: EditorView): DecorationSet {
  const mark = Decoration.mark({ class: "ci-num", attributes: { title: "좌우로 끌면 숫자가 바뀝니다" } });
  return Decoration.set(codeNumbers(view.state.doc.toString()).map((number) => mark.range(number.from, number.to)), true);
}

const numberHighlighter = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = numberMarks(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged) this.decorations = numberMarks(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

function followCursor(hooks: HooksRef): Extension {
  let pressed = false;
  const tell = (view: EditorView) => {
    const { head } = view.state.selection.main;
    hooks.current.onCursor(view.state.doc.lineAt(head).number, head);
  };
  return [
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (event.button !== 0) return false;
        pressed = true;
        window.addEventListener("mouseup", () => {
          pressed = false;
          setTimeout(() => tell(view));
        }, { once: true });
        return false;
      },
    }),
    EditorView.updateListener.of((update) => {
      if (!pressed && (update.selectionSet || update.docChanged)) tell(update.view);
    }),
  ];
}

function pastedRange({ transactions }: ViewUpdate): PastedRange | null {
  const [edit, ...others] = transactions.filter((transaction) => transaction.docChanged);
  if (!edit || others.length > 0 || !edit.isUserEvent("input.paste")) return null;
  const ranges: PastedRange[] = [];
  edit.changes.iterChanges((_fromBefore, _toBefore, from, to, inserted) => ranges.push({ from, to, text: inserted.toString() }));
  return ranges.length === 1 ? ranges[0]! : null;
}

export function indicatorExtensions(hooks: HooksRef): Extension[] {
  return [
    placeholder(PLACEHOLDER),
    dropField,
    dropHandlers(hooks),
    numberHighlighter,
    scrubNumbers(hooks),
    EditorView.domEventHandlers({
      focus() {
        hooks.current.onFocus();
        return false;
      },
    }),
    followCursor(hooks),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) hooks.current.onEdit(pastedRange(update));
    }),
  ];
}
