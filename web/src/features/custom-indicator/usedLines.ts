import { type Extension, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";

export const USED_LABEL = "조건검색에서 사용 중";

export const showUsedLines = StateEffect.define<readonly number[]>();

class UsedMark extends WidgetType {
  eq() {
    return true;
  }

  toDOM() {
    const mark = document.createElement("span");
    mark.className = "ci-used";
    mark.textContent = USED_LABEL;
    return mark;
  }
}

const mark = Decoration.widget({ widget: new UsedMark(), side: 1 });

const lines = StateField.define<readonly number[]>({
  create: () => [],
  update: (held, transaction) => transaction.effects.reduce((next, effect) => (effect.is(showUsedLines) ? effect.value : next), held),
  provide: (field) => EditorView.decorations.compute([field, "doc"], (state) => Decoration.set(
    [...new Set(state.field(field))].filter((line) => line >= 1 && line <= state.doc.lines).map((line) => mark.range(state.doc.line(line).to)),
    true,
  )),
});

export const usedLines: Extension = lines;
